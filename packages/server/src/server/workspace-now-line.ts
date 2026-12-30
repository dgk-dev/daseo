import type pino from "pino";
import { getParentAgentIdFromLabels, SCHEDULE_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { lastAssistantRun } from "@getpaseo/protocol/wait-noted";

import type { AgentManager, AgentManagerEvent } from "./agent/agent-manager.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import {
  findPiBuiltinCommand,
  parseSlashCommandToken,
} from "./agent/providers/pi/builtin-commands.js";
import type { StructuredGenerationDaemonConfig } from "./agent/structured-generation-providers.js";
import {
  generateWorkspaceNowLine,
  keepNowLine,
  type GenerateWorkspaceNowLineOptions,
  type NowLineSource,
} from "./workspace-now-line-generator.js";
import type { WorkspaceRegistry } from "./workspace-registry.js";

const RECENT_PROMPTS = 4;
/** A generation that hangs counts as failed, so the next trigger is not held up. */
const GENERATION_TIMEOUT_MS = 60_000;
/** Prompts a machine wrote that carry no `origin: "system"`. */
const MACHINE_PROMPT =
  /^\s*(?:<paseo-system>|<task-notification>|<system-reminder>|wait_for: |\[Request interrupted)/;

interface WorkspaceNowLineOptions {
  agentManager: AgentManager;
  workspaceRegistry: Pick<WorkspaceRegistry, "get" | "update" | "subscribeToMutations">;
  providerSnapshotManager: ProviderSnapshotManager;
  readDaemonConfig: () => StructuredGenerationDaemonConfig;
  logger: pino.Logger;
  generateNowLine?: (options: GenerateWorkspaceNowLineOptions) => Promise<string | null>;
  generationTimeoutMs?: number;
}

/** Exists only while a workspace has a line being written. */
interface PendingNowLine {
  next: NowLineSource | null;
  dropped: boolean;
}

/**
 * Daseo delta 186: the main line of a sidebar row, which says where the session stands now, over its
 * name that never changes. Written when the owner sends a prompt and when a turn ends with a report,
 * for top-level agents only, and kept until a newer line replaces it.
 *
 * It listens to the agent stream instead of the senders, so a prompt counts the same whether it
 * came from the app, a schedule, or another agent. The registry announces the change to clients;
 * `updatedAt` stays, because a new line is not activity.
 */
export class WorkspaceNowLine {
  private readonly pending = new Map<string, PendingNowLine>();
  private readonly generateNowLine: NonNullable<WorkspaceNowLineOptions["generateNowLine"]>;

  constructor(private readonly options: WorkspaceNowLineOptions) {
    this.generateNowLine = options.generateNowLine ?? generateWorkspaceNowLine;
  }

  start(): () => void {
    const unsubscribeAgents = this.options.agentManager.subscribe(
      (event) => this.handleAgentEvent(event),
      { replayState: false },
    );
    const unsubscribeWorkspaces = this.options.workspaceRegistry.subscribeToMutations?.(
      (mutation) => {
        if (mutation.kind !== "upsert" || mutation.workspace?.archivedAt) {
          this.drop(mutation.workspaceId);
        }
      },
    );
    return () => {
      unsubscribeAgents();
      unsubscribeWorkspaces?.();
      for (const workspaceId of this.pending.keys()) this.drop(workspaceId);
    };
  }

  private drop(workspaceId: string): void {
    const pending = this.pending.get(workspaceId);
    if (!pending) return;
    pending.dropped = true;
    this.pending.delete(workspaceId);
  }

  private handleAgentEvent(event: AgentManagerEvent): void {
    if (event.type !== "agent_stream") return;
    const stage = triggeredStage(event.event);
    if (!stage) return;
    const agent = this.options.agentManager.getAgent(event.agentId);
    if (!agent?.workspaceId || agent.internal || getParentAgentIdFromLabels(agent.labels)) return;
    const source = readNowLineSource({
      stage,
      timeline: this.options.agentManager.getTimeline(agent.id),
      scheduled: Boolean(agent.labels[SCHEDULE_ID_LABEL]),
    });
    if (source) this.request(agent.workspaceId, source);
  }

  /** One generation at a time per workspace; the newest trigger replaces one that waits. */
  private request(workspaceId: string, source: NowLineSource): void {
    const running = this.pending.get(workspaceId);
    if (running) {
      running.next = source;
      return;
    }
    const pending: PendingNowLine = { next: source, dropped: false };
    this.pending.set(workspaceId, pending);
    void this.run(workspaceId, pending)
      .catch((error) => {
        this.options.logger.warn(
          { err: error, workspaceId },
          "Failed to update workspace now line",
        );
      })
      .finally(() => {
        if (this.pending.get(workspaceId) === pending) this.pending.delete(workspaceId);
      });
  }

  private async run(workspaceId: string, pending: PendingNowLine): Promise<void> {
    while (pending.next && !pending.dropped) {
      const source = pending.next;
      pending.next = null;
      const line = await this.resolveLine(workspaceId, source);
      const outdated = () => pending.next !== null || pending.dropped;
      if (outdated()) continue;
      const current = await this.options.workspaceRegistry.get(workspaceId);
      if (!current || current.nowLine === line) continue;
      await this.options.workspaceRegistry.update(workspaceId, (workspace) =>
        workspace.archivedAt || outdated() ? workspace : { ...workspace, nowLine: line },
      );
    }
  }

  private async resolveLine(workspaceId: string, source: NowLineSource): Promise<string | null> {
    const workspace = await this.options.workspaceRegistry.get(workspaceId);
    if (!workspace || workspace.archivedAt || workspace.title === null) return null;
    // The first prompt of a new workspace is what its name is made from; a line would repeat it.
    const isFirstPrompt =
      source.stage === "started" && source.recentPrompts.length === 1 && !source.lastReport;
    if (isFirstPrompt && workspace.nowLine === null) return null;
    const generated = await this.withTimeout(
      this.generateNowLine({
        agentManager: this.options.agentManager,
        cwd: workspace.cwd,
        providerSnapshotManager: this.options.providerSnapshotManager,
        daemonConfig: this.options.readDaemonConfig(),
        name: workspace.title,
        source,
        logger: this.options.logger,
      }),
      workspaceId,
    );
    // Nobody else writes the line, and this workspace has one generation at a time.
    return generated ?? keepNowLine(workspace.nowLine, source);
  }

  private async withTimeout(
    generation: Promise<string | null>,
    workspaceId: string,
  ): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        this.options.logger.warn({ workspaceId }, "Workspace now line generation timed out");
        resolve(null);
      }, this.options.generationTimeoutMs ?? GENERATION_TIMEOUT_MS);
    });
    const settled = generation.catch((error) => {
      this.options.logger.warn({ err: error, workspaceId }, "Workspace now line generation failed");
      return null;
    });
    try {
      return await Promise.race([settled, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function triggeredStage(
  event: Extract<AgentManagerEvent, { type: "agent_stream" }>["event"],
): NowLineSource["stage"] | null {
  if (event.type === "turn_completed") return "finished";
  return event.type === "timeline" && isOwnerPrompt(event.item) ? "started" : null;
}

/** A message that says something about the task: no wake or notice, no `/compact` or `/model`. */
function isOwnerPrompt(
  item: AgentTimelineItem,
): item is Extract<AgentTimelineItem, { type: "user_message" }> {
  if (item.type !== "user_message" || item.origin === "system") return false;
  if (!item.text.trim() || MACHINE_PROMPT.test(item.text)) return false;
  const command = parseSlashCommandToken(item.text)?.name.toLowerCase();
  if (!command) return true;
  return command !== "compact" && command !== "autocompact" && !findPiBuiltinCommand(command);
}

function assistantText(item: AgentTimelineItem): string | null {
  return item.type === "assistant_message" ? item.text : null;
}

function lastReportOf(timeline: readonly AgentTimelineItem[]): string | null {
  const text = lastAssistantRun(timeline.length, (index) => timeline[index], assistantText)?.text;
  return text?.trim() ? text : null;
}

/** Null when the turn said nothing visible: no text, or only the reply to a background wake. */
function readNowLineSource(input: {
  stage: NowLineSource["stage"];
  timeline: readonly AgentTimelineItem[];
  scheduled: boolean;
}): NowLineSource | null {
  const { stage, timeline, scheduled } = input;
  const lastMessage = timeline.findLastIndex((item) => item.type === "user_message");
  const lastReport = lastReportOf(
    stage === "finished" ? timeline.slice(lastMessage + 1) : timeline,
  );
  if (stage === "finished" && !lastReport) return null;
  const recentPrompts = timeline
    .filter(isOwnerPrompt)
    .slice(-RECENT_PROMPTS)
    .map((item) => item.text);
  return { stage, recentPrompts, lastReport, scheduled };
}
