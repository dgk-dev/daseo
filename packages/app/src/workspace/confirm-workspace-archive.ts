import {
  buildWorktreeArchiveRiskReasons,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  type WorktreeArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import {
  describeLostWorkspaceWork,
  type UnfinishedWorkspaceWork,
} from "@/subagents/unfinished-work";
import { confirmDialog } from "@/utils/confirm-dialog";

export interface WorkspaceArchiveQuestion {
  name: string;
  /** Null when archiving it cannot lose changes: only a worktree's directory is removed. */
  worktreeRisk: WorktreeArchiveRisk | null;
  unfinished: UnfinishedWorkspaceWork | null;
}

/** Asks once, and only when something is lost; a finished workspace is archived right away. */
export async function confirmWorkspaceArchive(
  { name, worktreeRisk, unfinished }: WorkspaceArchiveQuestion,
  labels: WorktreeArchiveWarningLabels = DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  confirm: typeof confirmDialog = confirmDialog,
): Promise<boolean> {
  const reasons = [
    ...(worktreeRisk ? buildWorktreeArchiveRiskReasons(worktreeRisk, labels) : []),
    ...(unfinished ? describeLostWorkspaceWork(unfinished) : []),
  ];
  if (reasons.length === 0) return true;
  return await confirm({
    title: labels.title(name),
    message: reasons.join("\n"),
    confirmLabel: labels.confirm,
    cancelLabel: labels.cancel,
    destructive: true,
  });
}
