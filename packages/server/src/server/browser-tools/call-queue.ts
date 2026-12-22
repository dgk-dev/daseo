/**
 * Daseo delta 175: the browser calls one agent sends to one tab in one turn run in the order it
 * issued them. Pi starts every call of a turn at once and waits for all of them, so calls of one
 * agent on one tab that overlap belong to one turn (or one script). Without an order, a read sent
 * next to a click answered with the page before the click, and a submit ran after its fill failed.
 */

/**
 * `read` calls may overlap each other. An `action` and a `wait` wait for every earlier call and
 * hold back every later one; only an `action` is dropped when an earlier call failed.
 */
export type AgentTabCallKind = "read" | "action" | "wait";

/** What a finished call means for the actions behind it; null lets them run. */
export type AgentTabCallBlock = "failed" | "opened-dialog" | null;

export interface AgentTabCall<T> {
  agentId: string;
  browserId: string;
  kind: AgentTabCallKind;
  /** Names the call in the answer of the actions it cancels, e.g. `browser_click @e3`. */
  label: string;
  signal?: AbortSignal;
  /** Called while the call waits its turn, so the caller's own timeout does not run out. */
  onStillQueued?: () => void;
  execute: () => Promise<T>;
  blockOf: (result: T) => AgentTabCallBlock;
  notExecuted: (reason: string) => T;
}

/**
 * A failed call answers no sooner than this after it arrived. Same-turn calls still on their way
 * then join the queue and are dropped with it instead of running after the failure. Calls Pi sent
 * in one turn arrived within 14 ms of each other at most (2026-12-22, 2,500 batches of 2-4 calls,
 * new and reused connections, bodies up to 400 KB; p99 0.4 ms).
 */
export const FAILED_CALL_HOLD_MS = 50;
const STILL_QUEUED_INTERVAL_MS = 10_000;

interface LaneEntry {
  kind: AgentTabCallKind;
  running: boolean;
  start: () => void;
  cancel: (block: LaneBlock) => void;
}

/** An earlier call failed and its answer is not out yet: actions on the lane do not run. */
interface LaneBlock {
  reason: string;
  /** Resolves when the failed call's answer goes out, and with it the dropped calls' answers. */
  released: Promise<void>;
}

type LaneTurn =
  | { kind: "run"; entry: LaneEntry }
  | { kind: "blocked"; block: LaneBlock }
  | { kind: "aborted" };

interface Lane {
  entries: LaneEntry[];
  blocks: LaneBlock[];
}

export interface AgentTabCallQueueOptions {
  failedCallHoldMs?: number;
  stillQueuedIntervalMs?: number;
}

export class AgentTabCallQueue {
  private readonly lanes = new Map<string, Lane>();
  private readonly failedCallHoldMs: number;
  private readonly stillQueuedIntervalMs: number;

  public constructor(options: AgentTabCallQueueOptions = {}) {
    this.failedCallHoldMs = options.failedCallHoldMs ?? FAILED_CALL_HOLD_MS;
    this.stillQueuedIntervalMs = options.stillQueuedIntervalMs ?? STILL_QUEUED_INTERVAL_MS;
  }

  /** Lanes with a call queued, running, or holding its answer. */
  public getLaneCount(): number {
    return this.lanes.size;
  }

  public async run<T>(call: AgentTabCall<T>): Promise<T> {
    const arrivedAt = Date.now();
    const key = JSON.stringify([call.agentId, call.browserId]);
    const lane = this.lanes.get(key) ?? { entries: [], blocks: [] };
    this.lanes.set(key, lane);

    // A call that need not wait starts right here, so one that never queues cannot overtake it.
    const ready = this.enterLane(lane, call);
    const turn = ready instanceof Promise ? await ready : ready;
    if (turn.kind === "aborted") {
      this.forgetIfIdle(key, lane);
      return call.notExecuted("Not executed: the call was cancelled while it waited its turn.");
    }
    if (turn.kind === "blocked") {
      await turn.block.released;
      return call.notExecuted(turn.block.reason);
    }

    let outcome: { ok: true; result: T } | { ok: false; error: unknown };
    let block: AgentTabCallBlock;
    try {
      const result = await call.execute();
      outcome = { ok: true, result };
      block = call.blockOf(result);
    } catch (error) {
      outcome = { ok: false, error };
      block = "failed";
    }
    lane.entries.splice(lane.entries.indexOf(turn.entry), 1);
    // A read that failed changed nothing an action behind it could depend on.
    if (block !== null && call.kind !== "read") {
      await this.blockActionsBehind(lane, describeBlock(call, block), arrivedAt);
    } else {
      startReadyEntries(lane);
    }
    this.forgetIfIdle(key, lane);
    if (!outcome.ok) throw outcome.error;
    return outcome.result;
  }

  /** The call's turn when it is already known, else a promise of it. */
  private enterLane<T>(lane: Lane, call: AgentTabCall<T>): LaneTurn | Promise<LaneTurn> {
    const standing = call.kind === "action" ? lane.blocks.at(-1) : undefined;
    if (standing) return { kind: "blocked", block: standing };
    if (call.signal?.aborted) return { kind: "aborted" };

    let settle: (turn: LaneTurn) => void = () => {};
    const entry: LaneEntry = {
      kind: call.kind,
      running: false,
      start: () => {
        entry.running = true;
        settle({ kind: "run", entry });
      },
      cancel: (block) => settle({ kind: "blocked", block }),
    };
    lane.entries.push(entry);
    startReadyEntries(lane);
    if (entry.running) return { kind: "run", entry };

    const turn = new Promise<LaneTurn>((resolve) => {
      settle = resolve;
    });
    const stillQueued = call.onStillQueued
      ? setInterval(call.onStillQueued, this.stillQueuedIntervalMs)
      : undefined;
    const abort = () => {
      if (entry.running || !lane.entries.includes(entry)) return;
      lane.entries.splice(lane.entries.indexOf(entry), 1);
      startReadyEntries(lane);
      settle({ kind: "aborted" });
    };
    call.signal?.addEventListener("abort", abort, { once: true });
    return turn.finally(() => {
      clearInterval(stillQueued);
      call.signal?.removeEventListener("abort", abort);
    });
  }

  /**
   * Drops the queued actions, lets the reads and waits go on, and returns once the failed call may
   * answer. The dropped calls answer at that same moment: an earlier answer could send a script's
   * retry into the lane while it still drops actions.
   */
  private async blockActionsBehind(lane: Lane, reason: string, arrivedAt: number): Promise<void> {
    let release: () => void = () => {};
    const block: LaneBlock = {
      reason,
      released: new Promise((resolve) => {
        release = resolve;
      }),
    };
    lane.blocks.push(block);
    const dropped = lane.entries.filter((entry) => entry.kind === "action" && !entry.running);
    lane.entries = lane.entries.filter((entry) => !dropped.includes(entry));
    for (const entry of dropped) entry.cancel(block);
    startReadyEntries(lane);
    const holdMs = arrivedAt + this.failedCallHoldMs - Date.now();
    if (holdMs > 0) await new Promise((resolve) => setTimeout(resolve, holdMs));
    lane.blocks.splice(lane.blocks.indexOf(block), 1);
    release();
  }

  private forgetIfIdle(key: string, lane: Lane): void {
    if (lane.entries.length === 0 && lane.blocks.length === 0 && this.lanes.get(key) === lane) {
      this.lanes.delete(key);
    }
  }
}

/** Starts every entry whose turn it is: the first, and the reads directly behind running reads. */
function startReadyEntries(lane: Lane): void {
  let onlyReadsBefore = true;
  for (const [index, entry] of lane.entries.entries()) {
    const ready = index === 0 || (entry.kind === "read" && onlyReadsBefore);
    if (!ready) return;
    if (!entry.running) entry.start();
    onlyReadsBefore = onlyReadsBefore && entry.kind === "read";
  }
}

function describeBlock(
  { kind, label }: { kind: AgentTabCallKind; label: string },
  block: Exclude<AgentTabCallBlock, null>,
): string {
  if (block === "opened-dialog") {
    return `Not executed: an earlier action in this turn opened a page dialog that waits for an answer (${label}). Answer it with browser_handle_dialog, then call this again if it is still needed.`;
  }
  const failed = `Not executed: an earlier action in this turn failed (${label}).`;
  // A wait sent ahead of the action it waits for can only time out (delta 176).
  return kind === "wait"
    ? `${failed} If this call is what makes the awaited thing happen, send it before the wait.`
    : failed;
}
