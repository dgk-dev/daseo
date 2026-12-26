import { hasOpenAgentTab } from "@getpaseo/protocol/agent-labels";
import type { Agent, useSessionStore } from "@/stores/session-store";

/**
 * What an agent still has going when it is about to be archived. Its status alone does not tell: an
 * idle agent can wait for a build that will wake it, for the user's answer, or for a subagent of
 * its own, and archiving ends all of that without a word.
 */
export interface UnfinishedWork {
  isRunning: boolean;
  pendingWaits: number;
  /** The names of the waits the host reported; it can report fewer than are pending. */
  waitLabels: string[];
  hasQuestion: boolean;
  /** Working subagents, at any depth, that the host archives together with it. */
  archivedSubagents: number;
  /** Working subagents that stay and lose it: they have a tab of their own or another workspace. */
  leftSubagents: number;
}

type WorkFacts = Pick<Agent, "status"> &
  Partial<Pick<Agent, "backgroundWaits" | "pendingPermissions" | "attentionReason">>;
type FamilyFacts = WorkFacts &
  Pick<Agent, "id"> &
  Partial<Pick<Agent, "archivedAt" | "parentAgentId" | "workspaceId" | "labels">>;

export function agentNeedsInput(agent: Omit<WorkFacts, "status">): boolean {
  return (agent.pendingPermissions?.length ?? 0) > 0 || agent.attentionReason === "permission";
}

function isAgentUnfinished(agent: WorkFacts): boolean {
  return (
    agent.status === "running" ||
    agent.status === "initializing" ||
    (agent.backgroundWaits?.pending ?? 0) > 0 ||
    agentNeedsInput(agent)
  );
}

export type ChildrenByParent = ReadonlyMap<string, readonly FamilyFacts[]>;

export function groupAgentsByParent(agents: Iterable<FamilyFacts>): ChildrenByParent {
  const children = new Map<string, FamilyFacts[]>();
  for (const agent of agents) {
    if (!agent.parentAgentId || agent.archivedAt) continue;
    const siblings = children.get(agent.parentAgentId);
    if (siblings) siblings.push(agent);
    else children.set(agent.parentAgentId, [agent]);
  }
  return children;
}

/** The same rule as the daemon's cascade (`shouldDetachFromArchivedParent`). */
function staysWhenParentIsArchived(parent: FamilyFacts, child: FamilyFacts): boolean {
  const isOtherWorkspace =
    parent.workspaceId !== undefined &&
    child.workspaceId !== undefined &&
    parent.workspaceId !== child.workspaceId;
  return isOtherWorkspace || hasOpenAgentTab(child.labels);
}

function countUnfinishedSubagents(
  agent: FamilyFacts,
  children: ChildrenByParent,
): { archived: number; left: number } {
  const counts = { archived: 0, left: 0 };
  const seen = new Set([agent.id]);
  const visit = (parent: FamilyFacts, isParentLeft: boolean) => {
    for (const child of children.get(parent.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const isLeft = isParentLeft || staysWhenParentIsArchived(parent, child);
      if (isAgentUnfinished(child)) counts[isLeft ? "left" : "archived"] += 1;
      visit(child, isLeft);
    }
  };
  visit(agent, false);
  return counts;
}

export function hasUnfinishedSubagent(agent: FamilyFacts, children: ChildrenByParent): boolean {
  const { archived, left } = countUnfinishedSubagents(agent, children);
  return archived + left > 0;
}

/** Null when nothing is lost by archiving the agent. */
export function findUnfinishedWork(
  agent: FamilyFacts | null | undefined,
  children: ChildrenByParent,
): UnfinishedWork | null {
  if (!agent) return null;
  const subagents = countUnfinishedSubagents(agent, children);
  if (!isAgentUnfinished(agent) && subagents.archived + subagents.left === 0) return null;
  return {
    isRunning: agent.status === "running",
    pendingWaits: agent.backgroundWaits?.pending ?? 0,
    waitLabels: agent.backgroundWaits?.labels ?? [],
    hasQuestion: agentNeedsInput(agent),
    archivedSubagents: subagents.archived,
    leftSubagents: subagents.left,
  };
}

export function selectUnfinishedWork(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): UnfinishedWork | null {
  const session = state.sessions[serverId];
  if (!session) return null;
  const agent = session.agents.get(agentId) ?? session.agentDetails.get(agentId);
  return findUnfinishedWork(agent, groupAgentsByParent(session.agents.values()));
}

/**
 * One sentence for each thing that ends with the agent, beyond its own running turn. English in
 * every locale, like the background line that shows the same waits.
 */
export function describeLostWork(work: UnfinishedWork): string {
  const { pendingWaits, archivedSubagents, leftSubagents } = work;
  const sentences: string[] = [];
  if (pendingWaits > 0) {
    const names = formatWaitNames(work);
    sentences.push(
      pendingWaits === 1
        ? `Its background wait will be stopped and will not wake it${names}.`
        : `Its ${pendingWaits} background waits will be stopped and will not wake it${names}.`,
    );
  }
  if (work.hasQuestion) {
    sentences.push("Its question to you will be dropped without an answer.");
  }
  if (archivedSubagents > 0) {
    const noun = archivedSubagents === 1 ? "subagent" : "subagents";
    sentences.push(`${archivedSubagents} working ${noun} will be stopped and archived with it.`);
  }
  if (leftSubagents > 0) {
    const noun = leftSubagents === 1 ? "subagent" : "subagents";
    sentences.push(`${leftSubagents} working ${noun} will go on without it.`);
  }
  return sentences.join(" ");
}

/** What the agents of a workspace still have going together; archiving it ends all of them. */
export interface UnfinishedWorkspaceWork extends Pick<
  UnfinishedWork,
  "pendingWaits" | "waitLabels"
> {
  workingAgents: number;
  questions: number;
}

/** Null when nothing is lost by archiving the workspace. */
export function findUnfinishedWorkspaceWork(
  agents: Iterable<FamilyFacts>,
  workspaceId: string,
): UnfinishedWorkspaceWork | null {
  const work: UnfinishedWorkspaceWork = {
    workingAgents: 0,
    questions: 0,
    pendingWaits: 0,
    waitLabels: [],
  };
  for (const agent of agents) {
    // The same rule as the daemon: every agent with this workspace's id, whoever its parent is.
    if (agent.workspaceId !== workspaceId || agent.archivedAt) continue;
    const needsInput = agentNeedsInput(agent);
    // An agent that asks is "running" too, and what it loses is the question.
    if (needsInput) work.questions += 1;
    else if (agent.status === "running" || agent.status === "initializing") work.workingAgents += 1;
    work.pendingWaits += agent.backgroundWaits?.pending ?? 0;
    work.waitLabels.push(...(agent.backgroundWaits?.labels ?? []));
  }
  return work.workingAgents + work.questions + work.pendingWaits > 0 ? work : null;
}

/** One line for each thing that ends with the workspace, like `describeLostWork`. */
export function describeLostWorkspaceWork(work: UnfinishedWorkspaceWork): string[] {
  const { workingAgents, questions, pendingWaits } = work;
  const lines: string[] = [];
  if (workingAgents > 0) {
    lines.push(
      workingAgents === 1
        ? "1 agent is still working and will be stopped."
        : `${workingAgents} agents are still working and will be stopped.`,
    );
  }
  if (pendingWaits > 0) {
    const names = formatWaitNames(work);
    lines.push(
      pendingWaits === 1
        ? `1 background wait will be stopped and will not wake its agent${names}.`
        : `${pendingWaits} background waits will be stopped and will not wake their agents${names}.`,
    );
  }
  if (questions > 0) {
    lines.push(
      questions === 1
        ? "1 question to you will be dropped without an answer."
        : `${questions} questions to you will be dropped without an answer.`,
    );
  }
  return lines;
}

function formatWaitNames({
  pendingWaits,
  waitLabels,
}: Pick<UnfinishedWork, "pendingWaits" | "waitLabels">): string {
  const names = waitLabels.slice(0, 3);
  if (names.length === 0) return "";
  const more = pendingWaits - names.length;
  return `: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
