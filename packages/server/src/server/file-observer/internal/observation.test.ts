import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import type { FileChange } from "../index.js";
import type { ObservationBackend, ObservationHost, ObserverMetrics } from "./contracts.js";
import { createManagedObservation, type ManagedObservation } from "./observation.js";
import { createObserverPaths } from "./paths.js";

const opened: ManagedObservation[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((observation) => observation.close()));
});

function metrics(): ObserverMetrics {
  return {
    reconciliationCount: 0,
    scopedReconciliationCount: 0,
    fullReconciliationCount: 0,
    reconciliationFailureCount: 0,
    observerFailureCount: 0,
    directoryLimitFailureCount: 0,
    nativeEventCount: 0,
    nativeChangeEventCount: 0,
    nativeRenameEventCount: 0,
    nativePathlessEventCount: 0,
    nativeClassificationCount: 0,
    nativeShallowScanCount: 0,
    lastReconciliationDurationMs: 0,
    maxReconciliationDurationMs: 0,
  };
}

/** An observation whose backend reports `count` deletions as soon as it starts. */
async function observeBurst(input: {
  count: number;
  ignore?: string[];
  onBatch: (batch: FileChange[], observation: ManagedObservation) => void;
}): Promise<{ observation: ManagedObservation; paths: string[] }> {
  const root = process.cwd();
  const paths = Array.from({ length: input.count }, (_, index) =>
    join(root, `dir-${index % 7}`, `file-${index}`),
  );
  let observation!: ManagedObservation;
  observation = createManagedObservation({
    root,
    callback: (error, batch) => {
      expect(error).toBeNull();
      input.onBatch(batch, observation);
    },
    options: { ignore: input.ignore ?? [] },
    paths: createObserverPaths(process.platform),
    metrics: metrics(),
    createBackend: (host: ObservationHost): ObservationBackend => ({
      start: async () => {
        for (const path of paths) host.queueEvent("delete", path);
      },
      updateIgnore: async () => undefined,
      close: async () => undefined,
      getDiagnostics: () => ({
        nativeHandleCount: 0,
        nativeTrackedFileCount: 0,
        pendingReconciliationWorkCount: 0,
        reconciliationInFlight: false,
      }),
    }),
    onClosed: () => undefined,
  });
  opened.push(observation);
  await observation.start();
  return { observation, paths };
}

test("a burst larger than one delivery arrives in order, in chunks of at most 5,000", async () => {
  const batches: FileChange[][] = [];
  const { paths } = await observeBurst({ count: 12_001, onBatch: (batch) => batches.push(batch) });
  await expect.poll(() => batches.flat().length).toBe(paths.length);
  expect(batches.map((batch) => batch.length)).toEqual([5_000, 5_000, 2_001]);
  expect(batches.flat().map((event) => event.path)).toEqual(paths);
});

test("closing inside a chunk's callback stops the remaining chunks", async () => {
  const batches: FileChange[][] = [];
  await observeBurst({
    count: 12_000,
    onBatch: (batch, observation) => {
      batches.push(batch);
      void observation.close();
    },
  });
  await expect.poll(() => batches.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(batches.map((batch) => batch.length)).toEqual([5_000]);
});

test("ignored paths never reach the callback", async () => {
  const root = process.cwd();
  const batches: FileChange[][] = [];
  const { paths } = await observeBurst({
    count: 700,
    ignore: [join(root, "dir-3")],
    onBatch: (batch) => batches.push(batch),
  });
  const expected = paths.filter((path) => !path.startsWith(join(root, "dir-3", "")));
  await expect.poll(() => batches.flat().length).toBe(expected.length);
  expect(batches.flat().map((event) => event.path)).toEqual(expected);
});
