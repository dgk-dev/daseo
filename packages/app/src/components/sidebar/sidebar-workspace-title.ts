import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { WorkspaceTitleSource } from "@/hooks/use-settings";
import { STATUS_BUCKET_LABELS } from "@/hooks/sidebar-status-view-model";
import { resolveWorkspaceTitleLines, type WorkspaceTitleLines } from "@/workspace/title-lines";

export function resolveSidebarWorkspaceTitleLines(input: {
  workspace: Pick<SidebarWorkspaceEntry, "name" | "currentBranch" | "nowLine">;
  workspaceTitleSource: WorkspaceTitleSource;
}): WorkspaceTitleLines {
  const { name, currentBranch, nowLine } = input.workspace;
  return resolveWorkspaceTitleLines({
    name: input.workspaceTitleSource === "branch" ? (currentBranch ?? name) : name,
    nowLine,
  });
}

export function resolveSidebarWorkspaceAccessibilityLabel(input: {
  workspace: Pick<SidebarWorkspaceEntry, "name" | "currentBranch" | "statusBucket" | "nowLine">;
  workspaceTitleSource: WorkspaceTitleSource;
  leadingProjectName?: string | null;
  hostBadgeLabel?: string | null;
  pullRequestLabel?: string | null;
  serviceLabel?: string | null;
}): string {
  const { main, secondary } = resolveSidebarWorkspaceTitleLines(input);
  return [
    input.leadingProjectName,
    main,
    secondary,
    input.hostBadgeLabel,
    input.pullRequestLabel,
    input.serviceLabel,
    input.workspace.statusBucket === "done"
      ? null
      : STATUS_BUCKET_LABELS[input.workspace.statusBucket],
  ]
    .filter((label): label is string => Boolean(label))
    .join(", ");
}
