// Local fork (DASEO.md delta 44): nothing an agent is waiting on may be lost silently.
//
// A Pi agent's wait_for waits live in its Pi process and a child's notify-on-finish watcher lives
// in this daemon's memory, so a daemon restart (Daseo activation, crash, reboot), a session reload,
// or a Pi death between turns used to drop them without a word: the agent sat idle "waiting"
// until a human prompted it (2026-10-01..16: 14 lost waits, 2 lost child notifications, all on
// activations). This module journals what would be lost to `$PASEO_HOME/restart-recovery.json`,
// and after the next start it prompts each affected agent to re-check and continue, re-arms the
// child watchers, and delivers a finish notification that was cut off by the shutdown.
//
// Policy: a notice tells the agent to verify what took effect before re-running anything, because
// a wait's command (a push, build, deploy) dies with the process. One automatic notice per agent
// per RECOVERY_COOLDOWN_MS, so a crash loop cannot become a prompt loop; a notice inside the
// cooldown is deferred to the cooldown's end and journaled, not dropped (delta 153: two restarts
// 3 minutes apart left agents idle forever). A journal older than
// JOURNAL_MAX_AGE_MS (daemon down for days) is dropped instead of waking agents on stale state.

import { existsSync, promises as fs, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";

import { writeJsonFileAtomic } from "../atomic-file.js";

export const RESTART_RECOVERY_FILE = "restart-recovery.json";
export const JOURNAL_MAX_AGE_MS = 12 * 60 * 60_000;
export const RECOVERY_COOLDOWN_MS = 10 * 60_000;
const WRITE_DEBOUNCE_MS = 300;

export interface JournalAgentEntry {
  /** wait_for waits that a restart would kill. */
  waits?: { pending: number; labels: string[] };
  /** A turn was running; a restart cuts it off. */
  running?: boolean;
  updatedAt: string;
}

export interface JournalWatcherEntry {
  callerAgentId: string;
  requireParentOwnership: boolean;
  createdAt: string;
  /**
   * Delta 106: whether the caller still waits for the child's next finish. An entry written before
   * delta 106 has no field and means true: a watch then lived only until that finish.
   */
  finishOwed?: boolean;
  /** Delta 106: hash of the last report the caller received (`finishReportHash`). */
  lastReportHash?: string | null;
}

/**
 * Delta 131: a research worker's finish notice held for its caller until its siblings finish. The
 * worker is archived once this entry is written, so the entry carries the report itself.
 */
export interface JournalHeldFinishNotice {
  childAgentId: string;
  title: string;
  message: string | null;
  heldAt: string;
}

function heldNoticeKey(notice: Pick<JournalHeldFinishNotice, "childAgentId" | "heldAt">): string {
  return `${notice.childAgentId}@${notice.heldAt}`;
}

/** Delta 153: a recovery notice owed to an agent once its cooldown ends. */
export interface JournalDeferredNotice {
  cause: RecoveryCause;
  lostWaits?: { pending: number; labels: string[] };
  turnInterrupted?: boolean;
  /** When the first merged loss happened. */
  at: string;
  /** When a notice was last merged into this one. */
  deferredAt: string;
}

export interface RecoveryJournal {
  version: 1;
  writtenAt: string;
  agents: Record<string, JournalAgentEntry>;
  watchers: Record<string, JournalWatcherEntry>;
  /** Delta 131: held finish notices per caller agent, in finish order. Absent before delta 131. */
  heldFinishNotices?: Record<string, JournalHeldFinishNotice[]>;
  /** Last automatic recovery notice per agent, carried across restarts for the cooldown. */
  recoveredAt: Record<string, string>;
  /** Delta 153: notices deferred by the cooldown, carried across restarts. Absent before 153. */
  deferredNotices?: Record<string, JournalDeferredNotice>;
  /**
   * What the restart before this start lost, minus what has been handled since. Recovery begins
   * seconds after the start, so a second restart in that time would otherwise lose it.
   */
  unhandled?: UnhandledRestart;
}

export type UnhandledRestart = Pick<
  RecoveryJournal,
  "writtenAt" | "agents" | "watchers" | "heldFinishNotices"
>;

export interface AgentWaitState {
  agentId: string;
  pendingBackgroundWaits: number;
  backgroundWaitLabels: string[];
  running: boolean;
  closed: boolean;
}

export type RecoveryCause = "daemon_restart" | "reload" | "pi_exit";

export interface RecoveryNotice {
  agentId: string;
  cause: RecoveryCause;
  lostWaits?: { pending: number; labels: string[] };
  turnInterrupted?: boolean;
  /** When the loss happened (for daemon restarts: the journal's last write). */
  at: Date;
}

function emptyJournal(now: Date): RecoveryJournal {
  return {
    version: 1,
    writtenAt: now.toISOString(),
    agents: {},
    watchers: {},
    heldFinishNotices: {},
    recoveredAt: {},
    deferredNotices: {},
  };
}

/** Two restarts in a row as one loss: what the first one's recovery left undone comes along. */
function withUnhandledRestart(journal: RecoveryJournal, now: Date): RecoveryJournal {
  const { unhandled, ...current } = journal;
  if (!unhandled || !(now.getTime() - Date.parse(unhandled.writtenAt) <= JOURNAL_MAX_AGE_MS)) {
    return current;
  }
  const agents = { ...unhandled.agents };
  for (const [agentId, entry] of Object.entries(current.agents)) {
    const waits = [agents[agentId]?.waits, entry.waits].flatMap((lost) => lost ?? []);
    const pending = waits.reduce((total, lost) => total + lost.pending, 0);
    agents[agentId] = {
      ...entry,
      ...(pending > 0
        ? { waits: { pending, labels: [...new Set(waits.flatMap((lost) => lost.labels))] } }
        : {}),
      ...(entry.running || agents[agentId]?.running ? { running: true } : {}),
    };
  }
  const heldFinishNotices = { ...unhandled.heldFinishNotices };
  for (const [callerAgentId, notices] of Object.entries(current.heldFinishNotices ?? {})) {
    const earlier = heldFinishNotices[callerAgentId] ?? [];
    const known = new Set(earlier.map(heldNoticeKey));
    heldFinishNotices[callerAgentId] = [
      ...earlier,
      ...notices.filter((notice) => !known.has(heldNoticeKey(notice))),
    ];
  }
  const watchers = { ...unhandled.watchers, ...current.watchers };
  return { ...current, agents, watchers, heldFinishNotices };
}

function parseJournal(value: unknown): RecoveryJournal | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<RecoveryJournal>;
  if (raw.version !== 1 || typeof raw.writtenAt !== "string") return null;
  return {
    version: 1,
    writtenAt: raw.writtenAt,
    agents: raw.agents && typeof raw.agents === "object" ? raw.agents : {},
    watchers: raw.watchers && typeof raw.watchers === "object" ? raw.watchers : {},
    heldFinishNotices:
      raw.heldFinishNotices && typeof raw.heldFinishNotices === "object"
        ? raw.heldFinishNotices
        : {},
    recoveredAt: raw.recoveredAt && typeof raw.recoveredAt === "object" ? raw.recoveredAt : {},
    deferredNotices:
      raw.deferredNotices && typeof raw.deferredNotices === "object" ? raw.deferredNotices : {},
    ...(raw.unhandled?.agents && raw.unhandled.watchers ? { unhandled: raw.unhandled } : {}),
  };
}

/**
 * The live journal. Changes are written debounced; `freeze()` writes the final state
 * synchronously at shutdown and ignores everything after it, so closing every agent during
 * shutdown does not erase what the restart is about to lose.
 */
export class RestartRecoveryJournal {
  readonly filePath: string;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private journal: RecoveryJournal;
  private frozen = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(options: { paseoHome: string; logger: Logger; now?: () => Date }) {
    this.filePath = path.join(options.paseoHome, RESTART_RECOVERY_FILE);
    this.logger = options.logger.child({ module: "agent", component: "restart-recovery" });
    this.now = options.now ?? (() => new Date());
    this.journal = emptyJournal(this.now());
  }

  /**
   * Read the journal the previous daemon left and move it aside. The new journal is written at once
   * and carries the cooldown stamps, the deferred notices, and as `unhandled` everything this start
   * still has to recover, so nothing owed is lost if it ends early. The cooldown stamps keep a start
   * that crashes again and again from prompting an agent each time.
   */
  async takePrevious(): Promise<RecoveryJournal | null> {
    if (!existsSync(this.filePath)) return null;
    let previous: RecoveryJournal | null = null;
    try {
      previous = parseJournal(JSON.parse(await fs.readFile(this.filePath, "utf8")));
    } catch (error) {
      this.logger.warn({ err: error }, "restart_recovery.journal_unreadable");
    }
    try {
      renameSync(this.filePath, `${this.filePath}.processed`);
    } catch {
      // Best effort; a missing file is fine.
    }
    if (previous) {
      previous = withUnhandledRestart(previous, this.now());
      this.journal.recoveredAt = { ...previous.recoveredAt };
      this.journal.deferredNotices = { ...previous.deferredNotices };
      const { writtenAt, agents, watchers, heldFinishNotices } = previous;
      this.journal.unhandled = structuredClone({ writtenAt, agents, watchers, heldFinishNotices });
      this.writeNow();
    }
    return previous;
  }

  /** The recovery of one agent, watcher (child id), or caller's held notices is done or deferred. */
  settlePrevious(kind: "agents" | "watchers" | "heldFinishNotices", agentId: string): void {
    const entries = this.journal.unhandled?.[kind];
    if (this.frozen || !entries?.[agentId]) return;
    delete entries[agentId];
    this.schedule();
  }

  settleAllPrevious(): void {
    if (this.frozen || !this.journal.unhandled) return;
    delete this.journal.unhandled;
    this.schedule();
  }

  isFrozen(): boolean {
    return this.frozen;
  }

  noteAgentState(state: AgentWaitState): void {
    if (this.frozen) return;
    const current = this.journal.agents[state.agentId];
    if (state.closed) {
      // Closed on purpose while the daemon keeps running (archive, idle unload, user close).
      if (current) {
        delete this.journal.agents[state.agentId];
        this.schedule();
      }
      return;
    }
    const waits =
      state.pendingBackgroundWaits > 0
        ? { pending: state.pendingBackgroundWaits, labels: [...state.backgroundWaitLabels] }
        : undefined;
    if (!waits && !state.running) {
      if (current) {
        delete this.journal.agents[state.agentId];
        this.schedule();
      }
      return;
    }
    const next: JournalAgentEntry = {
      ...(waits ? { waits } : {}),
      ...(state.running ? { running: true } : {}),
      updatedAt: this.now().toISOString(),
    };
    if (
      current &&
      current.running === next.running &&
      JSON.stringify(current.waits) === JSON.stringify(next.waits)
    ) {
      return;
    }
    this.journal.agents[state.agentId] = next;
    this.schedule();
  }

  /** Records a watch, or updates the state of one already recorded for the same caller. */
  addWatcher(
    childAgentId: string,
    callerAgentId: string,
    requireParentOwnership: boolean,
    state?: { finishOwed: boolean; lastReportHash: string | null },
  ): void {
    if (this.frozen) return;
    const current = this.journal.watchers[childAgentId];
    this.journal.watchers[childAgentId] = {
      callerAgentId,
      requireParentOwnership,
      createdAt:
        current?.callerAgentId === callerAgentId ? current.createdAt : this.now().toISOString(),
      ...(state ? { finishOwed: state.finishOwed, lastReportHash: state.lastReportHash } : {}),
    };
    this.schedule();
  }

  removeWatcher(childAgentId: string, callerAgentId: string): void {
    if (this.frozen) return;
    if (this.journal.watchers[childAgentId]?.callerAgentId !== callerAgentId) return;
    delete this.journal.watchers[childAgentId];
    this.schedule();
  }

  /** Delta 131: record a finish notice held for `callerAgentId` (appended in finish order). */
  holdFinishNotice(callerAgentId: string, notice: JournalHeldFinishNotice): void {
    if (this.frozen) return;
    const held = (this.journal.heldFinishNotices ??= {});
    const list = held[callerAgentId] ?? [];
    if (list.some((entry) => heldNoticeKey(entry) === heldNoticeKey(notice))) return;
    held[callerAgentId] = [...list, notice];
    this.schedule();
  }

  /** Delta 131: forget held notices once they were delivered (or can never be). */
  releaseHeldFinishNotices(
    callerAgentId: string,
    notices: Array<Pick<JournalHeldFinishNotice, "childAgentId" | "heldAt">>,
  ): void {
    if (this.frozen) return;
    const held = this.journal.heldFinishNotices;
    const list = held?.[callerAgentId];
    if (!held || !list) return;
    const released = new Set(notices.map(heldNoticeKey));
    const remaining = list.filter((entry) => !released.has(heldNoticeKey(entry)));
    if (remaining.length === list.length) return;
    if (remaining.length > 0) held[callerAgentId] = remaining;
    else delete held[callerAgentId];
    this.schedule();
  }

  /** Returns false while the cooldown since this agent's last automatic notice has not elapsed. */
  claimRecovery(agentId: string): boolean {
    const last = this.journal.recoveredAt[agentId];
    const now = this.now();
    if (last && now.getTime() - Date.parse(last) < RECOVERY_COOLDOWN_MS) return false;
    this.journal.recoveredAt[agentId] = now.toISOString();
    for (const [id, stamp] of Object.entries(this.journal.recoveredAt)) {
      if (now.getTime() - Date.parse(stamp) > JOURNAL_MAX_AGE_MS)
        delete this.journal.recoveredAt[id];
    }
    if (!this.frozen) this.schedule();
    return true;
  }

  /** Milliseconds until this agent may get its next automatic notice; 0 when it may now. */
  cooldownRemainingMs(agentId: string): number {
    const last = this.journal.recoveredAt[agentId];
    if (!last) return 0;
    return Math.max(0, Date.parse(last) + RECOVERY_COOLDOWN_MS - this.now().getTime());
  }

  currentTime(): Date {
    return this.now();
  }

  /** Delta 153: owe `notice` after the cooldown, merged with one already owed. Returns the merge. */
  deferNotice(notice: RecoveryNotice): RecoveryNotice {
    const deferred = (this.journal.deferredNotices ??= {});
    const current = deferred[notice.agentId];
    const merged = current
      ? mergeRecoveryNotices(toRecoveryNotice(notice.agentId, current), notice)
      : notice;
    deferred[notice.agentId] = {
      cause: merged.cause,
      ...(merged.lostWaits ? { lostWaits: merged.lostWaits } : {}),
      ...(merged.turnInterrupted ? { turnInterrupted: true } : {}),
      at: merged.at.toISOString(),
      deferredAt: this.now().toISOString(),
    };
    if (!this.frozen) this.schedule();
    return merged;
  }

  peekDeferredNotice(agentId: string): (RecoveryNotice & { deferredAt: Date }) | null {
    const entry = this.journal.deferredNotices?.[agentId];
    if (!entry) return null;
    return { ...toRecoveryNotice(agentId, entry), deferredAt: new Date(entry.deferredAt) };
  }

  takeDeferredNotice(agentId: string): RecoveryNotice | null {
    const entry = this.journal.deferredNotices?.[agentId];
    if (!entry || !this.journal.deferredNotices) return null;
    delete this.journal.deferredNotices[agentId];
    if (!this.frozen) this.schedule();
    return toRecoveryNotice(agentId, entry);
  }

  deferredAgentIds(): string[] {
    return Object.keys(this.journal.deferredNotices ?? {});
  }

  /** Final synchronous write at shutdown, from the live agent list; later changes are ignored. */
  freeze(states: AgentWaitState[]): void {
    if (this.frozen) return;
    for (const state of states) this.noteAgentState(state);
    this.frozen = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.writeNow();
  }

  private writeNow(): void {
    this.journal.writtenAt = this.now().toISOString();
    try {
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      writeFileSync(tempPath, JSON.stringify(this.journal, null, 2), "utf8");
      renameSync(tempPath, this.filePath);
    } catch (error) {
      this.logger.error({ err: error }, "restart_recovery.write_now_failed");
    }
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.write();
    }
    await this.writing;
  }

  private schedule(): void {
    if (this.frozen || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, WRITE_DEBOUNCE_MS);
    this.timer.unref?.();
  }

  private write(): void {
    if (this.frozen) return;
    this.journal.writtenAt = this.now().toISOString();
    const snapshot = JSON.parse(JSON.stringify(this.journal)) as RecoveryJournal;
    this.writing = this.writing
      .then(() => writeJsonFileAtomic(this.filePath, snapshot))
      .catch((error) => {
        this.logger.warn({ err: error }, "restart_recovery.write_failed");
      });
  }
}

function toRecoveryNotice(agentId: string, entry: JournalDeferredNotice): RecoveryNotice {
  return {
    agentId,
    cause: entry.cause,
    ...(entry.lostWaits ? { lostWaits: entry.lostWaits } : {}),
    ...(entry.turnInterrupted ? { turnInterrupted: true } : {}),
    at: new Date(entry.at),
  };
}

/**
 * Delta 153: one notice for two losses of the same agent. Lost waits add up (each restart killed
 * different waits), labels are deduplicated, the turn counts as interrupted if either was, and the
 * earlier loss names the time and cause.
 */
export function mergeRecoveryNotices(left: RecoveryNotice, right: RecoveryNotice): RecoveryNotice {
  const [first, second] = left.at.getTime() <= right.at.getTime() ? [left, right] : [right, left];
  const pending = (first.lostWaits?.pending ?? 0) + (second.lostWaits?.pending ?? 0);
  const labels = [
    ...new Set([...(first.lostWaits?.labels ?? []), ...(second.lostWaits?.labels ?? [])]),
  ];
  return {
    agentId: first.agentId,
    cause: first.cause,
    ...(pending > 0 ? { lostWaits: { pending, labels } } : {}),
    ...(first.turnInterrupted || second.turnInterrupted ? { turnInterrupted: true } : {}),
    at: first.at,
  };
}

function formatClock(at: Date): string {
  return at.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16) + " KST";
}

const CAUSE_TEXT: Record<RecoveryCause, string> = {
  daemon_restart: "Daseo restarted",
  reload: "this agent's session was reloaded",
  pi_exit: "this agent's Pi process exited unexpectedly",
};

/** The prompt body an affected agent receives. */
export function formatRecoveryNotice(notice: RecoveryNotice): string {
  const lines = [`Recovery notice: ${CAUSE_TEXT[notice.cause]} at ${formatClock(notice.at)}.`];
  if (notice.turnInterrupted) {
    lines.push(
      "Your turn was running and was cut off; tool calls in flight may or may not have taken effect.",
    );
  }
  if (notice.lostWaits && notice.lostWaits.pending > 0) {
    const labels = notice.lostWaits.labels.filter((label) => label.length > 0);
    lines.push(
      `${notice.lostWaits.pending} background wait(s) you registered with wait_for were stopped and will never wake you${
        labels.length > 0 ? `: ${labels.map((label) => JSON.stringify(label)).join(", ")}` : ""
      }. A command a wait was running (a build, push, deploy, copy) was killed mid-run.`,
    );
  }
  lines.push(
    "Check what actually happened (git status and log, deploy status, output files, remote state) before re-running anything, then re-register only the waits you still need and continue your task.",
    "This notice is not a new request. If your task was already complete and nothing needs re-checking, reply with exactly [wait noted].",
  );
  return lines.join(" ");
}
