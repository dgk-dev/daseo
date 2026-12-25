import { describeLostWork, type UnfinishedWork } from "@/subagents/unfinished-work";

export interface RunningAgentCloseWords {
  title: string;
  message: string;
}

/**
 * What to ask before closing an agent's tab archives it; null when nothing would be lost. The
 * translated words are those of a running agent; what else is lost follows them.
 */
export function resolveCloseAgentConfirmation(
  work: UnfinishedWork | null,
  running: RunningAgentCloseWords,
): RunningAgentCloseWords | null {
  if (!work) return null;
  const lost = describeLostWork(work);
  if (work.isRunning) {
    return { title: running.title, message: [running.message, lost].filter(Boolean).join(" ") };
  }
  return {
    title: "Archive unfinished agent?",
    message: ["This agent is not finished. Closing the tab will archive it.", lost]
      .filter(Boolean)
      .join(" "),
  };
}

/** Added to the question before several tabs close at once; null when none of their agents works. */
export function describeUnfinishedAgentTabs(unfinishedCount: number): string | null {
  if (unfinishedCount === 0) return null;
  return unfinishedCount === 1
    ? "1 agent is not finished: its running work and background waits will be stopped, and an open question dropped."
    : `${unfinishedCount} agents are not finished: their running work and background waits will be stopped, and open questions dropped.`;
}
