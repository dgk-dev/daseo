import { getOpenAgentTabLabel } from "@getpaseo/protocol/agent-labels";
import { describe, expect, it } from "vitest";
import {
  describeLostWork,
  describeLostWorkspaceWork,
  findUnfinishedWork,
  findUnfinishedWorkspaceWork,
  groupAgentsByParent,
} from "./unfinished-work";

type FamilyAgent = NonNullable<Parameters<typeof findUnfinishedWork>[0]>;

function agent(id: string, overrides: Partial<FamilyAgent> = {}): FamilyAgent {
  return { id, status: "idle", archivedAt: null, parentAgentId: null, labels: {}, ...overrides };
}

function lostWith(...agents: [FamilyAgent, ...FamilyAgent[]]): string | null {
  const work = findUnfinishedWork(agents[0], groupAgentsByParent(agents));
  return work && describeLostWork(work);
}

describe("what is lost with an agent", () => {
  it("is nothing for a finished one, also with finished or archived subagents", () => {
    expect(findUnfinishedWork(undefined, new Map())).toBeNull();
    expect(lostWith(agent("a"))).toBeNull();
    expect(
      lostWith(
        agent("a", { status: "error", backgroundWaits: { pending: 0, labels: [] } }),
        agent("b", { parentAgentId: "a" }),
        agent("c", { parentAgentId: "a", status: "running", archivedAt: new Date() }),
      ),
    ).toBeNull();
  });

  it("is its pending waits, also after a turn that failed", () => {
    const labels = ["web build", "deploy", "push"];
    expect(lostWith(agent("a", { backgroundWaits: { pending: 1, labels: ["web build"] } }))).toBe(
      "Its background wait will be stopped and will not wake it: web build.",
    );
    expect(lostWith(agent("a", { status: "error", backgroundWaits: { pending: 5, labels } }))).toBe(
      "Its 5 background waits will be stopped and will not wake it: web build, deploy, push and 2 more.",
    );
  });

  it("is its question to the user", () => {
    expect(lostWith(agent("a", { attentionReason: "permission" }))).toBe(
      "Its question to you will be dropped without an answer.",
    );
  });

  it("is every working subagent below it that the host archives with it", () => {
    expect(
      lostWith(
        agent("a", { workspaceId: "one" }),
        agent("b", { parentAgentId: "a", workspaceId: "one" }),
        agent("c", { parentAgentId: "b", status: "running", workspaceId: "one" }),
        agent("d", { parentAgentId: "a", status: "initializing", workspaceId: "one" }),
      ),
    ).toBe("2 working subagents will be stopped and archived with it.");
  });

  it("tells apart the subagents that stay, as the host does", () => {
    expect(
      lostWith(
        agent("a", { workspaceId: "one" }),
        agent("tab", {
          parentAgentId: "a",
          status: "running",
          labels: { [getOpenAgentTabLabel("client")]: "true" },
        }),
        agent("elsewhere", { parentAgentId: "a", workspaceId: "two" }),
        agent("below", { parentAgentId: "elsewhere", status: "running", workspaceId: "two" }),
      ),
    ).toBe("2 working subagents will go on without it.");
  });

  it("ends on agents that name each other as parent", () => {
    expect(
      lostWith(
        agent("a", { parentAgentId: "b" }),
        agent("b", { parentAgentId: "a", status: "running" }),
      ),
    ).toBe("1 working subagent will be stopped and archived with it.");
  });
});

describe("what is lost with a workspace", () => {
  function lines(...agents: FamilyAgent[]): string[] | null {
    const work = findUnfinishedWorkspaceWork(agents, "one");
    return work && describeLostWorkspaceWork(work);
  }

  it("is nothing when its agents are finished, archived or somewhere else", () => {
    expect(
      lines(
        agent("a", { workspaceId: "one", backgroundWaits: { pending: 0, labels: [] } }),
        agent("b", { workspaceId: "one", status: "running", archivedAt: new Date() }),
        agent("c", { workspaceId: "two", status: "running" }),
        agent("d", { status: "running" }),
      ),
    ).toBeNull();
  });

  it("is what every agent in it still has going, subagents with their own tab included", () => {
    expect(
      lines(
        agent("a", {
          workspaceId: "one",
          status: "running",
          backgroundWaits: { pending: 2, labels: ["build", "deploy"] },
        }),
        agent("b", {
          workspaceId: "one",
          parentAgentId: "a",
          status: "initializing",
          labels: { [getOpenAgentTabLabel("client")]: "true" },
        }),
        agent("c", { workspaceId: "one", status: "running", attentionReason: "permission" }),
        agent("d", { workspaceId: "one", backgroundWaits: { pending: 3, labels: ["push", "x"] } }),
      ),
    ).toEqual([
      "2 agents are still working and will be stopped.",
      "5 background waits will be stopped and will not wake their agents: build, deploy, push and 2 more.",
      "1 question to you will be dropped without an answer.",
    ]);
  });
});
