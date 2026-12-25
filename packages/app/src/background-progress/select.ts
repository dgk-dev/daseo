import type { AgentBackgroundWaitsPayload } from "@getpaseo/protocol/messages";
import type { Agent, useSessionStore } from "@/stores/session-store";

type SessionStoreSnapshot = ReturnType<typeof useSessionStore.getState>;

/**
 * The background waits a finished turn still has to show, also when it ended in an error: pending
 * ones, which will still wake the agent, and lost ones until its next turn. Undefined while a turn
 * runs or nothing waits.
 */
export function selectAgentBackgroundWaits(
  state: SessionStoreSnapshot,
  serverId: string,
  agentId: string,
): AgentBackgroundWaitsPayload | undefined {
  const session = state.sessions[serverId];
  const agent = session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId);
  return agent && hasWaitsToShow(agent) ? agent.backgroundWaits : undefined;
}

function hasWaitsToShow(agent: Pick<Agent, "status" | "backgroundWaits">): boolean {
  const waits = agent.backgroundWaits;
  if (!waits) return false;
  if ((agent.status === "idle" || agent.status === "error") && waits.pending > 0) return true;
  const inTurn = agent.status === "running" || agent.status === "initializing";
  return !inTurn && (waits.lost?.length ?? 0) > 0;
}

/**
 * The waits without their times, for a view that only counts or names them: the host reports the
 * times every few seconds, and such a view must not re-render for that.
 */
export function omitWaitTimes(waits: AgentBackgroundWaitsPayload): AgentBackgroundWaitsPayload {
  return { pending: waits.pending, labels: waits.labels };
}
