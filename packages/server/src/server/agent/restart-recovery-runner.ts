// Local fork (DASEO.md delta 44): delivers what restart-recovery.ts journaled. See that file for
// the why; this file only wires it to the agent manager, storage, and prompt paths.

import type { Logger } from "pino";

import { ensureAgentLoaded } from "./agent-loading.js";
import type { AgentManager, ManagedAgent } from "./agent-manager.js";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";

import {
  archivesOnFinish,
  deliverFinishNotification,
  finishReportHash,
  formatSystemNotificationPrompt,
  restoreHeldFinishNotices,
  sendPromptToAgent,
  setupFinishNotification,
} from "./agent-prompt.js";
import type { AgentStorage } from "./agent-storage.js";
import {
  type AgentWaitState,
  formatRecoveryNotice,
  JOURNAL_MAX_AGE_MS,
  mergeRecoveryNotices,
  type JournalWatcherEntry,
  type RecoveryJournal,
  type RecoveryNotice,
  type RestartRecoveryJournal,
} from "./restart-recovery.js";

export function toAgentWaitState(agent: ManagedAgent): AgentWaitState {
  return {
    agentId: agent.id,
    pendingBackgroundWaits: agent.pendingBackgroundWaits ?? 0,
    backgroundWaitLabels: agent.backgroundWaitLabels ?? [],
    running: agent.lifecycle === "running" || agent.lifecycle === "initializing",
    closed: agent.lifecycle === "closed",
  };
}

interface RecoveryDeps {
  journal: RestartRecoveryJournal;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  logger: Logger;
}

type DropReason = "missing" | "archived" | "internal" | "closed" | "agent_running" | "stale";

/**
 * Delta 153: one pending delivery per agent (a cooldown timer or a wait for its running turn to
 * end), per journal, so a second deferral for the same agent replaces the first.
 */
const pendingDeliveries = new WeakMap<RestartRecoveryJournal, Map<string, () => void>>();

function setPendingDelivery(
  deps: RecoveryDeps,
  agentId: string,
  cancel: (() => void) | null,
): void {
  let byAgent = pendingDeliveries.get(deps.journal);
  if (!byAgent) {
    byAgent = new Map();
    pendingDeliveries.set(deps.journal, byAgent);
  }
  byAgent.get(agentId)?.();
  if (cancel) byAgent.set(agentId, cancel);
  else byAgent.delete(agentId);
}

function scheduleDeferredDelivery(deps: RecoveryDeps, agentId: string): number {
  const delayMs = deps.journal.cooldownRemainingMs(agentId);
  const timer = setTimeout(() => {
    setPendingDelivery(deps, agentId, null);
    void deliverDeferredRecoveryNotice(deps, agentId);
  }, delayMs);
  timer.unref?.();
  setPendingDelivery(deps, agentId, () => clearTimeout(timer));
  return delayMs;
}

/** Retry once the turn someone else started has ended; a later turn end is not awaited. */
function deliverWhenTurnEnds(deps: RecoveryDeps, agentId: string): void {
  const unsubscribe = deps.agentManager.subscribe(
    (event) => {
      if (event.type !== "agent_state" || event.agent.id !== agentId) return;
      if (event.agent.lifecycle === "running" || event.agent.lifecycle === "initializing") return;
      setPendingDelivery(deps, agentId, null);
      void deliverDeferredRecoveryNotice(deps, agentId);
    },
    { agentId, replayState: false },
  );
  setPendingDelivery(deps, agentId, unsubscribe);
}

function dropOwedNotice(deps: RecoveryDeps, agentId: string, reason: DropReason): void {
  setPendingDelivery(deps, agentId, null);
  const owed = deps.journal.takeDeferredNotice(agentId);
  deps.logger.info({ agentId, reason, owed: owed !== null }, "restart_recovery.notice_dropped");
}

function dropReasonForRecord(record: Awaited<ReturnType<AgentStorage["get"]>>): DropReason | null {
  if (!record) return "missing";
  if (record.archivedAt) return "archived";
  if (record.internal) return "internal";
  return null;
}

async function sendRecoveryNotice(deps: RecoveryDeps, notice: RecoveryNotice): Promise<boolean> {
  try {
    await sendPromptToAgent({
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      agentId: notice.agentId,
      prompt: formatSystemNotificationPrompt(formatRecoveryNotice(notice)),
      unarchive: false,
      logger: deps.logger,
    });
    deps.logger.info(
      {
        agentId: notice.agentId,
        cause: notice.cause,
        lostWaits: notice.lostWaits?.pending ?? 0,
        turnInterrupted: notice.turnInterrupted === true,
      },
      "restart_recovery.notice_sent",
    );
    return true;
  } catch (error) {
    deps.logger.error({ err: error, agentId: notice.agentId }, "restart_recovery.notice_failed");
    return false;
  }
}

/**
 * Prompt one agent with a recovery notice, unless it is gone. Inside its cooldown the notice is
 * deferred to the cooldown's end (delta 153); a notice already owed is merged into this one.
 */
export async function deliverRecoveryNotice(
  deps: RecoveryDeps,
  notice: RecoveryNotice,
): Promise<boolean> {
  const record = await deps.agentStorage.get(notice.agentId);
  const dropReason = dropReasonForRecord(record);
  if (dropReason) {
    dropOwedNotice(deps, notice.agentId, dropReason);
    return false;
  }
  if (!deps.journal.claimRecovery(notice.agentId)) {
    const merged = deps.journal.deferNotice(notice);
    const dueInMs = scheduleDeferredDelivery(deps, notice.agentId);
    deps.logger.info(
      {
        agentId: notice.agentId,
        cause: merged.cause,
        lostWaits: merged.lostWaits?.pending ?? 0,
        turnInterrupted: merged.turnInterrupted === true,
        dueInMs,
      },
      "restart_recovery.notice_deferred",
    );
    return false;
  }
  setPendingDelivery(deps, notice.agentId, null);
  const owed = deps.journal.takeDeferredNotice(notice.agentId);
  return sendRecoveryNotice(deps, owed ? mergeRecoveryNotices(owed, notice) : notice);
}

/**
 * Delta 153: deliver the notice owed to `agentId` once its cooldown has ended, unless the agent is
 * gone, closed, or already running a turn someone started after the restart. In that last case a
 * notice with lost waits is retried when that turn ends (the turn may not know about the waits);
 * one without lost waits is dropped, since the agent is working again.
 */
export async function deliverDeferredRecoveryNotice(
  deps: RecoveryDeps,
  agentId: string,
): Promise<boolean> {
  const owed = deps.journal.peekDeferredNotice(agentId);
  if (!owed) return false;
  if (deps.journal.currentTime().getTime() - owed.deferredAt.getTime() > JOURNAL_MAX_AGE_MS) {
    dropOwedNotice(deps, agentId, "stale");
    return false;
  }
  if (deps.journal.cooldownRemainingMs(agentId) > 0) {
    scheduleDeferredDelivery(deps, agentId);
    return false;
  }
  const dropReason = dropReasonForRecord(await deps.agentStorage.get(agentId));
  if (dropReason) {
    dropOwedNotice(deps, agentId, dropReason);
    return false;
  }
  const live = deps.agentManager.getAgent(agentId);
  if (live?.lifecycle === "closed") {
    dropOwedNotice(deps, agentId, "closed");
    return false;
  }
  if (live && (live.lifecycle === "running" || live.lifecycle === "initializing")) {
    if ((owed.lostWaits?.pending ?? 0) === 0) {
      dropOwedNotice(deps, agentId, "agent_running");
      return false;
    }
    deliverWhenTurnEnds(deps, agentId);
    deps.logger.info(
      { agentId, lostWaits: owed.lostWaits?.pending ?? 0, waitingFor: "turn_end" },
      "restart_recovery.notice_deferred",
    );
    return false;
  }
  if (!deps.journal.claimRecovery(agentId)) {
    scheduleDeferredDelivery(deps, agentId);
    return false;
  }
  setPendingDelivery(deps, agentId, null);
  const notice = deps.journal.takeDeferredNotice(agentId);
  return notice ? sendRecoveryNotice(deps, notice) : false;
}

function collectLostNotices(
  previous: RecoveryJournal,
  writtenAt: Date,
): Map<string, RecoveryNotice> {
  const lostById = new Map<string, RecoveryNotice>();
  for (const [agentId, entry] of Object.entries(previous.agents)) {
    const lostWaits = entry.waits && entry.waits.pending > 0 ? entry.waits : undefined;
    if (!lostWaits && !entry.running) continue;
    lostById.set(agentId, {
      agentId,
      cause: "daemon_restart",
      ...(lostWaits ? { lostWaits } : {}),
      ...(entry.running ? { turnInterrupted: true } : {}),
      at: writtenAt,
    });
  }
  return lostById;
}

/**
 * Re-arm a watcher whose child is about to be woken, deliver the finish notification of a child
 * that had already settled when the shutdown cut the notification off, and re-arm the continuing
 * watch of a child whose caller had nothing owed (delta 106) without loading that child.
 */
async function recoverWatcher(
  deps: RecoveryDeps,
  childAgentId: string,
  watcher: JournalWatcherEntry,
  childWillBeWoken: boolean,
): Promise<"rearmed" | "delivered" | "skipped"> {
  try {
    const [child, caller] = await Promise.all([
      deps.agentStorage.get(childAgentId),
      deps.agentStorage.get(watcher.callerAgentId),
    ]);
    if (!child || child.archivedAt || !caller || caller.archivedAt) return "skipped";
    const finishOwed = watcher.finishOwed ?? true;
    const archiveOnFinish = archivesOnFinish(child.labels);
    const watch = (resume?: { finishOwed: boolean; lastReportHash: string | null }) =>
      setupFinishNotification({
        agentManager: deps.agentManager,
        agentStorage: deps.agentStorage,
        childAgentId,
        callerAgentId: watcher.callerAgentId,
        requireParentOwnership: watcher.requireParentOwnership,
        ...(resume ? { resume: { ...resume, archiveOnFinish } } : {}),
        logger: deps.logger,
      });
    const continuing = { finishOwed: false, lastReportHash: watcher.lastReportHash ?? null };
    if (!finishOwed && !childWillBeWoken) {
      // Nothing owed and nothing to wake: listen again, and leave the child unloaded until used.
      watch(continuing);
      return "rearmed";
    }
    await ensureAgentLoaded(childAgentId, {
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      logger: deps.logger,
    });
    if (childWillBeWoken) {
      watch(finishOwed ? undefined : continuing);
      return "rearmed";
    }
    const message = await deps.agentManager.getLastAssistantMessage(childAgentId);
    const delivery = await deliverFinishNotification({
      agentManager: deps.agentManager,
      agentStorage: deps.agentStorage,
      childAgentId,
      callerAgentId: watcher.callerAgentId,
      requireParentOwnership: watcher.requireParentOwnership,
      reason: child.lastStatus === "error" ? "errored" : "finished",
      archiveAfter: archiveOnFinish,
      lastAssistantMessage: message,
      logger: deps.logger,
    });
    if (delivery !== "delivered") return "skipped";
    if (!archiveOnFinish && getParentAgentIdFromLabels(child.labels) === watcher.callerAgentId) {
      watch({ finishOwed: false, lastReportHash: message ? finishReportHash(message) : null });
    }
    return "delivered";
  } catch (error) {
    deps.logger.error({ err: error, childAgentId }, "restart_recovery.watcher_failed");
    return "skipped";
  }
}

/** Delta 153: notices an earlier start deferred and no loss of this restart has merged. */
async function deliverOwedRecoveryNotices(
  deps: RecoveryDeps,
  handled: ReadonlySet<string>,
): Promise<string[]> {
  const notified: string[] = [];
  for (const agentId of deps.journal.deferredAgentIds()) {
    if (handled.has(agentId)) continue;
    if (await deliverDeferredRecoveryNotice(deps, agentId)) notified.push(agentId);
  }
  return notified;
}

export interface RestartRecoveryResult {
  notified: string[];
  rearmed: string[];
  delivered: string[];
  /** Delta 131: callers whose held finish notices were put back in their batch. */
  heldRestored: string[];
  skippedStale: boolean;
}

/**
 * After a start: re-arm journaled child watchers, deliver a finish notification the shutdown cut
 * off, and prompt every agent whose waits or turn the restart killed.
 */
export async function runRestartRecovery(
  deps: RecoveryDeps & { previous: RecoveryJournal | null; now?: () => Date },
): Promise<RestartRecoveryResult> {
  const result: RestartRecoveryResult = {
    notified: [],
    rearmed: [],
    delivered: [],
    heldRestored: [],
    skippedStale: false,
  };
  const previous = deps.previous;
  if (!previous) return result;
  const now = (deps.now ?? (() => new Date()))();
  const writtenAt = new Date(previous.writtenAt);
  if (
    !Number.isFinite(writtenAt.getTime()) ||
    now.getTime() - writtenAt.getTime() > JOURNAL_MAX_AGE_MS
  ) {
    deps.logger.warn({ writtenAt: previous.writtenAt }, "restart_recovery.journal_stale");
    result.skippedStale = true;
    deps.journal.settleAllPrevious();
    // Notices still owed from before are at least as old; each drops itself as stale.
    await deliverOwedRecoveryNotices(deps, new Set());
    return result;
  }

  const lostById = collectLostNotices(previous, writtenAt);

  // Watchers first, so a child woken below reports its finish to its parent.
  for (const [childAgentId, watcher] of Object.entries(previous.watchers)) {
    const outcome = await recoverWatcher(deps, childAgentId, watcher, lostById.has(childAgentId));
    deps.journal.settlePrevious("watchers", childAgentId);
    if (outcome === "rearmed") result.rearmed.push(childAgentId);
    if (outcome === "delivered") result.delivered.push(childAgentId);
  }

  // Delta 131: after the watchers, so siblings still working keep the batch open.
  for (const [callerAgentId, notices] of Object.entries(previous.heldFinishNotices ?? {})) {
    if (!Array.isArray(notices) || notices.length === 0) continue;
    try {
      const caller = await deps.agentStorage.get(callerAgentId);
      // The workers were archived when their notices were held; nothing else is owed.
      if (!caller || caller.archivedAt) continue;
      restoreHeldFinishNotices({
        agentManager: deps.agentManager,
        agentStorage: deps.agentStorage,
        callerAgentId,
        notices,
        logger: deps.logger,
      });
      deps.journal.settlePrevious("heldFinishNotices", callerAgentId);
      result.heldRestored.push(callerAgentId);
    } catch (error) {
      deps.logger.error({ err: error, callerAgentId }, "restart_recovery.held_notices_failed");
    }
  }

  for (const notice of lostById.values()) {
    if (await deliverRecoveryNotice(deps, notice)) result.notified.push(notice.agentId);
    deps.journal.settlePrevious("agents", notice.agentId);
  }
  deps.journal.settleAllPrevious();
  result.notified.push(...(await deliverOwedRecoveryNotices(deps, new Set(lostById.keys()))));
  deps.logger.info(
    {
      notified: result.notified.length,
      rearmed: result.rearmed.length,
      delivered: result.delivered.length,
      heldRestored: result.heldRestored.length,
    },
    "restart_recovery.done",
  );
  return result;
}
