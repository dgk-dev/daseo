import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type pino from "pino";
import {
  createFileObserver,
  type FileObserverSubscription,
  type SubscribeToFileChanges,
} from "../src/server/file-observer/index.js";
import { WorkspaceGitServiceImpl } from "../src/server/workspace-git-service.js";

/**
 * Measures the longest event-loop block while a large subtree under a watched
 * root disappears (DASEO.md delta 154: `rm -rf` of a 190,000-entry install
 * cache inside a repository's common git dir blocked the daemon for 16 s).
 *
 *   PASEO_SUBTREE_ENTRIES   entries in the deleted subtree (default 190000)
 *   PASEO_SUBTREE_VARIANT   observer | workspace-git (default observer)
 *   PASEO_SUBTREE_REMOVAL   rm (bottom-up, many native events) | mv (one rename)
 *   PASEO_SUBTREE_SETTLE_MS how long to keep measuring after removal (default 45000,
 *                           long enough for the 30 s safety audit)
 */

const ENTRIES = readPositiveInteger("PASEO_SUBTREE_ENTRIES", 190_000);
const VARIANT =
  process.env.PASEO_SUBTREE_VARIANT === "workspace-git" ? "workspace-git" : "observer";
const REMOVAL = process.env.PASEO_SUBTREE_REMOVAL === "mv" ? "mv" : "rm";
const SETTLE_MS = readPositiveInteger("PASEO_SUBTREE_SETTLE_MS", 45_000);
const TICK_MS = 10;

interface Measurement {
  variant: string;
  removal: string;
  entries: number;
  trackedBeforeRemoval: number;
  removalCommandMs: number;
  maxLoopBlockMs: number;
  loopBlocksOver200Ms: number[];
  deleteEvents: number;
  trackedFilesAfter: number;
  pendingWorkAfter: number;
  maxReconciliationMs: number;
  observerFailures: number;
}

function readPositiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function silentLogger(): pino.Logger {
  const logger = { child: () => logger, debug: () => {}, info: () => {}, warn: () => {} };
  return logger as unknown as pino.Logger;
}

/** A package-store-shaped tree: packages of six directories with six files each. */
async function writeSubtree(root: string, total: number): Promise<number> {
  let entries = 0;
  const writes: Promise<void>[] = [];
  for (let pkg = 0; entries < total; pkg += 1) {
    const pkgDir = path.join(root, `pkg-${pkg}`);
    await mkdir(pkgDir, { recursive: true });
    entries += 1;
    for (let dir = 0; dir < 6 && entries < total; dir += 1) {
      const leaf = path.join(pkgDir, `d${dir}`);
      await mkdir(leaf);
      entries += 1;
      for (let file = 0; file < 6 && entries < total; file += 1) {
        writes.push(writeFile(path.join(leaf, `f${file}.js`), "x"));
        entries += 1;
      }
    }
    if (writes.length >= 2_000) await Promise.all(writes.splice(0));
  }
  await Promise.all(writes);
  return entries;
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    spawn(command, args, { stdio: "ignore" })
      .on("error", reject)
      .on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`${command} exited with ${code}`));
      });
  });
}

async function main(): Promise<void> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "paseo-subtree-delete-"));
  const root = path.join(tempDir, "repo");
  const subtree = path.join(root, ".git", "hym-gate-cache", "install");
  const movedTo = path.join(tempDir, "moved");
  await mkdir(root, { recursive: true });
  if (VARIANT === "workspace-git") {
    execFileSync("git", ["init", "-q"], { cwd: root });
    await writeFile(path.join(root, "tracked.txt"), "x\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync(
      "git",
      ["-c", "user.name=m", "-c", "user.email=m@example.com", "commit", "-qm", "init"],
      { cwd: root },
    );
  }
  const entries = await writeSubtree(subtree, ENTRIES);

  const observer = createFileObserver();
  const subscriptions = new Set<FileObserverSubscription>();
  let deleteEvents = 0;
  const subscribe: SubscribeToFileChanges = async (directory, callback, options) => {
    const subscription = await observer.subscribe(
      directory,
      (error, events) => {
        for (const event of events) if (event.type === "delete") deleteEvents += 1;
        callback(error, events);
      },
      options,
    );
    subscriptions.add(subscription);
    return {
      updateIgnore: (paths) => subscription.updateIgnore(paths),
      unsubscribe: async () => {
        await subscription.unsubscribe();
        subscriptions.delete(subscription);
      },
    };
  };

  let service: WorkspaceGitServiceImpl | null = null;
  if (VARIANT === "workspace-git") {
    service = new WorkspaceGitServiceImpl({
      logger: silentLogger(),
      paseoHome: path.join(tempDir, "paseo-home"),
      deps: { subscribe, getWorkspaceGitSelfHealPhaseMs: () => 60_000 },
    });
    const registration = service.registerWorkspace({ cwd: root }, () => {});
    const deadline = Date.now() + 120_000;
    while (
      service.peekSnapshot(root) === null ||
      service.getMetrics().workspaceObservationSetupInFlightCount > 0
    ) {
      if (Date.now() > deadline) throw new Error("WorkspaceGit observation did not start");
      await sleep(100);
    }
    void registration;
  } else {
    await subscribe(root, () => {}, {});
  }
  await sleep(1_500);
  deleteEvents = 0;
  const trackedBeforeRemoval = observer.getDiagnostics().nativeTrackedFileCount;

  let last = performance.now();
  let maxLoopBlockMs = 0;
  const loopBlocksOver200Ms: number[] = [];
  const ticker = setInterval(() => {
    const now = performance.now();
    const blocked = now - last - TICK_MS;
    last = now;
    maxLoopBlockMs = Math.max(maxLoopBlockMs, blocked);
    if (blocked > 200) loopBlocksOver200Ms.push(Math.round(blocked));
  }, TICK_MS);

  const removalStartedAt = performance.now();
  if (REMOVAL === "mv") await run("mv", [subtree, movedTo]);
  else await run("rm", ["-rf", subtree]);
  const removalCommandMs = performance.now() - removalStartedAt;
  await sleep(SETTLE_MS);
  clearInterval(ticker);

  const diagnostics = observer.getDiagnostics();
  const measurement: Measurement = {
    variant: VARIANT,
    removal: REMOVAL,
    entries,
    trackedBeforeRemoval,
    removalCommandMs: Math.round(removalCommandMs),
    maxLoopBlockMs: Math.round(maxLoopBlockMs),
    loopBlocksOver200Ms,
    deleteEvents,
    trackedFilesAfter: diagnostics.nativeTrackedFileCount,
    pendingWorkAfter: diagnostics.pendingReconciliationWorkCount,
    maxReconciliationMs: Math.round(diagnostics.maxReconciliationDurationMs),
    observerFailures: diagnostics.observerFailureCount,
  };
  process.stdout.write(`${JSON.stringify(measurement, null, 2)}\n`);

  await service?.dispose();
  for (const subscription of subscriptions) await subscription.unsubscribe();
  await observer.close();
  await rm(tempDir, { recursive: true, force: true });
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : error}\n`);
  process.exitCode = 1;
});
