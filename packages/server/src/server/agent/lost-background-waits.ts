// Local fork (DASEO.md delta 180): waits that died without waking their agent, as the snapshot
// shows them until the agent's next turn starts.

import type { AgentLostBackgroundWaitPayload } from "@getpaseo/protocol/messages";

import type { RecoveryCause, RecoveryJournal } from "./restart-recovery.js";

export interface LostBackgroundWaits {
  cause: RecoveryCause;
  at: Date;
  waits: { pending: number; labels: string[] };
}

const MAX_LOST_WAITS = 8;
/** A wait known only by the count: a session reports at most three labels. */
const UNLABELLED_WAIT = "Background wait";

export function describeLostBackgroundWaits(
  lost: LostBackgroundWaits,
): AgentLostBackgroundWaitPayload[] {
  const labels = lost.waits.labels.filter((label) => label.length > 0);
  const count = Math.min(Math.max(lost.waits.pending, labels.length), MAX_LOST_WAITS);
  return Array.from({ length: count }, (_, index) => ({
    label: labels[index] ?? UNLABELLED_WAIT,
    at: lost.at.getTime(),
    cause: lost.cause,
  }));
}

export function appendLostBackgroundWaits(
  current: readonly AgentLostBackgroundWaitPayload[],
  lost: LostBackgroundWaits,
): AgentLostBackgroundWaitPayload[] {
  return [...describeLostBackgroundWaits(lost), ...current].slice(0, MAX_LOST_WAITS);
}

/**
 * Shows what the previous daemon's journal says each agent lost, so clients see it before the
 * agents are told (5 s after listen, or later when a cooldown defers the notice, delta 153): the
 * waits the shutdown killed, and the waits of notices that were still deferred.
 */
export function restoreLostBackgroundWaits(
  previous: RecoveryJournal | null,
  record: (agentId: string, lost: LostBackgroundWaits) => void,
): void {
  if (!previous) return;
  for (const [agentId, notice] of Object.entries(previous.deferredNotices ?? {})) {
    if (!notice.lostWaits) continue;
    record(agentId, { cause: notice.cause, at: new Date(notice.at), waits: notice.lostWaits });
  }
  for (const [agentId, entry] of Object.entries(previous.agents)) {
    if (!entry.waits) continue;
    const at = new Date(previous.writtenAt);
    record(agentId, { cause: "daemon_restart", at, waits: entry.waits });
  }
}
