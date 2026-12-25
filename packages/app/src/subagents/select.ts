import { useCallback, useEffect, useMemo } from "react";
import { omitWaitTimes } from "@/background-progress/select";
import { usePendingArchiveAgentIds } from "@/hooks/use-archive-agent";
import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { refreshProviderSubagents, useProviderSubagentStore } from "./provider-store";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { isAgentWaitingInBackground } from "@getpaseo/protocol/agent-state-bucket";
import { hasSubagentProgress, type SubagentProgressFacts } from "./row-progress";
import {
  agentNeedsInput,
  groupAgentsByParent,
  hasUnfinishedSubagent,
  type ChildrenByParent,
} from "./unfinished-work";

export interface PaseoSubagentRow {
  kind: "paseo";
  id: Agent["id"];
  provider: Agent["provider"];
  title: Agent["title"];
  /** Managed agents have a real title, so the union's task line is always absent for them. */
  description: null;
  subtitle: null;
  status: Agent["status"];
  requiresAttention: Agent["requiresAttention"];
  /** How many wait and their labels. Their times are read by `useSubagentProgressFacts`. */
  backgroundWaits?: Agent["backgroundWaits"];
  createdAt: Agent["createdAt"];
  /** Present when the agent waits on a permission or other input from the user. */
  needsInput?: true;
  /** When it asked. Absent when the host does not report it, as for a subagent's permission. */
  needsInputSince?: Date;
  /** Present while a subagent of its own still works; the track lists direct children only. */
  hasUnfinishedSubagent?: true;
  /**
   * The agent's last activity, carried only once it is no longer working so a running agent's
   * every event does not re-render the track. The track shows the total time up to it.
   */
  endedAt?: Date;
}

export interface ProviderSubagentRow {
  kind: "provider";
  id: string;
  parentAgentId: string;
  provider: ProviderSubagentDescriptorPayload["provider"];
  // `title` is the subagent type ("Explore", "general-purpose") and repeats across a fan-out;
  // `description` is the task it was given. Both are carried so presentation can choose which
  // one names the row — collapsing them here is what makes every row read alike.
  title: string | null;
  description: string | null;
  /** Compact provider-owned context. The app displays it without interpreting its contents. */
  subtitle: string | null;
  status: ProviderSubagentDescriptorPayload["status"];
  requiresAttention: boolean;
  createdAt: Date;
  /** The descriptor's last update, carried only once the subagent has stopped running. */
  endedAt?: Date;
}

export type SubagentRow = PaseoSubagentRow | ProviderSubagentRow;

type SessionStoreSnapshot = ReturnType<typeof useSessionStore.getState>;
type ProviderSubagentStoreSnapshot = ReturnType<typeof useProviderSubagentStore.getState>;

interface SelectSubagentsParams {
  serverId: string;
  parentAgentId: string;
}

const EMPTY_SUBAGENT_ROWS: SubagentRow[] = [];
const EMPTY_PROVIDER_SUBAGENT_ROWS: ProviderSubagentRow[] = [];

function toSubagentRow(agent: Agent, children: ChildrenByParent): SubagentRow {
  const needsInput = agentNeedsInput(agent);
  const askedAt = agent.attentionReason === "permission" ? agent.attentionTimestamp : null;
  return {
    kind: "paseo",
    id: agent.id,
    provider: agent.provider,
    title: agent.title,
    description: null,
    subtitle: null,
    status: agent.status,
    requiresAttention: agent.requiresAttention,
    ...(agent.backgroundWaits ? { backgroundWaits: omitWaitTimes(agent.backgroundWaits) } : {}),
    createdAt: agent.createdAt,
    ...(needsInput ? { needsInput: true as const } : {}),
    ...(needsInput && askedAt ? { needsInputSince: askedAt } : {}),
    ...(hasUnfinishedSubagent(agent, children) ? { hasUnfinishedSubagent: true as const } : {}),
    ...(isAgentWorking(agent) ? {} : { endedAt: agent.lastActivityAt }),
  };
}

function isAgentWorking(agent: Agent): boolean {
  return (
    agent.status === "running" ||
    agent.status === "initializing" ||
    isAgentWaitingInBackground({ status: agent.status, backgroundWaits: agent.backgroundWaits })
  );
}

export function selectSubagentsForParent(
  state: SessionStoreSnapshot,
  params: SelectSubagentsParams,
  pendingArchiveIds: ReadonlySet<string>,
): SubagentRow[] {
  const agents = state.sessions[params.serverId]?.agents;
  if (!agents || agents.size === 0) {
    return EMPTY_SUBAGENT_ROWS;
  }

  const members: Agent[] = [];
  for (const agent of agents.values()) {
    if (
      agent.archivedAt ||
      pendingArchiveIds.has(agent.id) ||
      agent.parentAgentId !== params.parentAgentId
    ) {
      continue;
    }
    members.push(agent);
  }

  if (members.length === 0) {
    return EMPTY_SUBAGENT_ROWS;
  }

  const children = groupAgentsByParent(agents.values());
  const rows = members.map((agent) => toSubagentRow(agent, children));
  rows.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  return rows;
}

export function selectProviderSubagentsForParent(
  state: ProviderSubagentStoreSnapshot,
  params: SelectSubagentsParams,
  supported: boolean,
): ProviderSubagentRow[] {
  if (!supported) return EMPTY_PROVIDER_SUBAGENT_ROWS;
  const rows: ProviderSubagentRow[] = [];
  const prefix = `${params.serverId}\0${params.parentAgentId}\0`;
  for (const [key, subagent] of state.descriptors) {
    if (!key.startsWith(prefix) || state.hiddenFromTrack.has(key)) continue;
    rows.push({
      kind: "provider",
      id: subagent.id,
      parentAgentId: subagent.parentAgentId,
      provider: subagent.provider,
      title: subagent.title,
      description: subagent.description,
      subtitle: subagent.subtitle ?? null,
      status: subagent.status,
      requiresAttention: subagent.status === "failed",
      createdAt: new Date(subagent.createdAt),
      ...(subagent.status === "running" ? {} : { endedAt: new Date(subagent.updatedAt) }),
    });
  }
  rows.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  return rows;
}

export function useSubagentsForParent(params: SelectSubagentsParams): SubagentRow[] {
  const pendingArchiveIds = usePendingArchiveAgentIds(params.serverId);
  const paseoRows = useStoreWithEqualityFn(
    useSessionStore,
    (state) => selectSubagentsForParent(state, params, pendingArchiveIds),
    equal,
  );
  const supported = useSessionStore(
    (state) => state.sessions[params.serverId]?.serverInfo?.features?.providerSubagents === true,
  );
  const providerRows = useStoreWithEqualityFn(
    useProviderSubagentStore,
    (state) => selectProviderSubagentsForParent(state, params, supported),
    equal,
  );
  const client = useSessionStore((state) => state.sessions[params.serverId]?.client ?? null);

  useEffect(() => {
    if (!client || !supported) return;
    void refreshProviderSubagents(client, params.serverId, params.parentAgentId).catch(
      () => undefined,
    );
  }, [client, params.parentAgentId, params.serverId, supported]);

  return useMemo(() => {
    if (providerRows.length === 0) return paseoRows;
    const rows = [...paseoRows, ...providerRows];
    rows.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
    return rows;
  }, [paseoRows, providerRows]);
}

const EMPTY_PROGRESS_FACTS: ReadonlyMap<string, SubagentProgressFacts> = new Map();

export function selectSubagentProgressFacts(
  state: SessionStoreSnapshot,
  params: { serverId: string; agentIds: readonly string[] },
): ReadonlyMap<string, SubagentProgressFacts> {
  const agents = state.sessions[params.serverId]?.agents;
  const facts = new Map<string, SubagentProgressFacts>();
  for (const id of params.agentIds) {
    const agent = agents?.get(id);
    if (!agent) continue;
    const progress = { backgroundWaits: agent.backgroundWaits, workPulse: agent.workPulse };
    if (hasSubagentProgress(progress)) facts.set(id, progress);
  }
  return facts.size > 0 ? facts : EMPTY_PROGRESS_FACTS;
}

// `fast-deep-equal` sees no keys in a Map and calls any two of them equal.
function areProgressFactsEqual(
  left: ReadonlyMap<string, SubagentProgressFacts>,
  right: ReadonlyMap<string, SubagentProgressFacts>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  return [...left].every(([id, facts]) => right.has(id) && equal(facts, right.get(id)));
}

/**
 * The times behind the rows. They change every few seconds, so they stay out of
 * `useSubagentsForParent`, whose caller also renders the composer; only the track's own leaves
 * subscribe here.
 */
export function useSubagentProgressFacts(
  serverId: string,
  agentIds: readonly string[],
): ReadonlyMap<string, SubagentProgressFacts> {
  const select = useCallback(
    (state: SessionStoreSnapshot) => selectSubagentProgressFacts(state, { serverId, agentIds }),
    [agentIds, serverId],
  );
  return useStoreWithEqualityFn(useSessionStore, select, areProgressFactsEqual);
}

/** Whether any row has more to show than its lifecycle; false for an older host. */
export function useHasSubagentProgress(serverId: string, agentIds: readonly string[]): boolean {
  return useSessionStore(
    (state) => selectSubagentProgressFacts(state, { serverId, agentIds }).size > 0,
  );
}

/** The lead's last activity (ms) while it is idle with nothing pending that would wake it. */
export function selectLeadIdleSince(
  state: SessionStoreSnapshot,
  params: SelectSubagentsParams,
): number | null {
  const session = state.sessions[params.serverId];
  const lead =
    session?.agents.get(params.parentAgentId) ?? session?.agentDetails.get(params.parentAgentId);
  if (!lead || lead.status !== "idle" || (lead.backgroundWaits?.pending ?? 0) > 0) return null;
  return lead.lastActivityAt.getTime();
}
