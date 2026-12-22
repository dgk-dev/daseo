import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AgentTabCallQueue,
  FAILED_CALL_HOLD_MS,
  type AgentTabCallBlock,
  type AgentTabCallKind,
} from "./call-queue.js";

interface FakeResult {
  text: string;
  block: AgentTabCallBlock;
}

/** Issues calls against one queue; each runs until the test finishes it. */
class QueueHarness {
  public readonly queue = new AgentTabCallQueue();
  public readonly started: string[] = [];
  public readonly answers = new Map<string, string>();
  private readonly finishers = new Map<string, (result: FakeResult | Error) => void>();

  public issue(
    name: string,
    kind: AgentTabCallKind,
    options: {
      agentId?: string;
      browserId?: string;
      signal?: AbortSignal;
      onStillQueued?: () => void;
    } = {},
  ): void {
    const { agentId = "agent-1", browserId = "tab-1", ...rest } = options;
    void this.queue
      .run<FakeResult>({
        agentId,
        browserId,
        kind,
        label: name,
        ...rest,
        execute: () => {
          this.started.push(name);
          return new Promise((resolve, reject) => {
            this.finishers.set(name, (result) => {
              if (result instanceof Error) reject(result);
              else resolve(result);
            });
          });
        },
        blockOf: (result) => result.block,
        notExecuted: (text) => ({ text, block: "failed" }),
      })
      .then(
        (result) => this.answers.set(name, result.text),
        (error: Error) => this.answers.set(name, `threw ${error.message}`),
      );
  }

  public async finish(name: string, block: AgentTabCallBlock | Error = null): Promise<void> {
    this.finishers.get(name)?.(block instanceof Error ? block : { text: `${name} done`, block });
    await settle();
  }
}

/** Runs what is ready without moving the clock. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

const FAILED = (label: string) => `Not executed: an earlier action in this turn failed (${label}).`;

describe("AgentTabCallQueue (delta 175)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("an action runs alone and in issued order; reads next to each other overlap", async () => {
    const h = new QueueHarness();
    h.issue("click", "action");
    h.issue("snapshot", "read");
    h.issue("find", "read");
    h.issue("fill", "action");
    h.issue("read", "read");
    await settle();
    expect(h.started).toEqual(["click"]);
    await h.finish("click");
    expect(h.started).toEqual(["click", "snapshot", "find"]);
    await h.finish("find");
    expect(h.started).not.toContain("fill");
    await h.finish("snapshot");
    expect(h.started.at(-1)).toBe("fill");
    await h.finish("fill");
    expect(h.started.at(-1)).toBe("read");
    await h.finish("read");
    expect(h.queue.getLaneCount()).toBe(0);
  });

  test("a wait holds later calls back and waits for earlier ones", async () => {
    const h = new QueueHarness();
    h.issue("snapshot", "read");
    h.issue("wait", "wait");
    h.issue("find", "read");
    await settle();
    expect(h.started).toEqual(["snapshot"]);
    await h.finish("snapshot");
    expect(h.started).toEqual(["snapshot", "wait"]);
    await h.finish("wait");
    expect(h.started).toEqual(["snapshot", "wait", "find"]);
  });

  test("another tab and another agent are never held up", async () => {
    const h = new QueueHarness();
    h.issue("click", "action");
    h.issue("other tab", "action", { browserId: "tab-2" });
    h.issue("other agent", "action", { agentId: "agent-2" });
    await settle();
    expect(h.started).toEqual(["click", "other tab", "other agent"]);
  });

  test("a failed action drops the actions behind it; reads and waits still run", async () => {
    const h = new QueueHarness();
    h.issue("fill", "action");
    h.issue("submit", "action");
    h.issue("wait", "wait");
    h.issue("snapshot", "read");
    h.issue("click", "action");
    await settle();
    await h.finish("fill", "failed");
    expect(h.started).toEqual(["fill", "wait"]);
    await h.finish("wait");
    expect(h.started).toEqual(["fill", "wait", "snapshot"]);
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
    expect(h.answers.get("submit")).toBe(FAILED("fill"));
    expect(h.answers.get("click")).toBe(FAILED("fill"));
  });

  test("an action that throws drops the actions behind it and still throws to its caller", async () => {
    const h = new QueueHarness();
    h.issue("fill", "action");
    h.issue("submit", "action");
    await settle();
    await h.finish("fill", new Error("gone"));
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
    expect(h.answers.get("fill")).toBe("threw gone");
    expect(h.answers.get("submit")).toBe(FAILED("fill"));
  });

  test("a failed wait drops only the actions behind it; a failed read drops nothing", async () => {
    const h = new QueueHarness();
    h.issue("find", "read");
    h.issue("click", "action");
    await settle();
    await h.finish("find", "failed");
    expect(h.started).toEqual(["find", "click"]);
    await h.finish("click");

    h.issue("wait", "wait");
    h.issue("snapshot", "read");
    h.issue("submit", "action");
    await settle();
    await h.finish("wait", "failed");
    expect(h.started.at(-1)).toBe("snapshot");
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
    expect(h.answers.get("submit")).toBe(
      `${FAILED("wait")} If this call is what makes the awaited thing happen, send it before the wait.`,
    );
  });

  test("a dialog an action opened releases the queue and drops the actions behind it", async () => {
    const h = new QueueHarness();
    h.issue("click", "action");
    h.issue("submit", "action");
    h.issue("snapshot", "read");
    await settle();
    await h.finish("click", "opened-dialog");
    expect(h.started).toEqual(["click", "snapshot"]);
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
    expect(h.answers.get("submit")).toContain(
      "opened a page dialog that waits for an answer (click)",
    );
  });

  test.each([1, 10, 30])(
    "an action arriving %i ms after the call that fails at once is not run",
    async (ms) => {
      const h = new QueueHarness();
      h.issue("select", "action");
      await settle();
      await h.finish("select", "failed");
      await vi.advanceTimersByTimeAsync(ms);
      expect(h.answers.has("select")).toBe(false);
      h.issue("submit", "action");
      await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
      expect(h.started).toEqual(["select"]);
      expect(h.answers.get("submit")).toBe(FAILED("select"));
      expect(h.queue.getLaneCount()).toBe(0);
    },
  );

  test("a call that ran past the hold answers its failure at once", async () => {
    const h = new QueueHarness();
    h.issue("click", "action");
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS + 1);
    await h.finish("click", "failed");
    expect(h.answers.get("click")).toBe("click done");
  });

  test("the retry that follows a failure or a dropped call runs normally", async () => {
    const h = new QueueHarness();
    h.issue("click", "action");
    h.issue("dropped", "action");
    h.issue("slow read", "read");
    await settle();
    await h.finish("click", "failed");
    // A dropped call answers together with the failure, never while the lane still drops actions.
    expect(h.answers.size).toBe(0);
    await vi.advanceTimersByTimeAsync(FAILED_CALL_HOLD_MS);
    expect([...h.answers.keys()].sort()).toEqual(["click", "dropped"]);
    h.issue("retry", "action");
    await h.finish("slow read");
    expect(h.started.at(-1)).toBe("retry");
    await h.finish("retry");
    expect(h.answers.get("retry")).toBe("retry done");
  });

  test("a queued call whose caller went away never runs and frees the calls behind it", async () => {
    const h = new QueueHarness();
    const caller = new AbortController();
    h.issue("snapshot", "read");
    h.issue("click", "action", { signal: caller.signal });
    h.issue("find", "read");
    await settle();
    caller.abort();
    await settle();
    expect(h.answers.get("click")).toContain("cancelled while it waited its turn");
    expect(h.started).toEqual(["snapshot", "find"]);
  });

  test("tells the caller it is still pending while it waits, and stops once it runs", async () => {
    const h = new QueueHarness();
    const onStillQueued = vi.fn();
    h.issue("wait", "wait");
    h.issue("click", "action", { onStillQueued });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(onStillQueued).toHaveBeenCalledTimes(2);
    await h.finish("wait");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(onStillQueued).toHaveBeenCalledTimes(2);
  });
});
