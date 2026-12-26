import { useSessionStore } from "@/stores/session-store";
import { describeLostWork, selectUnfinishedWork } from "@/subagents/unfinished-work";
import type { confirmDialog } from "@/utils/confirm-dialog";

export interface ListArchiveDeps {
  confirmLabel: string;
  cancelLabel: string;
  confirm: typeof confirmDialog;
  /** The sheet for a running agent or a host that is offline. */
  showSheet: () => void;
  archive: () => void;
}

/** A long press on a row: a finished agent goes right away, one that would lose something is asked about. */
export async function requestListArchive(
  agent: { serverId: string; id: string; status: string },
  { confirmLabel, cancelLabel, confirm, showSheet, archive }: ListArchiveDeps,
): Promise<void> {
  const state = useSessionStore.getState();
  const unfinished = selectUnfinishedWork(state, agent.serverId, agent.id);
  const isRunning = agent.status === "running" || unfinished?.isRunning;
  if (isRunning || !state.sessions[agent.serverId]?.client) return showSheet();
  if (!unfinished) return archive();
  const intro = "This agent is not finished. Archiving it will end what it still has going.";
  const confirmed = await confirm({
    title: "Archive unfinished agent?",
    message: [intro, describeLostWork(unfinished)].filter(Boolean).join(" "),
    confirmLabel,
    cancelLabel,
    destructive: true,
  });
  if (confirmed) archive();
}
