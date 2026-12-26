import { Buffer } from "buffer";
import { z } from "zod";
import {
  AgentAttachmentSchema,
  AgentStatusSchema,
  AgentTimelineItemPayloadSchema,
} from "@getpaseo/protocol/messages";
import { AgentProviderSchema } from "@getpaseo/protocol/provider-manifest";
import {
  normalizeProjectDescriptor,
  normalizeWorkspaceDescriptor,
  selectAgentTimelineState,
  useSessionStore,
  type Agent,
  type SessionReplica,
  type SessionReplicaTimeline,
  type SessionState,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import { isUnreconciledLocalUserMessage, type StreamItem } from "@/types/stream";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";

const STORAGE_KEY = "@paseo:replica-cache";
const CACHE_VERSION = 9;
const TIMELINE_KEY_PREFIX = `${STORAGE_KEY}:timeline:`;
const PERSIST_DELAY_MS = 750;
const MAX_TIMELINE_ITEMS = 50;
const MAX_CACHED_TIMELINES_PER_HOST = 20;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const IsoDateSchema = z.iso.datetime();
const TimelinePositionSchema = z.strictObject({
  epoch: z.string(),
  seq: z.number().int().nonnegative(),
});

const TimelineItemBaseShape = {
  id: z.string(),
  timelineCursor: TimelinePositionSchema.optional(),
  /** Where a row began that was updated later; without it a restored row sorts by its last update. */
  firstSeq: z.number().int().nonnegative().optional(),
  timestamp: IsoDateSchema,
};

const TodoEntrySchema = z.strictObject({
  text: z.string(),
  completed: z.boolean(),
  id: z.string().optional(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  activeForm: z.string().optional(),
  state: z.enum(["hold", "decision", "deleted"]).optional(),
  note: z.string().optional(),
});

const TaskActivitySchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("created"), count: z.number().int().nonnegative() }),
  z.strictObject({
    type: z.enum(["added", "started", "completed"]),
    task: z.string(),
  }),
]);

const StoredTimelineItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("user_message"),
    clientMessageId: z.string().optional(),
    messageId: z.string().optional(),
    steering: z.boolean().optional(),
    origin: z.literal("system").optional(),
    imageCount: z.number().int().nonnegative().optional(),
    text: z.string(),
    attachments: z.array(AgentAttachmentSchema).optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("assistant_message"),
    messageId: z.string().optional(),
    text: z.string(),
    blockGroupId: z.string().optional(),
    blockIndex: z.number().int().nonnegative().optional(),
    phase: z.enum(["commentary", "final_answer"]).optional(),
    turnOutcome: z.enum(["completed", "failed", "canceled"]).optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("thought"),
    text: z.string(),
    status: z.enum(["loading", "ready"]),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("todo_list"),
    provider: AgentProviderSchema,
    items: z.array(TodoEntrySchema),
    activity: TaskActivitySchema,
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("activity_log"),
    activityType: z.enum(["system", "info", "success", "error"]),
    message: z.string(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("compaction"),
    status: z.enum(["loading", "completed"]),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().nonnegative().optional(),
    turnId: z.string().optional(),
    startedAt: IsoDateSchema.optional(),
    outcome: z.enum(["failed", "canceled"]).optional(),
    error: z.string().optional(),
  }),
  z.strictObject({
    ...TimelineItemBaseShape,
    kind: z.literal("tool_call"),
    provider: AgentProviderSchema,
    item: AgentTimelineItemPayloadSchema.refine((item) => item.type === "tool_call"),
  }),
]);

const AgentCapabilitiesSchema = z.strictObject({
  supportsStreaming: z.boolean(),
  supportsSessionPersistence: z.boolean(),
  supportsSessionListing: z.boolean().optional(),
  supportsDynamicModes: z.boolean(),
  supportsMcpServers: z.boolean(),
  supportsReasoningStream: z.boolean(),
  supportsToolInvocations: z.boolean(),
  supportsRewindConversation: z.boolean().optional(),
  supportsRewindFiles: z.boolean().optional(),
  supportsRewindBoth: z.boolean().optional(),
});

const StoredProjectCheckoutSchema = z.union([
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(false),
    currentBranch: z.null(),
    remoteUrl: z.null(),
    worktreeRoot: z.null(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.null(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(false),
    mainRepoRoot: z.string().nullable(),
  }),
  z.strictObject({
    cwd: z.string(),
    isGit: z.literal(true),
    currentBranch: z.string().nullable(),
    remoteUrl: z.string().nullable(),
    worktreeRoot: z.string(),
    isPaseoOwnedWorktree: z.literal(true),
    mainRepoRoot: z.string(),
  }),
]);

const StoredProjectPlacementSchema = z.strictObject({
  projectKey: z.string(),
  projectName: z.string(),
  workspaceName: z.string().nullable().optional(),
  checkout: StoredProjectCheckoutSchema,
});

const StoredAgentSnapshotSchema = z.strictObject({
  id: z.string(),
  provider: AgentProviderSchema,
  cwd: z.string(),
  workspaceId: z.string().optional(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable().optional(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  lastUserMessageAt: IsoDateSchema.nullable(),
  status: AgentStatusSchema,
  activeTurn: z
    .strictObject({
      turnId: z.string(),
      startedAt: IsoDateSchema.nullable(),
    })
    .nullable()
    .optional(),
  capabilities: AgentCapabilitiesSchema,
  currentModeId: z.string().nullable(),
  availableModes: z.array(z.never()).max(0),
  pendingPermissions: z.array(z.never()).max(0),
  persistence: z.null(),
  lastError: z.string().optional(),
  title: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  requiresAttention: z.boolean().optional(),
  attentionReason: z.enum(["finished", "error", "permission"]).nullable().optional(),
  attentionTimestamp: IsoDateSchema.nullable().optional(),
  archivedAt: IsoDateSchema.nullable().optional(),
});

const StoredAgentSchema = z.strictObject({
  snapshot: StoredAgentSnapshotSchema,
  projectPlacement: StoredProjectPlacementSchema.nullable(),
  lastActivityAt: IsoDateSchema,
});

const WorkspaceScriptSchema = z.strictObject({
  scriptName: z.string(),
  type: z.enum(["script", "service"]),
  hostname: z.string(),
  port: z.number().int().positive().nullable(),
  localProxyUrl: z.string().nullable().optional(),
  publicProxyUrl: z.string().nullable().optional(),
  proxyUrl: z.string().nullable(),
  lifecycle: z.enum(["running", "stopped"]),
  health: z.enum(["healthy", "unhealthy"]).nullable(),
  exitCode: z.number().nullable(),
  terminalId: z.string().nullable(),
});

const WorkspaceGitRuntimeSchema = z
  .strictObject({
    currentBranch: z.string().nullable().optional(),
    remoteUrl: z.string().nullable().optional(),
    isPaseoOwnedWorktree: z.boolean().optional(),
    isDirty: z.boolean().nullable().optional(),
    aheadBehind: z.strictObject({ ahead: z.number(), behind: z.number() }).nullable().optional(),
    aheadOfOrigin: z.number().nullable().optional(),
    behindOfOrigin: z.number().nullable().optional(),
  })
  .nullable()
  .optional();

const StoredWorkspaceSchema = z.strictObject({
  id: z.string(),
  projectId: z.string(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectRootPath: z.string(),
  workspaceDirectory: z.string(),
  worktreeSlug: z.string().optional(),
  projectKind: z.enum(["git", "non_git", "directory"]),
  workspaceKind: z.enum(["directory", "local_checkout", "checkout", "worktree"]),
  name: z.string(),
  title: z.string().nullable(),
  pinnedAt: z.string().nullable(),
  // Optional: caches written before 0.5.203 have no line.
  nowLine: z.string().nullable().optional(),
  status: z.enum(["needs_input", "failed", "running", "attention", "done"]),
  statusEnteredAt: IsoDateSchema.nullable(),
  activityAt: z.null(),
  archivingAt: z.string().nullable(),
  diffStat: z.strictObject({ additions: z.number(), deletions: z.number() }).nullable(),
  scripts: z.array(WorkspaceScriptSchema),
  gitRuntime: WorkspaceGitRuntimeSchema,
  forge: z.string().optional(),
});

const StoredProjectSchema = z.strictObject({
  projectId: z.string(),
  projectKey: z.string().optional(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable(),
  projectCustomIconRevision: z.string().nullable(),
  projectIconRevision: z.string().optional(),
  projectRootPath: z.string(),
  projectKind: z.enum(["git", "non_git", "directory"]),
});

const StoredTimelineSchema = z.strictObject({
  agentId: z.string(),
  items: z.array(StoredTimelineItemSchema),
  range: z
    .strictObject({
      epoch: z.string(),
      startSeq: z.number().int().nonnegative(),
      endSeq: z.number().int().nonnegative(),
    })
    .nullable(),
  hasOlder: z.boolean(),
});

const StoredHostSchema = z.strictObject({
  serverId: z.string(),
  agents: z.array(StoredAgentSchema),
  workspaces: z.array(StoredWorkspaceSchema),
  projects: z.array(StoredProjectSchema),
  emptyProjects: z.array(StoredProjectSchema),
  timeline: StoredTimelineSchema.nullable(),
  timelines: z.array(StoredTimelineSchema).optional(),
  directorySync: z.unknown().optional(),
});

const TimelineKeySchema = z.strictObject({
  agentId: z.string(),
  key: z.string().startsWith(TIMELINE_KEY_PREFIX),
});
const StoredIndexHostSchema = StoredHostSchema.omit({ timeline: true, timelines: true }).extend({
  timelineKeys: z.array(TimelineKeySchema).max(MAX_CACHED_TIMELINES_PER_HOST),
});
const StoredCacheSchema = z.strictObject({
  version: z.literal(CACHE_VERSION),
  hosts: z.array(StoredIndexHostSchema),
});
// COMPAT(replica-cache-v8): added 2026-11-15, remove after 2027-02-15.
const LegacyCacheSchema = z.strictObject({
  version: z.literal(8),
  hosts: z.array(StoredHostSchema),
});

interface CachedTimeline extends z.infer<typeof TimelineKeySchema> {
  bytes: number;
  value?: StoredTimeline;
  payload?: string;
  dirty: boolean;
}
interface CachedHost {
  directory: Omit<StoredHost, "timeline" | "timelines">;
  timelines: CachedTimeline[];
  /** The last capture failed, so what is here is older than `capturedInputs`. */
  isBehind?: boolean;
}

type StoredAgent = z.infer<typeof StoredAgentSchema>;
type StoredHost = z.infer<typeof StoredHostSchema>;
type StoredTimelineItem = z.infer<typeof StoredTimelineItemSchema>;
type StoredTimeline = z.infer<typeof StoredTimelineSchema>;
type StoredWorkspace = z.infer<typeof StoredWorkspaceSchema>;
type StoredProject = z.infer<typeof StoredProjectSchema>;

interface ReplicaInput {
  agents: ReadonlyMap<string, Agent>;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor>;
  projects: ReadonlyMap<string, ProjectDescriptor>;
  focusedAgent: Agent | undefined;
  timelineItems: StreamItem[] | undefined;
  timelineRange: SessionReplicaTimeline["range"];
  timelineHasOlder: boolean;
}

export interface ReplicaCacheStorage {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
  getAllKeys?: () => Promise<readonly string[]>;
}

interface ReplicaCacheOptions {
  maxBytes?: number;
}

function previousStoredTimelines(stored: StoredHost | undefined): StoredTimeline[] {
  return [
    ...(stored?.timeline ? [stored.timeline] : []),
    ...(stored?.timelines ?? []).filter(
      (timeline) => timeline.agentId !== stored?.timeline?.agentId,
    ),
  ];
}

function deserializeTimeline(stored: StoredHost["timeline"]): SessionReplica["timeline"] {
  if (!stored) {
    return null;
  }
  return {
    agentId: stored.agentId,
    items: stored.items.map(deserializeTimelineItem),
    range: stored.range,
    hasOlder: stored.hasOlder,
  };
}

function timelineBase(item: StreamItem) {
  return {
    id: item.id,
    ...(item.timelineCursor
      ? { timelineCursor: { epoch: item.timelineCursor.epoch, seq: item.timelineCursor.seq } }
      : {}),
    ...("firstSeq" in item && item.firstSeq !== undefined ? { firstSeq: item.firstSeq } : {}),
    timestamp: item.timestamp.toISOString(),
  };
}

function serializeUserMessage(
  item: Extract<StreamItem, { kind: "user_message" }>,
  base: ReturnType<typeof timelineBase>,
): Extract<StoredTimelineItem, { kind: "user_message" }> {
  return {
    ...base,
    kind: item.kind,
    ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
    ...(item.messageId ? { messageId: item.messageId } : {}),
    ...(item.steering ? { steering: true } : {}),
    ...(item.origin === "system" ? { origin: "system" as const } : {}),
    ...(item.imageCount !== undefined ? { imageCount: item.imageCount } : {}),
    text: item.text,
    ...(item.attachments ? { attachments: item.attachments } : {}),
  };
}

function serializeAssistantMessage(
  item: Extract<StreamItem, { kind: "assistant_message" }>,
  base: ReturnType<typeof timelineBase>,
): Extract<StoredTimelineItem, { kind: "assistant_message" }> {
  return {
    ...base,
    kind: item.kind,
    ...(item.messageId ? { messageId: item.messageId } : {}),
    text: item.text,
    ...(item.blockGroupId ? { blockGroupId: item.blockGroupId } : {}),
    ...(item.blockIndex !== undefined ? { blockIndex: item.blockIndex } : {}),
    ...(item.phase ? { phase: item.phase } : {}),
    ...(item.turnOutcome ? { turnOutcome: item.turnOutcome } : {}),
  };
}

function serializeTimelineItem(item: StreamItem): StoredTimelineItem | null {
  const base = timelineBase(item);
  switch (item.kind) {
    case "user_message":
      return serializeUserMessage(item, base);
    case "assistant_message":
      return serializeAssistantMessage(item, base);
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "activity_log":
      return {
        ...base,
        kind: item.kind,
        activityType: item.activityType,
        message: item.message,
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
        ...(item.turnId ? { turnId: item.turnId } : {}),
        ...(item.startedAt ? { startedAt: item.startedAt.toISOString() } : {}),
        ...(item.outcome ? { outcome: item.outcome } : {}),
        ...(item.error ? { error: item.error } : {}),
      };
    case "tool_call":
      if (item.payload.source !== "agent") return null;
      const storedTool = AgentTimelineItemPayloadSchema.safeParse({
        type: "tool_call",
        callId: item.payload.data.callId,
        name: item.payload.data.name,
        status: item.payload.data.status,
        error: item.payload.data.error,
        detail: item.payload.data.detail,
        ...(item.payload.data.metadata ? { metadata: item.payload.data.metadata } : {}),
      });
      if (!storedTool.success || storedTool.data.type !== "tool_call") return null;
      return {
        ...base,
        kind: item.kind,
        provider: item.payload.data.provider,
        item: storedTool.data,
      };
  }
}

function deserializeTimelineBase(item: StoredTimelineItem) {
  return {
    id: item.id,
    ...(item.timelineCursor ? { timelineCursor: item.timelineCursor } : {}),
    ...(item.firstSeq !== undefined ? { firstSeq: item.firstSeq } : {}),
    timestamp: new Date(item.timestamp),
  };
}

function deserializeUserMessage(
  item: Extract<StoredTimelineItem, { kind: "user_message" }>,
  base: ReturnType<typeof deserializeTimelineBase>,
): Extract<StreamItem, { kind: "user_message" }> {
  return {
    ...base,
    kind: item.kind,
    ...(item.clientMessageId ? { clientMessageId: item.clientMessageId } : {}),
    ...(item.messageId ? { messageId: item.messageId } : {}),
    ...(item.steering ? { steering: true } : {}),
    ...(item.origin === "system" ? { origin: "system" as const } : {}),
    ...(item.imageCount !== undefined ? { imageCount: item.imageCount } : {}),
    text: item.text,
    ...(item.attachments ? { attachments: item.attachments } : {}),
  };
}

function deserializeAssistantMessage(
  item: Extract<StoredTimelineItem, { kind: "assistant_message" }>,
  base: ReturnType<typeof deserializeTimelineBase>,
): Extract<StreamItem, { kind: "assistant_message" }> {
  return {
    ...base,
    kind: item.kind,
    ...(item.messageId ? { messageId: item.messageId } : {}),
    text: item.text,
    ...(item.blockGroupId ? { blockGroupId: item.blockGroupId } : {}),
    ...(item.blockIndex !== undefined ? { blockIndex: item.blockIndex } : {}),
    ...(item.phase ? { phase: item.phase } : {}),
    ...(item.turnOutcome ? { turnOutcome: item.turnOutcome } : {}),
  };
}

function deserializeTimelineItem(item: StoredTimelineItem): StreamItem {
  const base = deserializeTimelineBase(item);
  switch (item.kind) {
    case "user_message":
      return deserializeUserMessage(item, base);
    case "assistant_message":
      return deserializeAssistantMessage(item, base);
    case "thought":
      return { ...base, kind: item.kind, text: item.text, status: item.status };
    case "todo_list":
      return {
        ...base,
        kind: item.kind,
        provider: item.provider,
        items: item.items,
        activity: item.activity,
      };
    case "activity_log":
      return {
        ...base,
        kind: item.kind,
        activityType: item.activityType,
        message: item.message,
      };
    case "compaction":
      return {
        ...base,
        kind: item.kind,
        status: item.status,
        ...(item.trigger ? { trigger: item.trigger } : {}),
        ...(item.preTokens !== undefined ? { preTokens: item.preTokens } : {}),
        ...(item.turnId ? { turnId: item.turnId } : {}),
        ...(item.startedAt ? { startedAt: new Date(item.startedAt) } : {}),
        ...(item.outcome ? { outcome: item.outcome } : {}),
        ...(item.error ? { error: item.error } : {}),
      };
    case "tool_call": {
      const tool = item.item;
      if (tool.type !== "tool_call") {
        throw new Error("Stored tool call contains a non-tool timeline item");
      }
      return {
        ...base,
        kind: item.kind,
        payload: {
          source: "agent",
          data: {
            provider: item.provider,
            callId: tool.callId,
            name: tool.name,
            status: tool.status,
            error: tool.error,
            detail: tool.detail,
            ...(tool.metadata ? { metadata: tool.metadata } : {}),
          },
        },
      };
    }
  }
}

function serializeProjectPlacement(agent: Agent): StoredAgent["projectPlacement"] {
  return agent.projectPlacement ?? null;
}

function serializeAgent(agent: Agent): StoredAgent {
  const snapshot = {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    model: agent.model,
    thinkingOptionId: agent.thinkingOptionId ?? null,
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString(),
    lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
    status: agent.status,
    ...(agent.activeTurn?.turnId
      ? {
          activeTurn: {
            turnId: agent.activeTurn.turnId,
            startedAt: agent.activeTurn.startedAt?.toISOString() ?? null,
          },
        }
      : {}),
    capabilities: {
      supportsStreaming: agent.capabilities.supportsStreaming,
      supportsSessionPersistence: agent.capabilities.supportsSessionPersistence,
      ...(agent.capabilities.supportsSessionListing !== undefined
        ? { supportsSessionListing: agent.capabilities.supportsSessionListing }
        : {}),
      supportsDynamicModes: agent.capabilities.supportsDynamicModes,
      supportsMcpServers: agent.capabilities.supportsMcpServers,
      supportsReasoningStream: agent.capabilities.supportsReasoningStream,
      supportsToolInvocations: agent.capabilities.supportsToolInvocations,
      ...(agent.capabilities.supportsRewindConversation !== undefined
        ? { supportsRewindConversation: agent.capabilities.supportsRewindConversation }
        : {}),
      ...(agent.capabilities.supportsRewindFiles !== undefined
        ? { supportsRewindFiles: agent.capabilities.supportsRewindFiles }
        : {}),
      ...(agent.capabilities.supportsRewindBoth !== undefined
        ? { supportsRewindBoth: agent.capabilities.supportsRewindBoth }
        : {}),
    },
    currentModeId: agent.currentModeId,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    ...(agent.lastError ? { lastError: agent.lastError } : {}),
    title: agent.title,
    labels: agent.labels,
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    attentionTimestamp: agent.attentionTimestamp?.toISOString() ?? null,
    archivedAt: agent.archivedAt?.toISOString() ?? null,
  };
  return {
    snapshot,
    projectPlacement: serializeProjectPlacement(agent),
    lastActivityAt: agent.lastActivityAt.toISOString(),
  };
}

function deserializeAgent(serverId: string, stored: StoredAgent): Agent {
  return {
    ...normalizeAgentSnapshot(stored.snapshot, serverId),
    lastActivityAt: new Date(stored.lastActivityAt),
    projectPlacement: stored.projectPlacement,
  };
}

function serializeWorkspace(workspace: WorkspaceDescriptor): StoredWorkspace {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: workspace.projectCustomName ?? null,
    projectCustomIconRevision: workspace.projectCustomIconRevision ?? null,
    projectRootPath: workspace.projectRootPath,
    workspaceDirectory: workspace.workspaceDirectory,
    worktreeSlug: workspace.worktreeSlug,
    projectKind: workspace.projectKind,
    workspaceKind: workspace.workspaceKind,
    name: workspace.name,
    title: workspace.title ?? null,
    pinnedAt: workspace.pinnedAt ?? null,
    nowLine: workspace.nowLine ?? null,
    status: workspace.status,
    statusEnteredAt: workspace.statusEnteredAt?.toISOString() ?? null,
    activityAt: null,
    archivingAt: workspace.archivingAt,
    diffStat: workspace.diffStat,
    scripts: workspace.scripts.map((script) => ({
      scriptName: script.scriptName,
      type: script.type,
      hostname: script.hostname,
      port: script.port,
      ...(script.localProxyUrl !== undefined ? { localProxyUrl: script.localProxyUrl } : {}),
      ...(script.publicProxyUrl !== undefined ? { publicProxyUrl: script.publicProxyUrl } : {}),
      proxyUrl: script.proxyUrl,
      lifecycle: script.lifecycle,
      health: script.health,
      exitCode: script.exitCode,
      terminalId: script.terminalId,
    })),
    gitRuntime: workspace.gitRuntime,
    forge: workspace.forge,
  };
}

function serializeProject(project: ProjectDescriptor): StoredProject {
  return {
    projectId: project.projectId,
    ...(project.projectKey ? { projectKey: project.projectKey } : {}),
    projectDisplayName: project.projectDisplayName,
    projectCustomName: project.projectCustomName,
    projectCustomIconRevision: project.projectCustomIconRevision ?? null,
    projectIconRevision: project.projectIconRevision,
    projectRootPath: project.projectRootPath,
    projectKind: project.projectKind,
  };
}

function isTimelineItemStoredLosslessly(item: StreamItem): boolean {
  switch (item.kind) {
    case "user_message":
      return (item.images?.length ?? 0) === 0;
    case "activity_log":
      return item.metadata === undefined;
    case "tool_call":
      return item.payload.source === "agent";
    default:
      return true;
  }
}

function timelineInputsEqual(left: ReplicaInput | undefined, right: ReplicaInput): boolean {
  return (
    left !== undefined &&
    left.focusedAgent?.id === right.focusedAgent?.id &&
    left.timelineItems === right.timelineItems &&
    left.timelineRange === right.timelineRange &&
    left.timelineHasOlder === right.timelineHasOlder
  );
}

function replicaInputsEqual(left: ReplicaInput, right: ReplicaInput): boolean {
  return (
    left.agents === right.agents &&
    left.workspaces === right.workspaces &&
    left.projects === right.projects &&
    left.focusedAgent === right.focusedAgent &&
    left.timelineItems === right.timelineItems &&
    left.timelineRange === right.timelineRange &&
    left.timelineHasOlder === right.timelineHasOlder
  );
}

function selectReplicaInput(session: SessionState, agentId: string | null): ReplicaInput {
  const agent = agentId ? session.agents.get(agentId) : undefined;
  const timeline = agentId
    ? selectAgentTimelineState(session, agentId)
    : { status: "cold" as const };
  return {
    agents: session.agents,
    workspaces: session.workspaces,
    projects: session.projects,
    focusedAgent: agent,
    timelineItems: timeline.status === "cold" ? undefined : timeline.items,
    timelineRange: timeline.status === "synced" ? timeline.range : null,
    timelineHasOlder: timeline.status === "synced" && timeline.older === "available",
  };
}

function serializeHost(serverId: string, input: ReplicaInput, directorySync?: unknown): StoredHost {
  const canonicalItems = input.timelineItems?.filter(
    (item) => item.kind !== "user_message" || !isUnreconciledLocalUserMessage(item),
  );
  const items = canonicalItems
    ? canonicalItems.map(serializeTimelineItem).filter((item) => item !== null)
    : undefined;
  const range = input.timelineRange;
  const canPersistCoverage =
    range !== null &&
    range.retainedRanges === undefined &&
    canonicalItems !== undefined &&
    canonicalItems.length <= MAX_TIMELINE_ITEMS &&
    items?.length === canonicalItems.length &&
    canonicalItems.every(
      (item) =>
        isTimelineItemStoredLosslessly(item) &&
        item.timelineCursor?.epoch === range.epoch &&
        item.timelineCursor.seq >= range.startSeq &&
        item.timelineCursor.seq <= range.endSeq,
    ) &&
    canonicalItems.some((item) => item.timelineCursor?.seq === range.endSeq);
  return {
    serverId,
    agents: Array.from(input.agents.values(), serializeAgent),
    workspaces: Array.from(input.workspaces.values(), serializeWorkspace),
    projects: Array.from(input.projects.values(), serializeProject),
    emptyProjects: [],
    timeline:
      input.focusedAgent && items
        ? {
            agentId: input.focusedAgent.id,
            items: items.slice(-MAX_TIMELINE_ITEMS),
            range: canPersistCoverage
              ? { epoch: range.epoch, startSeq: range.startSeq, endSeq: range.endSeq }
              : null,
            hasOlder: canPersistCoverage ? input.timelineHasOlder : false,
          }
        : null,
    ...(directorySync ? { directorySync } : {}),
  };
}

function deserializeHost(stored: StoredHost): SessionReplica {
  const agents = stored.agents.map((entry) => deserializeAgent(stored.serverId, entry));
  const workspaces = stored.workspaces.map(normalizeWorkspaceDescriptor);
  const listedProjects = stored.projects.map(normalizeProjectDescriptor);
  const legacyProjects = [
    ...stored.emptyProjects.map(normalizeProjectDescriptor),
    ...workspaces.map(legacyProjectDescriptorFromWorkspace),
  ];
  const projects = new Map(
    [...legacyProjects, ...listedProjects].map((project) => [project.projectId, project]),
  );
  const storedTimelines = [
    ...(stored.timeline ? [stored.timeline] : []),
    ...(stored.timelines ?? []).filter((timeline) => timeline.agentId !== stored.timeline?.agentId),
  ].slice(0, MAX_CACHED_TIMELINES_PER_HOST);
  const timelines = storedTimelines.map((timeline) => deserializeTimeline(timeline));
  return {
    agents: new Map(agents.map((agent) => [agent.id, agent])),
    workspaces: new Map(workspaces.map((workspace) => [workspace.id, workspace])),
    projects,
    timeline: timelines[0] ?? null,
    timelines: timelines.filter(
      (timeline): timeline is SessionReplicaTimeline => timeline !== null,
    ),
  };
}

function legacyProjectDescriptorFromWorkspace(workspace: WorkspaceDescriptor): ProjectDescriptor {
  return {
    projectId: workspace.projectId,
    projectKey: null,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: workspace.projectCustomName ?? null,
    projectRootPath: workspace.projectRootPath,
    projectKind: workspace.projectKind,
  };
}

export class ReplicaCache {
  private readonly activeServerIds = new Set<string>();
  private readonly storedHosts = new Map<string, CachedHost>();
  private readonly persistedTimelineKeys = new Set<string>();
  private discoveredTimelineKeys = false;
  private lastIndexPayload: string | null = null;
  private backgroundRestore: Promise<void> = Promise.resolve();
  private readonly lastFocusedAgentIds = new Map<string, string>();
  private readonly capturedInputs = new Map<string, ReplicaInput>();
  private readonly maxBytes: number;
  private needsPersist = false;
  private unsubscribe: (() => void) | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: ReplicaCacheStorage,
    options: ReplicaCacheOptions = {},
  ) {
    const emptyPayloadBytes = Buffer.byteLength(
      JSON.stringify({ version: CACHE_VERSION, hosts: [] }),
      "utf8",
    );
    this.maxBytes = Math.max(options.maxBytes ?? MAX_CACHE_BYTES, emptyPayloadBytes);
  }

  setHosts(serverIds: Iterable<string>): void {
    const next = new Set(serverIds);
    this.activeServerIds.clear();
    for (const serverId of next) this.activeServerIds.add(serverId);
    let removedStoredHost = false;
    for (const serverId of this.storedHosts.keys()) {
      if (!next.has(serverId)) {
        this.storedHosts.delete(serverId);
        removedStoredHost = true;
      }
    }
    for (const serverId of this.lastFocusedAgentIds.keys()) {
      if (!next.has(serverId)) this.lastFocusedAgentIds.delete(serverId);
    }
    for (const serverId of this.capturedInputs.keys()) {
      if (!next.has(serverId)) this.capturedInputs.delete(serverId);
    }
    if (removedStoredHost) this.needsPersist = true;
    if (this.unsubscribe && this.needsPersist) this.schedulePersist();
  }

  async restore(): Promise<void> {
    let raw: string | null;
    try {
      raw = await this.storage.getItem(STORAGE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.clearInvalidCache();
      return;
    }
    const cache = StoredCacheSchema.safeParse(parsed);
    if (cache.success) {
      this.lastIndexPayload = raw;
      for (const host of cache.data.hosts) {
        for (const entry of host.timelineKeys) this.persistedTimelineKeys.add(entry.key);
        if (!this.activeServerIds.has(host.serverId)) {
          this.needsPersist = true;
          continue;
        }
        const { timelineKeys, ...directory } = host;
        this.storedHosts.set(host.serverId, {
          directory,
          timelines: timelineKeys.map(({ agentId, key }) => ({
            agentId,
            key,
            bytes: 0,
            dirty: false,
          })),
        });
      }
    } else {
      const legacy = LegacyCacheSchema.safeParse(parsed);
      if (!legacy.success) {
        await this.clearInvalidCache();
        return;
      }
      for (const host of legacy.data.hosts) {
        if (!this.activeServerIds.has(host.serverId)) continue;
        const { timeline: _timeline, timelines: _timelines, ...directory } = host;
        this.storedHosts.set(host.serverId, {
          directory,
          timelines: previousStoredTimelines(host)
            .slice(0, MAX_CACHED_TIMELINES_PER_HOST)
            .flatMap((timeline) => this.cacheTimeline(host.serverId, timeline) ?? []),
        });
      }
      this.needsPersist = true;
    }
    const bounded = this.buildBoundedPayload();
    if (!bounded) {
      await this.clearInvalidCache();
      this.storedHosts.clear();
      return;
    }
    if (bounded.evicted) this.needsPersist = true;
    for (const [serverId, host] of this.storedHosts) {
      const focused = host.timelines[0];
      if (focused) {
        this.lastFocusedAgentIds.set(serverId, focused.agentId);
        await this.loadTimeline(focused);
      }
      if (!this.activeServerIds.has(serverId)) continue;
      const loaded = host.timelines.flatMap((entry) => (entry.value ? [entry.value] : []));
      useSessionStore.getState().restoreSessionReplica(
        serverId,
        deserializeHost({
          ...host.directory,
          timeline: loaded[0] ?? null,
          timelines: loaded.slice(1),
        }),
      );
      const session = useSessionStore.getState().sessions[serverId];
      if (session) {
        this.capturedInputs.set(serverId, selectReplicaInput(session, focused?.agentId ?? null));
      }
    }
    // The registry may paint as soon as restore resolves. Do not put the other 19 reads
    // or their validation/deserialization on that critical path.
    this.backgroundRestore = this.restoreBackgroundTimelines();
  }

  start(): void {
    if (this.unsubscribe) return;
    const changedBeforeSubscription = this.captureSessions();
    this.unsubscribe = useSessionStore.subscribe((state) => {
      if (this.activeServerIds.size === 0) return;
      let changed = false;
      for (const serverId of this.activeServerIds) {
        const session = state.sessions[serverId];
        if (session && this.captureHost(serverId, session)) changed = true;
      }
      if (changed) this.schedulePersist();
    });
    if (changedBeforeSubscription || this.needsPersist) this.schedulePersist();
  }

  reconcileServerId(oldServerId: string, newServerId: string): void {
    const stored = this.storedHosts.get(oldServerId);
    if (stored) {
      this.storedHosts.delete(oldServerId);
      stored.directory = { ...stored.directory, serverId: newServerId };
      this.storedHosts.set(newServerId, stored);
    }
    const focusedAgentId = this.lastFocusedAgentIds.get(oldServerId);
    if (focusedAgentId) {
      this.lastFocusedAgentIds.delete(oldServerId);
      this.lastFocusedAgentIds.set(newServerId, focusedAgentId);
    }
    const capturedInput = this.capturedInputs.get(oldServerId);
    if (capturedInput) {
      this.capturedInputs.delete(oldServerId);
      this.capturedInputs.set(newServerId, capturedInput);
    }
    if (this.activeServerIds.delete(oldServerId)) this.activeServerIds.add(newServerId);
    this.needsPersist = true;
    this.schedulePersist();
  }

  readDirectoryCheckpoint(serverId: string): unknown {
    return this.storedHosts.get(serverId)?.directory.directorySync;
  }

  writeDirectoryCheckpoint(serverId: string, checkpoint: unknown): void {
    let stored = this.storedHosts.get(serverId);
    if (!stored) {
      const session = useSessionStore.getState().sessions[serverId];
      if (!session) return;
      this.captureHost(serverId, session);
      stored = this.storedHosts.get(serverId);
    }
    if (!stored) return;
    this.storedHosts.delete(serverId);
    this.storedHosts.set(serverId, {
      ...stored,
      directory: { ...stored.directory, directorySync: checkpoint },
    });
    this.schedulePersist();
  }

  async flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    await this.backgroundRestore;
    this.captureSessions();
    const bounded = this.buildBoundedPayload();
    this.needsPersist = false;
    if (!bounded) {
      await this.clearInvalidCache();
      return;
    }
    const entries = Array.from(this.storedHosts.values()).flatMap((host) => host.timelines);
    const write = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        if (!this.discoveredTimelineKeys && this.storage.getAllKeys) {
          const keys = await this.storage.getAllKeys();
          for (const key of keys) {
            if (key.startsWith(TIMELINE_KEY_PREFIX)) this.persistedTimelineKeys.add(key);
          }
          this.discoveredTimelineKeys = true;
        }
        for (const entry of entries) {
          if (!entry.dirty || entry.payload === undefined) continue;
          // Write rows before publishing their references. A failed v8 migration leaves
          // the old single-value cache intact and can be retried on the next launch.
          await this.storage.setItem(entry.key, entry.payload);
          this.persistedTimelineKeys.add(entry.key);
          entry.dirty = false;
        }
        if (bounded.payload !== this.lastIndexPayload) {
          await this.storage.setItem(STORAGE_KEY, bounded.payload);
          this.lastIndexPayload = bounded.payload;
        }
        const retained = new Set(entries.map((entry) => entry.key));
        for (const key of this.persistedTimelineKeys) {
          if (retained.has(key)) continue;
          await this.storage.removeItem(key);
          this.persistedTimelineKeys.delete(key);
        }
        return undefined;
      });
    this.writeQueue = write;
    await write.catch(() => {
      this.needsPersist = true;
      if (this.unsubscribe) this.schedulePersist();
    });
  }

  private captureSessions(): boolean {
    const sessions = useSessionStore.getState().sessions;
    let changed = false;
    for (const serverId of this.activeServerIds) {
      const session = sessions[serverId];
      if (!session) continue;
      if (this.captureHost(serverId, session)) changed = true;
    }
    return changed;
  }

  private captureHost(serverId: string, session: SessionState): boolean {
    if (session.focusedAgentId) {
      this.lastFocusedAgentIds.set(serverId, session.focusedAgentId);
    }
    const focusedAgentId = this.lastFocusedAgentIds.get(serverId) ?? null;
    const previous = this.capturedInputs.get(serverId);
    const selected = selectReplicaInput(session, focusedAgentId);
    const hasTimelineHead =
      focusedAgentId !== null && (session.agentStreamHead.get(focusedAgentId)?.length ?? 0) > 0;
    let input = selected;
    if (hasTimelineHead && previous && selected.timelineItems === previous.timelineItems) {
      input = {
        ...selected,
        timelineRange: previous.timelineRange,
        timelineHasOlder: previous.timelineHasOlder,
      };
    } else if (hasTimelineHead) {
      input = { ...selected, timelineRange: null, timelineHasOlder: false };
    }
    if (previous && replicaInputsEqual(previous, input)) return false;

    this.capturedInputs.set(serverId, input);
    try {
      this.storeHost(serverId, input, previous);
      return true;
    } catch (error) {
      // This runs in a store subscription, like `cacheTimeline`. The input counts as captured, so
      // only a changed one is tried and logged again; the host keeps what was cached before.
      console.error("[ReplicaCache] host not cached", serverId, error);
      const stored = this.storedHosts.get(serverId);
      if (stored) stored.isBehind = true;
      return false;
    }
  }

  private storeHost(
    serverId: string,
    input: ReplicaInput,
    previous: ReplicaInput | undefined,
  ): void {
    const previousStored = this.storedHosts.get(serverId);
    const serialized = serializeHost(serverId, input, previousStored?.directory.directorySync);
    const { timeline, timelines: _timelines, ...directory } = serialized;
    let timelines = previousStored?.timelines ?? [];
    if (timeline) {
      const previousEntry = timelines.find((entry) => entry.agentId === timeline.agentId);
      const unchangedTimeline = !previousStored?.isBehind && timelineInputsEqual(previous, input);
      const entry =
        unchangedTimeline && previousEntry ? previousEntry : this.cacheTimeline(serverId, timeline);
      timelines = [
        ...(entry ? [entry] : []),
        ...timelines.filter((candidate) => candidate.agentId !== timeline.agentId),
      ];
    }
    timelines = timelines
      .filter((entry) => input.agents.has(entry.agentId))
      .slice(0, MAX_CACHED_TIMELINES_PER_HOST);
    this.storedHosts.delete(serverId);
    this.storedHosts.set(serverId, { directory, timelines });
  }

  private buildBoundedPayload(): { payload: string; evicted: boolean } | null {
    let evicted = false;
    let payload = this.serialize();
    if (payload === null) return null;
    while (this.payloadBytes(payload) > this.maxBytes && this.storedHosts.size > 0) {
      const oldestServerId = this.storedHosts.keys().next().value;
      if (oldestServerId === undefined) break;
      const oldest = this.storedHosts.get(oldestServerId)!;
      if (this.storedHosts.size === 1 && oldest.timelines.length > 0) {
        oldest.timelines = oldest.timelines.slice(0, -1);
      } else {
        this.storedHosts.delete(oldestServerId);
      }
      evicted = true;
      payload = this.serialize();
      if (payload === null) return null;
    }
    return { payload, evicted };
  }

  private serialize(): string | null {
    const cache = StoredCacheSchema.safeParse({
      version: CACHE_VERSION,
      hosts: Array.from(this.storedHosts.values(), (host) => ({
        ...host.directory,
        timelineKeys: host.timelines.map(({ agentId, key }) => ({ agentId, key })),
      })),
    });
    return cache.success ? JSON.stringify(cache.data) : null;
  }

  private cacheTimeline(serverId: string, value: StoredTimeline): CachedTimeline | null {
    const result = StoredTimelineSchema.safeParse(value);
    if (!result.success) {
      // This runs in a store subscription: throwing here takes the whole app down (0.5.200 did).
      // A chat that cannot be cached is a cache miss, and the daemon still has it.
      console.error("[ReplicaCache] chat not cached", value.agentId, result.error.issues[0]);
      return null;
    }
    const validated = result.data;
    const payload = JSON.stringify(validated);
    return {
      agentId: value.agentId,
      key: `${TIMELINE_KEY_PREFIX}${encodeURIComponent(serverId)}:${encodeURIComponent(value.agentId)}`,
      bytes: Buffer.byteLength(payload, "utf8"),
      value: validated,
      payload,
      dirty: true,
    };
  }

  private payloadBytes(payload: string): number {
    let bytes = Buffer.byteLength(payload, "utf8");
    for (const host of this.storedHosts.values()) {
      for (const timeline of host.timelines) bytes += timeline.bytes;
    }
    return bytes;
  }

  private async loadTimeline(entry: CachedTimeline): Promise<void> {
    if (entry.value) return;
    try {
      const raw = await this.storage.getItem(entry.key);
      if (raw === null || Buffer.byteLength(raw, "utf8") > this.maxBytes) {
        throw new Error("Missing or oversized cached timeline");
      }
      const value = StoredTimelineSchema.parse(JSON.parse(raw));
      if (value.agentId !== entry.agentId || value.items.length > MAX_TIMELINE_ITEMS) {
        throw new Error("Invalid cached timeline identity or size");
      }
      entry.value = value;
      entry.payload = raw;
      entry.bytes = Buffer.byteLength(raw, "utf8");
    } catch {
      // A corrupt chat is a cache miss, not a reason to discard the host directory.
      const owner = this.findTimelineHost(entry);
      if (owner) owner.timelines = owner.timelines.filter((candidate) => candidate !== entry);
      this.needsPersist = true;
      if (this.unsubscribe) this.schedulePersist();
    }
  }

  private async restoreBackgroundTimelines(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const pending = Array.from(this.storedHosts.values()).flatMap((host) =>
      host.timelines
        .filter((entry) => entry.value === undefined)
        .map(async (entry) => {
          await this.loadTimeline(entry);
          if (!entry.value) return;
          const owner = this.findTimelineHost(entry);
          if (!owner) return;
          const timeline = deserializeTimeline(entry.value);
          if (timeline)
            useSessionStore.getState().restoreCachedTimeline(owner.directory.serverId, timeline);
        }),
    );
    await Promise.all(pending);
    const bounded = this.buildBoundedPayload();
    if (bounded?.evicted) {
      this.needsPersist = true;
      if (this.unsubscribe) this.schedulePersist();
    }
  }

  private findTimelineHost(entry: CachedTimeline): CachedHost | undefined {
    return Array.from(this.storedHosts.values()).find((host) => host.timelines.includes(entry));
  }

  private async clearInvalidCache(): Promise<void> {
    try {
      await this.storage.removeItem(STORAGE_KEY);
      this.lastIndexPayload = null;
      const keys = this.storage.getAllKeys
        ? await this.storage.getAllKeys()
        : this.persistedTimelineKeys;
      for (const key of keys) {
        if (key.startsWith(TIMELINE_KEY_PREFIX)) await this.storage.removeItem(key);
      }
      this.persistedTimelineKeys.clear();
    } catch {
      // A storage failure must not turn invalid cached data into application state.
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flush();
    }, PERSIST_DELAY_MS);
  }
}
