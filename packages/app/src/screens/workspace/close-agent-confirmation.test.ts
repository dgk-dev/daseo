import { describe, expect, it } from "vitest";
import type { UnfinishedWork } from "@/subagents/unfinished-work";
import {
  describeUnfinishedAgentTabs,
  resolveCloseAgentConfirmation,
} from "./close-agent-confirmation";

const running = { title: "Archive running agent?", message: "This agent is still running." };
const work = (overrides: Partial<UnfinishedWork>): UnfinishedWork => ({
  isRunning: false,
  pendingWaits: 0,
  waitLabels: [],
  hasQuestion: false,
  archivedSubagents: 0,
  leftSubagents: 0,
  ...overrides,
});

describe("closing an agent's tab", () => {
  it("asks nothing when nothing is lost", () => {
    expect(resolveCloseAgentConfirmation(null, running)).toBeNull();
    expect(describeUnfinishedAgentTabs(0)).toBeNull();
  });

  it("asks as before for a running agent, and adds what else ends with it", () => {
    expect(resolveCloseAgentConfirmation(work({ isRunning: true }), running)).toEqual(running);
    expect(
      resolveCloseAgentConfirmation(work({ isRunning: true, archivedSubagents: 1 }), running),
    ).toEqual({
      title: "Archive running agent?",
      message:
        "This agent is still running. 1 working subagent will be stopped and archived with it.",
    });
  });

  it("asks for an idle agent that a wait will still wake", () => {
    expect(
      resolveCloseAgentConfirmation(work({ pendingWaits: 1, waitLabels: ["deploy"] }), running),
    ).toEqual({
      title: "Archive unfinished agent?",
      message:
        "This agent is not finished. Closing the tab will archive it. Its background wait will be stopped and will not wake it: deploy.",
    });
  });

  it("counts the unfinished agents among several tabs", () => {
    expect(describeUnfinishedAgentTabs(1)).toMatch(/^1 agent is not finished/);
    expect(describeUnfinishedAgentTabs(3)).toMatch(/^3 agents are not finished/);
  });
});
