import type { Agent } from "@/stores/session-store";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { describeLostWork, type UnfinishedWork } from "./unfinished-work";

export interface ResolveArchiveSubagentDialogInput {
  title: Agent["title"] | null | undefined;
  status: Agent["status"] | null | undefined;
  /** What it still has going; absent or null when archiving it loses nothing. */
  unfinished?: UnfinishedWork | null;
}

function resolveSubagentLabel(title: Agent["title"] | null | undefined): string | null {
  if (typeof title !== "string") {
    return null;
  }
  const normalized = title.trim();
  if (!normalized) {
    return null;
  }
  if (normalized.toLowerCase() === "new agent") {
    return null;
  }
  return normalized;
}

function resolveArchiveWords(
  label: string,
  { status, unfinished }: ResolveArchiveSubagentDialogInput,
): Pick<ConfirmDialogInput, "title" | "message"> {
  const lost = unfinished ? describeLostWork(unfinished) : "";
  if (status === "running") {
    const message = `${label} is still running. Archiving it will stop the subagent and remove it from the track.`;
    return {
      title: "Archive running subagent?",
      message: [message, lost].filter(Boolean).join(" "),
    };
  }
  if (lost) {
    return {
      title: "Archive unfinished subagent?",
      message: `${label} is not finished. Archiving it will remove it from the track. ${lost}`,
    };
  }
  return {
    title: "Archive subagent?",
    message: `Remove ${label} from the track. The subagent will be archived.`,
  };
}

export function resolveArchiveSubagentDialog(
  input: ResolveArchiveSubagentDialogInput,
): ConfirmDialogInput {
  const subagentLabel = resolveSubagentLabel(input.title) ?? "this subagent";

  return {
    ...resolveArchiveWords(subagentLabel, input),
    confirmLabel: "Archive",
    cancelLabel: "Cancel",
    destructive: true,
  };
}

export interface ArchiveSubagentDeps {
  getSubagent: (subagentId: string) => ResolveArchiveSubagentDialogInput | undefined;
  confirm: (input: ConfirmDialogInput) => Promise<boolean>;
  archiveAgent: (input: { serverId: string; agentId: string }) => Promise<void>;
  reportError: (error: unknown) => void;
}

export interface RequestArchiveSubagentInput {
  serverId: string;
  subagentId: string;
}

export async function requestArchiveSubagent(
  input: RequestArchiveSubagentInput,
  deps: ArchiveSubagentDeps,
): Promise<void> {
  const subagent = deps.getSubagent(input.subagentId);
  const confirmed = await deps.confirm(
    resolveArchiveSubagentDialog({
      title: subagent?.title,
      status: subagent?.status,
      unfinished: subagent?.unfinished,
    }),
  );
  if (!confirmed) {
    return;
  }
  try {
    await deps.archiveAgent({ serverId: input.serverId, agentId: input.subagentId });
  } catch (error) {
    deps.reportError(error);
  }
}
