import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import type { Logger } from "pino";
import type { AgentProviderSelectionPolicy } from "@getpaseo/protocol/agent-types";
import stripAnsi from "strip-ansi";
import { z } from "zod";

import {
  type AgentBackgroundWaitProgress,
  type AgentBackgroundWaits,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentFeature,
  type AgentLaunchContext,
  type AgentMetadata,
  type AgentMode,
  type AgentModelDefinition,
  type McpServerConfig,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentProviderNotice,
  type AgentPersistenceHandle,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentRuntimeInfo,
  type AgentSession,
  type AgentSessionConfig,
  type AgentSideQuestionAnswer,
  type AgentOutOfBandContext,
  type AgentSlashCommand,
  type AgentSlashCommandKind,
  type AgentStreamEvent,
  type AgentUsage,
  type FetchCatalogOptions,
  type ImportableProviderSession,
  type ImportProviderSessionContext,
  type ImportProviderSessionInput,
  type ListImportableSessionsOptions,
  type LostBackgroundWaitsReport,
  type ProviderCatalog,
  type ProviderRefreshContext,
  type ToolCallDetail,
} from "../../agent-sdk-types.js";
import { importSessionFromPersistence } from "../../provider-session-import.js";
import { isWaitStatusRequest, parseWaitStatus } from "./wait-status.js";
import { runProviderRefreshActivity } from "../../provider-refresh-deadline.js";
import {
  resolveSelectionPolicyFeatureDefaults,
  resolveSelectionPolicyThinkingDefault,
} from "../../provider-selection-policy.js";
import { runProviderTurn } from "../provider-runner.js";
import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
  type ResolvedProviderLaunch,
} from "../../provider-launch-config.js";
import { renderPromptAttachmentAsText } from "../../prompt-attachments.js";
import { composeSystemPromptParts } from "../../system-prompt.js";
import { PASEO_MCP_SERVER_NAME } from "../../runtime-mcp-config.js";
import {
  buildBinaryDiagnosticRows,
  buildCommandResolutionDiagnosticRows,
  formatProviderDiagnostic,
  formatProviderDiagnosticError,
  toDiagnosticErrorMessage,
} from "../diagnostic-utils.js";
import {
  getPiAssistantMessageEndPhase,
  getPiAssistantMessagePhase,
  getUserMessageText,
  streamPiHistory,
  type PiCapturedUserMessageEntry,
} from "./history-mapper.js";
import { materializeProviderImage } from "../provider-image-output.js";
import { PiCliRuntime } from "./cli-runtime.js";
import { revertPiConversation } from "./rewind.js";
import { runPiBuiltinCommand } from "./builtin-command-runner.js";
import {
  PI_BUILTIN_COMMANDS,
  findPiBuiltinCommand,
  formatUnknownSlashCommand,
  parseSlashCommandToken,
  suggestTypoCommands,
} from "./builtin-commands.js";
import { listPiImportableSessions, readPiImportSessionConfig } from "./session-descriptor.js";
import type { PiRuntime, PiRuntimeSession, PiStartSessionInput } from "./runtime.js";
import type {
  PiAgentSessionEvent,
  PiAgentMessage,
  PiImageContent,
  PiModel,
  PiRpcSlashCommand,
  PiRuntimeEvent,
  PiSessionStats,
  PiSessionState,
  PiThinkingLevel,
} from "./rpc-types.js";
import {
  mapToolDetail,
  parseToolArgs,
  parseToolResult,
  resolveToolCallName,
  type PiToolResult,
  type PiTrackedToolCall,
} from "./tool-call-mapper.js";
import { mapPiTodoToolResult, PiTodoSnapshotTracker, readPiResultDetails } from "./todo-mapper.js";

const PI_PROVIDER = "pi";
const DEFAULT_PI_THINKING_LEVEL: PiThinkingLevel = "medium";
const PI_BINARY_COMMAND = process.env.PI_COMMAND ?? process.env.PI_ACP_PI_COMMAND ?? "pi";
const PASEO_PI_TREE_EXTENSION_COMMAND = "paseo_tree";
const PASEO_PI_CAPTURE_EXTENSION_COMMAND = "paseo_capture_entries";
const PASEO_PI_FEATURE_EXTENSION_COMMAND = "paseo_features";
const PASEO_PI_SIDE_QUESTION_EXTENSION_COMMAND = "paseo_side_question";
// Registered by pi-local's side-question extension, which owns the `/btw` model call.
const PI_SIDE_QUESTION_HOST_SYMBOL_KEY = "ddgk.pi.side-question-host.v1";
// A side question on a large conversation with a high-effort model can take minutes.
const PI_SIDE_QUESTION_TIMEOUT_MS = 5 * 60_000;
const PI_AGENT_FEATURE_HOST_SYMBOL_KEY = "paseo.pi.agent-feature-host.v1";
const PASEO_PI_ENTRY_CAPTURE_MARKER = "PASEO_ENTRY_CAPTURE";
const PASEO_PI_SUBMITTED_USER_ENTRY_MARKER = "PASEO_SUBMITTED_USER_ENTRY";
const PASEO_PI_COMMAND_RESULT_MARKER = "PASEO_COMMAND_RESULT";
const DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS = 30_000;
// Extension and MCP initialization can keep control-plane RPCs such as
// get_state pending beyond 30 seconds even though the answer still arrives.
const DEFAULT_PI_RPC_TIMEOUT_MS = 60_000;
// Checking availability runs `pi --version`, a full Pi start, before every create and resume.
const PI_AVAILABILITY_MEMORY_MS = 60_000;
const QUESTION_RESPONSE_HEADER = "Response";
const QUESTION_COMMENT_HEADER = "Comment";
const PI_ASK_USER_FREEFORM_SENTINEL = "✏️ Type custom response...";
const COMBINED_ASK_USER_METADATA = "ask_user_select_optional_comment";

export const PiProviderParamsSchema = z
  .object({
    sessionDir: z.string().min(1).optional(),
    rpcTimeoutMs: z.number().int().positive().default(DEFAULT_PI_RPC_TIMEOUT_MS),
    extensionTimeoutMs: z.number().int().positive().default(DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS),
  })
  .strict();

type PiProviderParams = z.infer<typeof PiProviderParamsSchema>;

const PiAgentFeatureSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("toggle"),
      id: z.string().min(1),
      label: z.string().min(1),
      description: z.string().optional(),
      tooltip: z.string().optional(),
      icon: z.string().optional(),
      value: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("select"),
      id: z.string().min(1),
      label: z.string().min(1),
      description: z.string().optional(),
      tooltip: z.string().optional(),
      icon: z.string().optional(),
      value: z.string().nullable(),
      options: z.array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            description: z.string().optional(),
            isDefault: z.boolean().optional(),
            metadata: z.record(z.string(), z.unknown()).optional(),
          })
          .strict(),
      ),
    })
    .strict(),
]);

const PiAgentFeaturesResultSchema = z
  .object({
    features: z.array(PiAgentFeatureSchema),
  })
  .strict();

const PiSideQuestionResultSchema = z.object({
  answer: z
    .object({
      text: z.string(),
      synthetic: z.boolean(),
      model: z.string().nullable().optional(),
    })
    .optional(),
  cleared: z.boolean().optional(),
});

const PI_INTERNAL_EXTENSION_COMMANDS = new Set([
  PASEO_PI_TREE_EXTENSION_COMMAND,
  PASEO_PI_CAPTURE_EXTENSION_COMMAND,
  PASEO_PI_FEATURE_EXTENSION_COMMAND,
  PASEO_PI_SIDE_QUESTION_EXTENSION_COMMAND,
]);

// Local fork (delta 109): every Pi built-in is listed and answered in Daseo.
const PI_HANDLED_BUILTIN_SLASH_COMMANDS: AgentSlashCommand[] = PI_BUILTIN_COMMANDS.map(
  (command) => ({
    name: command.name,
    description: command.description,
    argumentHint: command.argumentHint,
    kind: "command",
  }),
);

function mapPiCommandKind(source: PiRpcSlashCommand["source"]): AgentSlashCommandKind {
  if (source === "skill") {
    return "skill";
  }
  return "command";
}

function mapPiSlashCommands(
  commands: readonly PiRpcSlashCommand[],
  handledCommands: readonly AgentSlashCommand[] = PI_HANDLED_BUILTIN_SLASH_COMMANDS,
): AgentSlashCommand[] {
  const mappedCommands = new Map<string, AgentSlashCommand>(
    handledCommands.map((command) => [command.name, { ...command }]),
  );
  for (const command of commands) {
    if (PI_INTERNAL_EXTENSION_COMMANDS.has(command.name)) continue;
    const knownCommand = mappedCommands.get(command.name);
    mappedCommands.set(command.name, {
      name: command.name,
      description: command.description ?? command.source,
      argumentHint: knownCommand?.argumentHint ?? "",
      kind: mapPiCommandKind(command.source),
    });
  }
  return [...mappedCommands.values()];
}

// Current Pi emits agent_settled after retries, compaction continuations, and
// steering queues drain. A state-verified fallback covers older runtimes and a
// lost settled event without ever treating agent_end itself as authoritative.
const PI_AGENT_SETTLEMENT_RECHECK_MS = 1_000;
const PI_AGENT_SETTLEMENT_QUIESCENCE_MS = 5_000;

const PI_INTERRUPTED_COMPACTION_ERROR = "Compaction was interrupted";

/**
 * Pi reports an aborted or failed compaction through the same end event as a
 * successful one. Only a successful end may present as plain "context compacted".
 */
function readPiCompactionFailure(
  event: Extract<PiAgentSessionEvent, { type: "compaction_end" }>,
): { outcome: "failed" | "canceled"; error: string } | Record<string, never> {
  if (event.aborted) {
    return { outcome: "canceled", error: event.errorMessage ?? "Compaction canceled" };
  }
  if (event.errorMessage) {
    return { outcome: "failed", error: event.errorMessage };
  }
  return {};
}

const PI_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsSteering: true,
  supportsRewindConversation: true,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

const PI_THINKING_OPTIONS: ReadonlyArray<{
  id: PiThinkingLevel;
  label: string;
  description: string;
  isDefault?: boolean;
}> = [
  { id: "off", label: "Off", description: "No extra reasoning" },
  { id: "minimal", label: "Minimal", description: "Light reasoning" },
  { id: "low", label: "Low", description: "Faster reasoning" },
  { id: "medium", label: "Medium", description: "Balanced reasoning" },
  { id: "high", label: "High", description: "Deeper reasoning" },
  { id: "xhigh", label: "XHigh", description: "Very deep reasoning" },
  { id: "max", label: "Max", description: "Extreme reasoning" },
] as const;

export function resolvePiDefaultThinkingLevel(
  modelReference: string | null | undefined,
  selectionPolicy?: AgentProviderSelectionPolicy,
): PiThinkingLevel {
  return (
    normalizePiThinkingOption(
      resolveSelectionPolicyThinkingDefault(selectionPolicy, modelReference),
    ) ?? DEFAULT_PI_THINKING_LEVEL
  );
}

function isPiPolicyDefaultModel(
  model: PiModel,
  selectionPolicy: AgentProviderSelectionPolicy | undefined,
): boolean {
  const defaultModelId = selectionPolicy?.defaultModelId;
  return defaultModelId === model.id || defaultModelId === `${model.provider}/${model.id}`;
}

export interface PiCatalogScopedModel {
  provider: string;
  id: string;
  thinkingLevel?: PiThinkingLevel;
}

interface PiCatalogScopeProjection extends PiTempFile {
  read(): PiCatalogScopedModel[];
}

export interface PiRpcAgentClientOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  providerParams?: unknown;
  selectionPolicy?: AgentProviderSelectionPolicy;
  runtime?: PiRuntime;
  /** Test seam; production reads Pi's effective ctx.scopedModels through a temporary extension. */
  catalogScopeProjectionFactory?: () => PiCatalogScopeProjection | null;
}

interface PiPromptPayload {
  text: string;
  images?: PiImageContent[];
}

interface PiModelReference {
  provider?: string;
  id: string;
}

interface PiPersistenceMetadata {
  cwd?: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  systemPrompt?: string;
}

function capabilitiesForClient(): AgentCapabilityFlags {
  return withPiCapabilities(false);
}

function capabilitiesForSession(hasMcpConfig: boolean): AgentCapabilityFlags {
  return withPiCapabilities(hasMcpConfig);
}

interface StartTurnResult {
  turnId: string;
}

interface PiRuntimeRelaunchInput {
  sessionFile: string;
  model?: string;
  thinkingOptionId?: string;
}

interface PiRpcAgentSessionOptions {
  runtimeSession: PiRuntimeSession;
  config: AgentSessionConfig;
  initialState: PiSessionState;
  capabilities: AgentCapabilityFlags;
  currentModeId?: string | null;
  cleanup?: () => void;
  extensionTimeoutMs?: number;
  selectionPolicy?: AgentProviderSelectionPolicy;
  logger?: Logger;
  agentId?: string;
  /**
   * Starts a new Pi process on this session's file after the previous one died. Absent for
   * sessions with nothing to resume: internal `--no-session` agents and feature probes.
   */
  relaunchRuntime?: (input: PiRuntimeRelaunchInput) => Promise<PiRuntimeSession>;
}

interface PiResumeConfig {
  cwd: string;
  model?: string;
  thinkingOptionId?: string;
  modeId?: string;
  config: AgentSessionConfig;
}

interface PiMcpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  auth?: false;
  oauth?: false;
  lifecycle?: "eager";
  appendStructuredContent?: false;
}

interface PiMcpConfigFile {
  path: string;
  cleanup: () => void;
}

interface PiStartedRuntime {
  runtimeSession: PiRuntimeSession;
  initialState: PiSessionState;
  /** What Pi was really started with, which a later relaunch repeats. */
  startInput: PiStartSessionInput;
  mcpConfig: PiMcpConfigFile | null;
}

/** Pi's process ended by itself before it answered its first request. */
class PiExitedBeforeReadyError extends Error {
  constructor(cause: unknown) {
    super(toDiagnosticErrorMessage(cause), { cause });
    this.name = "PiExitedBeforeReadyError";
  }
}

interface PiTempFile {
  path: string;
  cleanup: () => void;
}

interface PiCapturedEntry extends PiCapturedUserMessageEntry {
  parentId: string | null;
}

interface PendingExtensionResult {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveAskUserDialog {
  allowComment: boolean;
  allowFreeform: boolean;
  allowMultiple: boolean;
}

interface PendingCombinedAskUserResponse {
  comment: string;
  freeform: string | null;
}

interface ExtensionUiMappingOptions {
  provider?: AgentProvider;
  label?: string;
  combineOptionalComment?: boolean;
  allowFreeform?: boolean;
}

interface PiSlashCommandInvocation {
  commandName: string;
  args?: string;
}

type AutoCompactMode = boolean | "toggle" | "unknown";

function normalizePiModelLabel(label: string): string {
  const normalizedLabel = label.trim().replace(/[_\s]+/g, " ");
  const vendorSeparatorIndex = normalizedLabel.indexOf(": ");
  if (vendorSeparatorIndex === -1) {
    return normalizedLabel;
  }

  return normalizedLabel.slice(vendorSeparatorIndex + 2).trim();
}

export function transformPiModels(models: AgentModelDefinition[]): AgentModelDefinition[] {
  return models.map((model) => {
    if (!model.label.includes("/")) {
      return model;
    }

    const segments = model.label.split("/").filter((segment) => segment.length > 0);
    const rawLabel = segments.at(-1);
    if (!rawLabel) {
      return model;
    }

    return {
      ...model,
      label: normalizePiModelLabel(rawLabel),
      description: model.description ?? model.label,
    };
  });
}

function isPiThinkingLevel(value: string | null | undefined): value is PiThinkingLevel {
  return (
    value === "off" ||
    value === "minimal" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max"
  );
}

function normalizePiThinkingOption(value: string | null | undefined): PiThinkingLevel | null {
  if (!value) {
    return null;
  }
  return isPiThinkingLevel(value) ? value : null;
}

function resolveProviderThinkingLevel(model: PiModel, level: PiThinkingLevel): string | null {
  const mappedLevel = model.thinkingLevelMap?.[level];
  if (mappedLevel === null) {
    return null;
  }
  if ((level === "xhigh" || level === "max") && mappedLevel === undefined) {
    return null;
  }
  return mappedLevel ?? level;
}

function getPiThinkingOptions(model: PiModel): typeof PI_THINKING_OPTIONS {
  if (!model.reasoning) {
    return [];
  }

  const candidates = PI_THINKING_OPTIONS.flatMap((option) => {
    const providerLevel = resolveProviderThinkingLevel(model, option.id);
    return providerLevel === null ? [] : [{ option, providerLevel }];
  });
  const directProviderLevels = new Set(
    candidates
      .filter(({ option, providerLevel }) => option.id === providerLevel)
      .map(({ providerLevel }) => providerLevel),
  );
  const seenProviderLevels = new Set<string>();

  return candidates.flatMap(({ option, providerLevel }) => {
    if (option.id !== providerLevel && directProviderLevels.has(providerLevel)) {
      return [];
    }
    if (seenProviderLevels.has(providerLevel)) {
      return [];
    }
    seenProviderLevels.add(providerLevel);
    return [option];
  });
}

function resolvePiModelDefaultThinkingLevel(
  model: PiModel,
  requestedLevel: PiThinkingLevel,
  options: typeof PI_THINKING_OPTIONS,
): PiThinkingLevel {
  const optionIds = new Set(options.map((option) => option.id));
  if (optionIds.has(requestedLevel)) {
    return requestedLevel;
  }

  const providerLevel = resolveProviderThinkingLevel(model, requestedLevel);
  const providerLevelOption = normalizePiThinkingOption(providerLevel);
  if (providerLevelOption && optionIds.has(providerLevelOption)) {
    return providerLevelOption;
  }

  const requestedIndex = PI_THINKING_OPTIONS.findIndex((option) => option.id === requestedLevel);
  for (let index = requestedIndex + 1; index < PI_THINKING_OPTIONS.length; index += 1) {
    const candidate = PI_THINKING_OPTIONS[index]?.id;
    if (candidate && optionIds.has(candidate)) {
      return candidate;
    }
  }
  for (let index = requestedIndex - 1; index >= 0; index -= 1) {
    const candidate = PI_THINKING_OPTIONS[index]?.id;
    if (candidate && optionIds.has(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_PI_THINKING_LEVEL;
}

function parseAutoCompactMode(value: string | undefined): AutoCompactMode {
  const mode = (value ?? "toggle").trim().toLowerCase();
  if (mode === "on" || mode === "true" || mode === "enable" || mode === "enabled") {
    return true;
  }
  if (mode === "off" || mode === "false" || mode === "disable" || mode === "disabled") {
    return false;
  }
  if (mode === "toggle") {
    return "toggle";
  }
  return "unknown";
}

function mapThinkingOption(
  option: (typeof PI_THINKING_OPTIONS)[number],
  defaultThinkingLevel: PiThinkingLevel,
) {
  const mappedOption = {
    id: option.id,
    label: option.label,
    description: option.description,
  };
  if (option.id === defaultThinkingLevel) {
    return {
      ...mappedOption,
      isDefault: true,
    };
  }
  return mappedOption;
}

function toAgentUsage(stats: PiSessionStats): AgentUsage | undefined {
  const inputTokens = stats.tokens?.input ?? 0;
  const cachedInputTokens = stats.tokens?.cacheRead ?? 0;
  const outputTokens = stats.tokens?.output ?? 0;
  const totalCostUsd = stats.cost ?? 0;
  const contextWindowMaxTokens = stats.contextUsage?.contextWindow ?? undefined;
  const contextWindowUsedTokens = stats.contextUsage?.tokens ?? undefined;

  if (
    inputTokens === 0 &&
    cachedInputTokens === 0 &&
    outputTokens === 0 &&
    totalCostUsd === 0 &&
    contextWindowMaxTokens === undefined &&
    contextWindowUsedTokens === undefined
  ) {
    return undefined;
  }

  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalCostUsd,
    ...(typeof contextWindowMaxTokens === "number" ? { contextWindowMaxTokens } : {}),
    ...(typeof contextWindowUsedTokens === "number" ? { contextWindowUsedTokens } : {}),
  };
}

function piModelSupportsImageInput(model: PiModel | null | undefined): boolean {
  return model?.input?.includes("image") === true;
}

function renderTextOnlyImageHint(image: { data: string; mimeType: string }): string {
  try {
    const materialized = materializeProviderImage({
      data: image.data,
      mimeType: image.mimeType,
    });
    return `[Image available at: ${materialized.path}]`;
  } catch (error) {
    return `[Image attachment omitted: failed to write local file (${toDiagnosticErrorMessage(error)})]`;
  }
}

function convertPromptInput(
  prompt: AgentPromptInput,
  options: { model: PiModel | null | undefined },
): PiPromptPayload {
  if (typeof prompt === "string") {
    return { text: prompt };
  }

  const textParts: string[] = [];
  const images: PiImageContent[] = [];
  const forwardImages = piModelSupportsImageInput(options.model);

  for (const block of prompt) {
    if (block.type === "text") {
      textParts.push(block.text);
      continue;
    }

    if (block.type === "image") {
      if (forwardImages) {
        images.push({
          type: "image",
          data: block.data,
          mimeType: block.mimeType,
        });
      } else {
        textParts.push(renderTextOnlyImageHint(block));
      }
      continue;
    }

    textParts.push(renderPromptAttachmentAsText(block));
  }

  const payload: PiPromptPayload = {
    text: textParts.join("\n\n"),
  };
  if (images.length > 0) {
    payload.images = images;
  }
  return payload;
}

function parseModelReference(modelId: string | null): PiModelReference | null {
  if (!modelId) {
    return null;
  }
  if (modelId.includes("/")) {
    const [provider, ...rest] = modelId.split("/");
    const id = rest.join("/");
    if (provider && id) {
      return { provider, id };
    }
  }
  if (modelId.includes(":")) {
    const [provider, ...rest] = modelId.split(":");
    const id = rest.join(":");
    if (provider && id) {
      return { provider, id };
    }
  }
  return { id: modelId };
}

function parsePersistenceMetadata(metadata: AgentMetadata | undefined): PiPersistenceMetadata {
  if (!metadata) {
    return {};
  }
  return {
    ...(typeof metadata.cwd === "string" ? { cwd: metadata.cwd } : {}),
    ...(typeof metadata.model === "string" ? { model: metadata.model } : {}),
    ...(typeof metadata.thinkingOptionId === "string"
      ? { thinkingOptionId: metadata.thinkingOptionId }
      : {}),
    ...(typeof metadata.modeId === "string" ? { modeId: metadata.modeId } : {}),
    ...(typeof metadata.systemPrompt === "string" ? { systemPrompt: metadata.systemPrompt } : {}),
  };
}

function buildResumeConfig(
  metadata: PiPersistenceMetadata,
  overrides: Partial<AgentSessionConfig> | undefined,
  provider: AgentProvider,
): PiResumeConfig {
  const overrideConfig = overrides ?? {};
  const cwd = overrideConfig.cwd ?? metadata.cwd ?? process.cwd();
  const model = overrideConfig.model ?? metadata.model;
  const thinkingOptionId = overrideConfig.thinkingOptionId ?? metadata.thinkingOptionId;
  const modeId = overrideConfig.modeId ?? metadata.modeId;
  return {
    cwd,
    model,
    thinkingOptionId,
    modeId,
    config: {
      ...overrideConfig,
      provider,
      cwd,
      model,
      thinkingOptionId,
      modeId,
      systemPrompt: overrideConfig.systemPrompt ?? metadata.systemPrompt,
    },
  };
}

function buildResumeStartInput(input: {
  resumeConfig: PiResumeConfig;
  sessionFile: string;
  launchContext: AgentLaunchContext | undefined;
  paseoExtension: PiTempFile;
}): PiStartSessionInput {
  return {
    cwd: input.resumeConfig.cwd,
    env: input.launchContext?.env,
    session: input.sessionFile,
    model: input.resumeConfig.model,
    thinkingOptionId: normalizePiThinkingOption(input.resumeConfig.thinkingOptionId) ?? undefined,
    extensionPaths: [input.paseoExtension.path],
  };
}

function toPiMcpConfig(config: McpServerConfig): PiMcpServerConfig {
  if (config.type === "stdio") {
    return {
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
    };
  }

  return {
    url: config.url,
    ...(config.headers ? { headers: config.headers } : {}),
    auth: false,
    oauth: false,
  };
}

function resolvePiAgentDir(env: Record<string, string> | undefined): string {
  const configured = env?.PI_CODING_AGENT_DIR?.trim() || process.env.PI_CODING_AGENT_DIR?.trim();
  if (!configured) {
    return join(homedir(), ".pi", "agent");
  }
  if (configured === "~") {
    return homedir();
  }
  if (configured.startsWith("~/")) {
    return resolvePath(homedir(), configured.slice(2));
  }
  return resolvePath(configured);
}

function readPiGlobalMcpConfig(env: Record<string, string> | undefined): Record<string, unknown> {
  // pi-mcp-adapter 3.0 reads mcp-adapter.json (mcp.json now belongs to Pi's built-in MCP);
  // mcp.json stays the fallback for pre-3.0 installs.
  const agentDir = resolvePiAgentDir(env);
  const adapterConfigPath = join(agentDir, "mcp-adapter.json");
  const globalConfigPath = existsSync(adapterConfigPath)
    ? adapterConfigPath
    : join(agentDir, "mcp.json");
  if (!existsSync(globalConfigPath)) {
    return {};
  }

  let globalConfig: unknown;
  try {
    globalConfig = JSON.parse(readFileSync(globalConfigPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Failed to parse Pi MCP config: ${globalConfigPath}`, { cause: error });
    }
    throw error;
  }
  if (!isRecord(globalConfig)) {
    throw new Error(`Pi MCP config must contain a JSON object: ${globalConfigPath}`);
  }
  return globalConfig;
}

function createPiMcpConfigFile(
  servers: Record<string, McpServerConfig>,
  options?: {
    piGlobalConfigEnv?: Record<string, string>;
  },
): PiMcpConfigFile {
  const globalConfig = options?.piGlobalConfigEnv
    ? readPiGlobalMcpConfig(options.piGlobalConfigEnv)
    : {};
  let configuredServers: Record<string, unknown> = {};
  if (isRecord(globalConfig.mcpServers)) {
    configuredServers = globalConfig.mcpServers;
  } else if (isRecord(globalConfig["mcp-servers"])) {
    configuredServers = globalConfig["mcp-servers"];
  }
  const mcpServers: Record<string, unknown> = { ...configuredServers };
  for (const [name, serverConfig] of Object.entries(servers)) {
    const piConfig = toPiMcpConfig(serverConfig);
    // The Paseo control plane is a local daemon and its URL carries the caller
    // agent id, so pi-mcp-adapter's metadata cache never matches a new agent:
    // a lazy connection lists the server as "configured but not connected" (a
    // wasted turn in most browser sessions) and the 10-minute idle disconnect
    // flips the gateway tool description mid-session. Connecting at startup
    // costs one local round trip and keeps the tool list stable.
    // Its tools print what an agent needs as text, so the model does not also get
    // the structured copy; scripts still read structuredContent from the raw result.
    mcpServers[name] =
      name === PASEO_MCP_SERVER_NAME
        ? { ...piConfig, lifecycle: "eager", appendStructuredContent: false }
        : piConfig;
  }

  const dir = mkdtempSync(join(tmpdir(), "paseo-pi-mcp-"));
  const filePath = join(dir, "mcp.json");
  const mergedConfig: Record<string, unknown> = { ...globalConfig, mcpServers };
  delete mergedConfig["mcp-servers"];
  writeFileSync(filePath, `${JSON.stringify(mergedConfig, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return {
    path: filePath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const PiCatalogScopeSchema = z.object({
  models: z.array(
    z.object({
      provider: z.string().min(1),
      id: z.string().min(1),
      thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
    }),
  ),
});

function createPiCatalogScopeProjection(): PiCatalogScopeProjection {
  const dir = mkdtempSync(join(tmpdir(), "paseo-pi-catalog-scope-"));
  const outputPath = join(dir, "scoped-models.json");
  const extensionPath = join(dir, "catalog-scope.mjs");
  writeFileSync(
    extensionPath,
    `
      import { writeFileSync } from "node:fs";

      export default function paseoCatalogScope(pi) {
        pi.on("session_start", (_event, ctx) => {
          const models = ctx.scopedModels.map((entry) => ({
            provider: entry.model.provider,
            id: entry.model.id,
            ...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
          }));
          writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify({ models }), {
            encoding: "utf8",
            mode: 0o600,
          });
        });
      }
    `,
    { encoding: "utf8", mode: 0o600 },
  );

  return {
    path: extensionPath,
    read: () => {
      if (!existsSync(outputPath)) {
        throw new Error("Pi did not publish its effective scoped model catalog");
      }
      return PiCatalogScopeSchema.parse(JSON.parse(readFileSync(outputPath, "utf8"))).models;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createPiPaseoExtensionFile(systemPrompt?: string): PiTempFile {
  const dir = mkdtempSync(join(tmpdir(), "paseo-pi-extension-"));
  const filePath = join(dir, "paseo-integration.mjs");
  writeFileSync(
    filePath,
    `
	function decodePayload(encoded) {
	  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
	}

	function readTextContent(content) {
	  if (typeof content === "string") {
	    return content;
	  }
	  if (!Array.isArray(content)) {
	    return "";
	  }
	  return content
	    .filter((part) => part && part.type === "text" && typeof part.text === "string")
	    .map((part) => part.text)
	    .join("\\n\\n");
	}

	function toCapturedUserEntries(entries) {
	  return entries
	    .filter((entry) => entry.type === "message" && entry.message?.role === "user")
	    .map(toCapturedUserEntry);
	}

	function toCapturedUserEntry(entry) {
	  return {
	      id: entry.id,
	      parentId: entry.parentId ?? null,
	      text: readTextContent(entry.message.content),
	    };
	}

	function emitEntryCapture(ctx, reason, requestId) {
	  ctx.ui.notify(
	    "${PASEO_PI_ENTRY_CAPTURE_MARKER} " +
	      JSON.stringify({
	        reason,
	        requestId,
	        // Rewind targets: rows can still show entries that a rewind or compaction left off the branch.
	        treeEntries: toCapturedUserEntries(ctx.sessionManager.getEntries()),
	      }),
	    "info",
	  );
	}

	function emitCommandResult(ctx, requestId, result) {
	  ctx.ui.notify(
	    "${PASEO_PI_COMMAND_RESULT_MARKER} " + JSON.stringify({ requestId, ...result }),
	    result.ok ? "info" : "error",
	  );
	}

	function readAgentFeatureHost() {
	  const host = globalThis[Symbol.for("${PI_AGENT_FEATURE_HOST_SYMBOL_KEY}")];
	  return host && host.version === 1 ? host : null;
	}

	function currentModel(ctx) {
	  return ctx.model && typeof ctx.model.provider === "string" && typeof ctx.model.id === "string"
	    ? { provider: ctx.model.provider, id: ctx.model.id }
	    : null;
	}

	export default function paseoIntegration(pi) {
	  const submittedUserMessages = [];

	  function emitSubmittedUserEntries(ctx) {
	    const entries = ctx.sessionManager.getEntries();
	    for (let index = 0; index < submittedUserMessages.length; index += 1) {
	      const message = submittedUserMessages[index];
	      // Pi assigns the entry ID after message_end, then persists this same message object.
	      // Reference equality preserves the exact association even when another extension edits it.
	      const entry = entries.find(
	        (candidate) => candidate.type === "message" && candidate.message === message,
	      );
	      if (!entry) {
	        continue;
	      }
	      submittedUserMessages.splice(index, 1);
	      index -= 1;
	      ctx.ui.notify(
	        "${PASEO_PI_SUBMITTED_USER_ENTRY_MARKER} " +
	          JSON.stringify({ entry: toCapturedUserEntry(entry) }),
	        "info",
	      );
	    }
	  }

	  ${
      systemPrompt
        ? `pi.on("before_agent_start", async (event) => ({
	    systemPrompt: event.systemPrompt + "\\n\\n" + ${JSON.stringify(systemPrompt)},
	  }));`
        : ""
    }

	  pi.on("session_start", async (_event, ctx) => {
	    emitEntryCapture(ctx, "session_start");
	  });

	  pi.on("message_end", async (event) => {
	    if (event.message?.role === "user") {
	      submittedUserMessages.push(event.message);
	    }
	  });

	  pi.on("message_start", async (event, ctx) => {
	    if (event.message?.role === "assistant") {
	      emitSubmittedUserEntries(ctx);
	    }
	  });

	  pi.on("turn_end", async (_event, ctx) => {
	    emitSubmittedUserEntries(ctx);
	    emitEntryCapture(ctx, "turn_end");
	  });

	  pi.registerCommand("${PASEO_PI_CAPTURE_EXTENSION_COMMAND}", {
	    description: "Internal Daseo entry capture bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      emitEntryCapture(ctx, "command", payload.requestId);
	    },
	  });

	  pi.registerCommand("${PASEO_PI_TREE_EXTENSION_COMMAND}", {
	    description: "Internal Daseo tree navigation bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      try {
	        const result = await ctx.navigateTree(payload.targetId, { summarize: false });
	        emitEntryCapture(ctx, "tree_navigation");
	        emitCommandResult(ctx, payload.requestId, { ok: true, result });
	      } catch (error) {
	        const message = error instanceof Error ? error.message : String(error);
	        emitCommandResult(ctx, payload.requestId, { ok: false, error: message });
	        throw error;
	      }
	    },
	  });

	  pi.registerCommand("${PASEO_PI_SIDE_QUESTION_EXTENSION_COMMAND}", {
	    description: "Internal Daseo side-question bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      const host = globalThis[Symbol.for("${PI_SIDE_QUESTION_HOST_SYMBOL_KEY}")];
	      if (!host || host.version !== 1) {
	        emitCommandResult(ctx, payload.requestId, {
	          ok: false,
	          error: "This Pi has no side-question extension. Update pi-local and restart the agent.",
	        });
	        return;
	      }
	      if (payload.action === "clear") {
	        host.clear();
	        emitCommandResult(ctx, payload.requestId, { ok: true, result: { cleared: true } });
	        return;
	      }
	      // Pi acknowledges a command only after its handler returns, so the answer
	      // is produced in the background and reported through the result marker.
	      void host.ask(ctx, { question: String(payload.question ?? "") }).then(
	        (answer) => emitCommandResult(ctx, payload.requestId, { ok: true, result: { answer } }),
	        (error) =>
	          emitCommandResult(ctx, payload.requestId, {
	            ok: false,
	            error: error instanceof Error ? error.message : String(error),
	          }),
	      );
	    },
	  });

	  pi.registerCommand("${PASEO_PI_FEATURE_EXTENSION_COMMAND}", {
	    description: "Internal Daseo agent feature bridge",
	    handler: async (args, ctx) => {
	      const payload = decodePayload(args.trim());
	      try {
	        const host = readAgentFeatureHost();
	        const model = currentModel(ctx);
	        if (!host || !model) {
	          emitCommandResult(ctx, payload.requestId, {
	            ok: true,
	            result: { features: [] },
	          });
	          return;
	        }
	        if (payload.action === "set") {
	          await host.setFeature(model, payload.featureId, payload.value);
	        }
	        const features = await host.listFeatures(model);
	        emitCommandResult(ctx, payload.requestId, {
	          ok: true,
	          result: { features },
	        });
	      } catch (error) {
	        const message = error instanceof Error ? error.message : String(error);
	        emitCommandResult(ctx, payload.requestId, { ok: false, error: message });
	        throw error;
	      }
	    },
	  });
	}
`.trimStart(),
    "utf8",
  );
  return {
    path: filePath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function combineCleanup(cleanups: Array<(() => void) | undefined>): (() => void) | undefined {
  const activeCleanups = cleanups.filter((cleanup): cleanup is () => void => Boolean(cleanup));
  if (activeCleanups.length === 0) {
    return undefined;
  }
  return () => {
    for (const cleanup of activeCleanups) {
      cleanup();
    }
  };
}

function isPiMcpAdapterCommand(command: PiRpcSlashCommand): boolean {
  if (command.source !== "extension" || !/^mcp(?::\d+)?$/.test(command.name)) {
    return false;
  }
  if (!command.sourceInfo) {
    return true;
  }
  return JSON.stringify(command.sourceInfo).includes("pi-mcp-adapter");
}

function withPiCapabilities(supportsMcpServers: boolean): AgentCapabilityFlags {
  return {
    ...PI_CAPABILITIES,
    supportsMcpServers,
  };
}

function isPiRequestAbortError(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }

  return /\brequest was aborted\b|\babort(ed)?\b/i.test(toDiagnosticErrorMessage(error));
}

function resolveThinkingOptionId(
  cachedThinkingOptionId: string | null,
  sessionThinkingLevel: PiThinkingLevel,
): PiThinkingLevel | null {
  const currentThinking = cachedThinkingOptionId ?? sessionThinkingLevel;
  return normalizePiThinkingOption(currentThinking);
}

function modelToId(model: PiModel | null | undefined): string | null {
  return model?.provider && model.id ? `${model.provider}/${model.id}` : null;
}

function piAssistantText(message: Extract<PiAgentMessage, { role: "assistant" }>): string | null {
  const text = message.content
    .flatMap((part) => {
      if (part.type === "text") {
        return [part.text];
      }
      if (part.type === "thinking") {
        return [part.thinking];
      }
      return [];
    })
    .join("\n\n")
    .trim();
  return text.length > 0 ? text : null;
}

function formatPiErrorMessage(message: Extract<PiAgentMessage, { role: "assistant" }>): string {
  const headline = message.errorMessage?.trim() || "Pi turn failed";
  const details = [
    message.stopReason ? `stopReason=${message.stopReason}` : null,
    message.provider && message.model ? `model=${message.provider}/${message.model}` : null,
    message.responseModel ? `responseModel=${message.responseModel}` : null,
    message.responseId ? `responseId=${message.responseId}` : null,
  ].filter((detail): detail is string => detail !== null);
  const partialText = piAssistantText(message);
  if (partialText) {
    details.push(`partial=${JSON.stringify(partialText.slice(0, 500))}`);
  }
  return details.length > 0 ? `${headline} (${details.join(", ")})` : headline;
}

function latestPiErrorMessage(messages: PiAgentMessage[]): string | null {
  const latestAssistant = messages.findLast((message) => message.role === "assistant");
  if (!latestAssistant || !latestAssistant.errorMessage?.trim()) {
    return null;
  }
  return formatPiErrorMessage(latestAssistant);
}

function isPiAbortedTerminalResponse(messages: PiAgentMessage[]): boolean {
  const latestAssistant = messages.findLast((message) => message.role === "assistant");
  return latestAssistant?.stopReason?.toLowerCase() === "aborted";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseExtensionMarkerPayload(
  message: string,
  marker: string,
): Record<string, unknown> | null {
  const prefix = `${marker} `;
  if (!message.startsWith(prefix)) {
    return null;
  }
  try {
    const parsed = JSON.parse(message.slice(prefix.length)) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCapturedEntries(value: unknown): PiCapturedEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry): PiCapturedEntry[] => {
    if (!isRecord(entry)) {
      return [];
    }
    const id = optionalString(entry.id)?.trim();
    const text = optionalString(entry.text);
    if (!id || text === undefined) {
      return [];
    }
    const parentId = entry.parentId === null ? null : optionalString(entry.parentId)?.trim();
    return [
      {
        id,
        parentId: parentId || null,
        text,
      },
    ];
  });
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

// Local fork: pi-local's `wait_for` tools report how many registered waits will
// still wake the agent, in tool results (`details: { wait: true, pending }`, plus
// `wait_id`/`description` on creation, `cancelled` ids on cancel, `settled` ids on
// status) and in the first lines of each wake envelope
// (`wait_for: <kind> <wait_id> <fired|exited|timed_out> pending=<N>`).
const PI_WAIT_TOOL_NAMES = new Set(["wait_for", "wait_status", "wait_cancel"]);
const PI_WAIT_ENVELOPE_PATTERN = /^<paseo-system>\n([\s\S]*)\n<\/paseo-system>$/;
const PI_WAIT_ENVELOPE_LINE_PATTERN = /^wait_for: (\S+) (\S+) (\S+) pending=(\d+)$/;
const PI_WAIT_LABEL_LIMIT = 3;

export interface PiWaitToolSignal {
  pending: number;
  /** The wait this result created (`wait_for` create only). */
  registered: { waitId: string; description: string } | null;
  /** Waits this result ended without a wake: `wait_cancel`'s cancelled ids and `wait_status`'s settled ids. */
  cancelled: string[];
}

export function readPiWaitToolSignal(
  toolName: string,
  result: unknown,
  isError: boolean | undefined,
): PiWaitToolSignal | null {
  if (isError || !PI_WAIT_TOOL_NAMES.has(toolName)) return null;
  if (!result || typeof result !== "object") return null;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== "object") return null;
  const {
    wait,
    pending,
    wait_id: waitId,
    description,
    cancelled,
    settled,
  } = details as Record<string, unknown>;
  if (wait !== true || typeof pending !== "number" || !Number.isInteger(pending) || pending < 0) {
    return null;
  }
  // Only a result that created a wait carries `wait_id`; status, cancel, and rearm do not.
  const registered =
    toolName === "wait_for" && typeof waitId === "string"
      ? { waitId, description: typeof description === "string" ? description : "" }
      : null;
  return {
    pending,
    registered,
    // A completion wait_status shows is seen, so pi-local drops its wake.
    cancelled: [cancelled, settled].flatMap((ids) =>
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
    ),
  };
}

export interface PiWaitEnvelope {
  /** The pending count after this wake (minimum over its wait lines). */
  pending: number;
  /** Waits this wake ended: an exit or timeout, or a file wait's single fire. */
  settledWaitIds: string[];
}

/** The wait lines at the top of a wake envelope, or null for any other text. */
export function readPiWaitEnvelope(text: string): PiWaitEnvelope | null {
  const body = PI_WAIT_ENVELOPE_PATTERN.exec(text)?.[1];
  if (body === undefined) return null;
  let pending: number | null = null;
  const settledWaitIds: string[] = [];
  for (const line of body.split("\n")) {
    const match = PI_WAIT_ENVELOPE_LINE_PATTERN.exec(line);
    if (!match) break;
    const [, kind, waitId, status, count] = match;
    const value = Number(count);
    pending = pending === null ? value : Math.min(pending, value);
    // A command wait's `fired` is one matching output line; the command keeps running.
    if (status !== "fired" || kind === "file") settledWaitIds.push(waitId!);
  }
  return pending === null ? null : { pending, settledWaitIds };
}

function readActiveAskUserDialog(toolName: string, args: unknown): ActiveAskUserDialog | null {
  if (toolName !== "ask_user" || !isRecord(args)) {
    return null;
  }
  return {
    allowComment: optionalBoolean(args.allowComment) ?? false,
    allowFreeform: optionalBoolean(args.allowFreeform) ?? true,
    allowMultiple: optionalBoolean(args.allowMultiple) ?? false,
  };
}

function isOptionalInputPlaceholder(placeholder: string | undefined): boolean {
  return /\boptional\b|\bskip\b/i.test(placeholder ?? "");
}

function getInputQuestionTitle(title: string | undefined, placeholder: string | undefined): string {
  if (!isOptionalInputPlaceholder(placeholder)) {
    return title ?? "Enter a value";
  }
  if (/\bcomment\b/i.test(`${title ?? ""}\n${placeholder ?? ""}`)) {
    return "Optional comment";
  }
  return "Optional response";
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isPiAskUserFreeformOption(option: string): boolean {
  return option === PI_ASK_USER_FREEFORM_SENTINEL;
}

function mapExtensionUiRequestToPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  options: ExtensionUiMappingOptions = {},
): AgentPermissionRequest | null {
  const provider = options.provider ?? PI_PROVIDER;
  const label = options.label ?? "Pi";
  switch (event.method) {
    case "select": {
      const selectOptions = readStringArray(event.options);
      if (options.combineOptionalComment) {
        return buildCombinedAskUserQuestionPermission(event, {
          provider,
          label,
          question: optionalString(event.title) ?? "Select an option",
          options: selectOptions,
          allowFreeform: options.allowFreeform === true,
        });
      }
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Select an option",
        options: selectOptions,
        multiSelect: false,
      });
    }
    case "input": {
      const placeholder = optionalString(event.placeholder);
      const title = optionalString(event.title);
      const allowEmpty = isOptionalInputPlaceholder(placeholder);
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: getInputQuestionTitle(title, placeholder),
        options: [],
        multiSelect: false,
        ...(placeholder ? { placeholder } : {}),
        ...(allowEmpty ? { allowEmpty: true, dismissLabel: "Skip" } : {}),
      });
    }
    case "editor":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: optionalString(event.title) ?? "Edit text",
        options: [],
        multiSelect: false,
      });
    case "confirm":
      return buildExtensionUiQuestionPermission(event, {
        provider,
        label,
        question: [optionalString(event.title), optionalString(event.message)]
          .filter(Boolean)
          .join("\n\n"),
        options: ["Yes", "No"],
        multiSelect: false,
      });
    default:
      return null;
  }
}

function isExtensionUiRequestEvent(
  event: PiRuntimeEvent,
): event is Extract<PiRuntimeEvent, { type: "extension_ui_request" }> {
  return event.type === "extension_ui_request" && typeof event.id === "string";
}

// "Pi RPC process exited with code 143 and signal null" -> "exit code 143"; a signal wins, as in
// the Claude provider's wording.
function describePiExit(summary: string): string {
  const match = summary.match(/exited with code (\S+)(?: and signal (\S+))?/);
  if (!match) {
    return summary || "unknown cause";
  }
  const [, code, signal] = match;
  return signal && signal !== "null" ? `signal ${signal}` : `exit code ${code}`;
}

function isProcessExitEvent(
  event: PiRuntimeEvent,
): event is Extract<PiRuntimeEvent, { type: "process_exit" }> {
  return event.type === "process_exit" && typeof event.error === "string";
}

function isPiAgentSessionEvent(event: PiRuntimeEvent): event is PiAgentSessionEvent {
  switch (event.type) {
    case "agent_start":
    case "turn_start":
    case "message_start":
    case "message_end":
    case "message_update":
    case "tool_execution_start":
    case "tool_execution_update":
    case "tool_execution_end":
    case "compaction_start":
    case "compaction_end":
    case "agent_end":
    case "agent_settled":
    case "queue_update":
      return true;
    default:
      return false;
  }
}

function buildExtensionUiQuestionPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    multiSelect: boolean;
    placeholder?: string;
    allowEmpty?: boolean;
    dismissLabel?: string;
  },
): AgentPermissionRequest {
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ${event.method}`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: input.options.map((label) => ({ label })),
          multiSelect: input.multiSelect,
          ...(input.placeholder ? { placeholder: input.placeholder } : {}),
          ...(input.allowEmpty ? { allowEmpty: true } : {}),
          ...(input.dismissLabel ? { dismissLabel: input.dismissLabel } : {}),
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
    },
  };
}

function buildCombinedAskUserQuestionPermission(
  event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  input: {
    provider: AgentProvider;
    label: string;
    question: string;
    options: string[];
    allowFreeform: boolean;
  },
): AgentPermissionRequest {
  const visibleOptions = input.options.filter((option) => !isPiAskUserFreeformOption(option));
  const allowOther = input.allowFreeform || visibleOptions.length !== input.options.length;
  return {
    id: event.id,
    provider: input.provider,
    name: `${input.label} ask_user`,
    kind: "question",
    title: input.question,
    input: {
      questions: [
        {
          question: input.question,
          header: QUESTION_RESPONSE_HEADER,
          options: visibleOptions.map((label) => ({ label })),
          multiSelect: false,
          ...(allowOther ? { allowOther: true } : {}),
        },
        {
          question: "Optional comment",
          header: QUESTION_COMMENT_HEADER,
          options: [],
          multiSelect: false,
          placeholder: "Optional comment (press Enter to skip)...",
          allowEmpty: true,
        },
      ],
    },
    metadata: {
      extensionUiMethod: event.method,
      answerHeader: QUESTION_RESPONSE_HEADER,
      commentHeader: QUESTION_COMMENT_HEADER,
      combinedAskUser: COMBINED_ASK_USER_METADATA,
      selectOptions: visibleOptions,
      ...(allowOther ? { freeformSentinel: PI_ASK_USER_FREEFORM_SENTINEL } : {}),
    },
  };
}

function permissionAnswer(input: AgentMetadata | undefined, header: string): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const answer = answers[header];
  return typeof answer === "string" ? answer : null;
}

function firstPermissionAnswer(input: AgentMetadata | undefined): string | null {
  const answers = isRecord(input?.answers) ? input.answers : null;
  if (!answers) {
    return null;
  }
  const first = Object.values(answers).find((value) => typeof value === "string");
  return typeof first === "string" ? first : null;
}

function isCombinedAskUserPermission(request: AgentPermissionRequest): boolean {
  return request.metadata?.combinedAskUser === COMBINED_ASK_USER_METADATA;
}

function buildCombinedAskUserSelectionResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): {
  uiResponse: { value?: string; cancelled?: boolean };
  pendingResponse: PendingCombinedAskUserResponse | null;
} {
  if (response.behavior === "deny") {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const answer = permissionAnswer(response.updatedInput, QUESTION_RESPONSE_HEADER);
  if (answer === null) {
    return { uiResponse: { cancelled: true }, pendingResponse: null };
  }

  const selectOptions = readStringArray(request.metadata?.selectOptions);
  const freeformSentinel = optionalString(request.metadata?.freeformSentinel);
  const isFreeform = Boolean(freeformSentinel) && !selectOptions.includes(answer);
  const comment = permissionAnswer(response.updatedInput, QUESTION_COMMENT_HEADER) ?? "";
  return {
    uiResponse: { value: isFreeform ? freeformSentinel : answer },
    pendingResponse: {
      comment,
      freeform: isFreeform ? answer : null,
    },
  };
}

function buildExtensionUiResponse(
  request: AgentPermissionRequest,
  response: AgentPermissionResponse,
): { value?: string; confirmed?: boolean; cancelled?: boolean } {
  if (response.behavior === "deny") {
    return { cancelled: true };
  }

  const method = optionalString(request.metadata?.extensionUiMethod);
  const answer = firstPermissionAnswer(response.updatedInput);
  if (answer === null) {
    return { cancelled: true };
  }

  if (method === "confirm") {
    return { confirmed: /^yes$/i.test(answer.trim()) };
  }
  return { value: answer };
}

function mapPiModel(
  model: PiModel,
  provider: AgentProvider,
  selectionPolicy?: AgentProviderSelectionPolicy,
  runtimeDefault?: { isDefault: boolean; thinkingLevel?: PiThinkingLevel },
): AgentModelDefinition {
  const policyThinkingLevel = normalizePiThinkingOption(
    resolveSelectionPolicyThinkingDefault(selectionPolicy, `${model.provider}/${model.id}`),
  );
  const requestedThinkingLevel =
    policyThinkingLevel ?? runtimeDefault?.thinkingLevel ?? DEFAULT_PI_THINKING_LEVEL;
  const availableThinkingOptions = getPiThinkingOptions(model);
  const defaultThinkingLevel = resolvePiModelDefaultThinkingLevel(
    model,
    requestedThinkingLevel,
    availableThinkingOptions,
  );
  const isDefault = selectionPolicy?.defaultModelId
    ? isPiPolicyDefaultModel(model, selectionPolicy)
    : runtimeDefault?.isDefault === true;
  return {
    provider,
    id: `${model.provider}/${model.id}`,
    label: `${model.provider}/${model.name ?? model.id}`,
    description: `${model.provider}/${model.id}`,
    ...(isDefault ? { isDefault: true } : {}),
    metadata: {
      provider: model.provider,
      modelId: model.id,
    },
    thinkingOptions: model.reasoning
      ? availableThinkingOptions.map((option) => mapThinkingOption(option, defaultThinkingLevel))
      : undefined,
    defaultThinkingOptionId: model.reasoning ? defaultThinkingLevel : undefined,
  };
}

export function projectPiScopedCatalog(input: {
  models: PiModel[];
  scopedModels: PiCatalogScopedModel[];
  activeModel: PiModelReference | null;
  activeThinkingLevel?: PiThinkingLevel;
  selectionPolicy?: AgentProviderSelectionPolicy;
}): AgentModelDefinition[] {
  const { models, scopedModels, activeModel, activeThinkingLevel, selectionPolicy } = input;
  const modelByReference = new Map(
    models.map((model) => [`${model.provider}/${model.id}`, model] as const),
  );
  const projected =
    scopedModels.length > 0
      ? scopedModels.flatMap((scopedModel) => {
          const model = modelByReference.get(`${scopedModel.provider}/${scopedModel.id}`);
          return model ? [{ model, thinkingLevel: scopedModel.thinkingLevel }] : [];
        })
      : models.map((model) => ({ model, thinkingLevel: undefined }));

  return transformPiModels(
    projected.map(({ model, thinkingLevel }) => {
      const isActive = activeModel?.provider === model.provider && activeModel.id === model.id;
      return mapPiModel(model, PI_PROVIDER, selectionPolicy, {
        isDefault: isActive,
        thinkingLevel: thinkingLevel ?? (isActive ? activeThinkingLevel : undefined),
      });
    }),
  );
}

function createRuntime(
  logger: Logger,
  runtimeSettings: ProviderRuntimeSettings | undefined,
  requestTimeoutMs: number,
): PiRuntime {
  return new PiCliRuntime({
    logger,
    runtimeSettings,
    command: [PI_BINARY_COMMAND],
    commandsRpcName: "get_commands",
    requestTimeoutMs,
  });
}

interface PiPendingAgentEnd {
  turnId: string;
  messages: PiAgentMessage[];
  endedAt: number;
}

export class PiRpcAgentSession implements AgentSession {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags;

  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private readonly activeToolCalls = new Map<string, PiTrackedToolCall>();
  private readonly todoSnapshots = new PiTodoSnapshotTracker();
  private readonly pendingExtensionUiRequests = new Map<string, AgentPermissionRequest>();
  private activeAskUserDialog: ActiveAskUserDialog | null = null;
  private pendingCombinedAskUserResponse: PendingCombinedAskUserResponse | null = null;
  private activeTurnId: string | null = null;
  private activeClientMessageId: string | null = null;
  private awaitingInitialUserMessage = false;
  /** What the active turn's prompt says, to know its entry when Pi delivers it. */
  private activePromptText: string | null = null;
  private readonly pendingSteeringCorrelations: Array<{
    clientMessageId: string | null;
    text: string;
  }> = [];
  private activeSteeringRequests = 0;
  private pendingAgentEnd: PiPendingAgentEnd | null = null;
  private settlementFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private settlementCompactionTurnId: string | null = null;
  // A compaction row is progress the timeline has already committed. Track the
  // open one so every exit — a second compaction, a terminal turn, a dead Pi
  // process — closes it instead of leaving a permanent "compacting" marker.
  private openCompaction: { turnId: string | undefined; trigger: "auto" | "manual" } | null = null;
  // Pi rejects a prompt outright while it is compacting. The turn is already
  // allocated and visible by then, so the payload waits here and goes out at
  // `compaction_end` instead of failing the user's message. The manager only
  // starts a turn when none is active, so one slot is the whole queue.
  private deferredPromptWhileCompacting: {
    turnId: string;
    payload: PiPromptPayload;
    shouldProbeForNoTurnPrompt: boolean;
  } | null = null;
  // Messages sent into that turn before Pi could take them, in the order they were sent. Accepted
  // like the prompt they follow, and passed on once Pi has that prompt or the compaction has ended.
  private readonly heldSteers: Array<{ payload: PiPromptPayload; clientMessageId: string | null }> =
    [];
  private releasingHeldSteers = false;
  private turnPromptUnanswered = false;
  private activeAssistantMessageId: string | null = null;
  private activeTurnStarted = false;
  private activeNoTurnPromptText: string | null = null;
  private readonly pendingNoTurnOutputs: Array<{ turnId: string; message: string }> = [];
  private activePromptRequestId: string | null = null;
  private readonly pendingPromptResults = new Map<string, boolean>();
  private lastKnownThinkingOptionId: string | null;
  currentLeafOverrideId: string | null | undefined;
  private readonly treeUserEntriesById = new Map<string, PiCapturedEntry>();
  private readonly pendingExtensionResults = new Map<string, PendingExtensionResult>();
  private outOfBandCompactionEmit: ((event: AgentStreamEvent) => void) | null = null;
  private outOfBandCompactionStarted = false;
  private outOfBandCompactionCompleted = false;
  private rpcCommandNames: Set<string> | null = null;
  private featureState: AgentFeature[] = [];
  private backgroundWaitState: AgentBackgroundWaits = { pending: 0, raisedAt: null, labels: [] };
  /** Descriptions of the waits still pending, by wait id, in registration order. */
  private readonly pendingWaitDescriptions = new Map<string, string>();
  /** The wait extension's last status, waits that have settled since included (delta 180). */
  private reportedWaitProgress: AgentBackgroundWaitProgress | null = null;
  private readonly waitProgressListeners = new Set<() => void>();
  private state: PiSessionState;
  private readonly currentModeId: string | null;
  private closed = false;
  // Set when the Pi process exits without close(): every request on it now fails, so the next
  // turn starts a new process on the same session file first.
  private runtimeExited = false;
  private runtimeRelaunch: Promise<void> | null = null;
  private detachRuntimeEvents: (() => void) | null = null;
  // Pi reports an aborted OpenAI Responses stream before the abort RPC resolves.
  // Keep the turn active until that RPC acknowledges the user-requested cancellation.
  private interruptingTurnId: string | null = null;
  private lastInterruptedTurnId: string | null = null;
  private interruptedTerminalError: { turnId: string; error: string } | null = null;

  constructor(options: PiRpcAgentSessionOptions) {
    this.runtimeSession = options.runtimeSession;
    this.logger = options.logger;
    this.agentId = options.agentId;
    this.relaunchRuntime = options.relaunchRuntime;
    this.config = options.config;
    this.state = options.initialState;
    this.capabilities = options.capabilities;
    this.provider = PI_PROVIDER;
    this.currentModeId = options.currentModeId ?? null;
    this.cleanup = options.cleanup;
    this.selectionPolicy = options.selectionPolicy;
    this.lastKnownThinkingOptionId =
      normalizePiThinkingOption(options.config.thinkingOptionId) ??
      this.state.thinkingLevel ??
      null;
    this.extensionTimeoutMs = options.extensionTimeoutMs ?? DEFAULT_PI_EXTENSION_RESULT_TIMEOUT_MS;

    this.attachRuntime(options.runtimeSession);
    this.refreshRpcCommandNames();
  }

  private runtimeSession: PiRuntimeSession;
  private readonly logger?: Logger;
  private readonly agentId?: string;
  private readonly relaunchRuntime?: (input: PiRuntimeRelaunchInput) => Promise<PiRuntimeSession>;
  private readonly config: AgentSessionConfig;
  private readonly cleanup?: () => void;
  private readonly extensionTimeoutMs: number;
  private readonly selectionPolicy?: AgentProviderSelectionPolicy;

  get id(): string | null {
    return this.state.sessionId;
  }

  get features(): AgentFeature[] {
    return this.featureState;
  }

  get backgroundWaits(): AgentBackgroundWaits {
    const progress = this.pendingWaitProgress();
    return progress ? { ...this.backgroundWaitState, progress } : this.backgroundWaitState;
  }

  /**
   * The reported facts of the waits that are still pending here. The extension publishes a new
   * wait before its tool result arrives and an ended one until its wake is submitted, so the
   * report is filtered when read and never changes the count.
   */
  private pendingWaitProgress(): AgentBackgroundWaitProgress | null {
    if (!this.reportedWaitProgress || this.backgroundWaitState.pending === 0) return null;
    const { observedAt, items } = this.reportedWaitProgress;
    const pendingItems = items.filter((item) => this.pendingWaitDescriptions.has(item.id));
    return pendingItems.length > 0 ? { observedAt, items: pendingItems } : null;
  }

  subscribeBackgroundWaitProgress(callback: () => void): () => void {
    this.waitProgressListeners.add(callback);
    return () => {
      this.waitProgressListeners.delete(callback);
    };
  }

  private handleWaitStatus(statusText: unknown): void {
    const progress = parseWaitStatus(statusText);
    if (!progress) return;
    this.reportedWaitProgress = progress;
    for (const listener of this.waitProgressListeners) listener();
  }

  /**
   * `source: "wake"` marks a count read from a wake envelope. pi-local computes that count when it
   * builds the wake, and the wake reaches this adapter only when Pi submits it, so a wait the agent
   * registered in between is missing from it (DASEO.md delta 106; 2026-11-12: `pending=0` arrived
   * in the same second as a new registration and the next idle looked wait-free). A wake therefore
   * never lowers the count below the waits this adapter saw registered and not yet settled. Tool
   * results are computed when the tool runs, after every earlier registration, and stay
   * authoritative: they also trim ids whose end this adapter never saw (a reload's lost waits).
   */
  private recordBackgroundWaits(
    reported: number,
    change: {
      registered?: PiWaitToolSignal["registered"];
      settled?: string[];
      source?: "tool" | "wake";
    } = {},
  ): void {
    if (change.registered) {
      this.pendingWaitDescriptions.set(change.registered.waitId, change.registered.description);
    }
    for (const waitId of change.settled ?? []) this.pendingWaitDescriptions.delete(waitId);
    const pending =
      change.source === "wake" ? Math.max(reported, this.pendingWaitDescriptions.size) : reported;
    if (pending === 0) {
      this.clearBackgroundWaits();
      return;
    }
    // Never show more labels than waits pending: drop the oldest if a settle went unseen.
    for (const waitId of this.pendingWaitDescriptions.keys()) {
      if (this.pendingWaitDescriptions.size <= pending) break;
      this.pendingWaitDescriptions.delete(waitId);
    }
    // A new registration (or a first raise) restarts the manager's hold clock.
    const previous = this.backgroundWaitState;
    const raise =
      Boolean(change.registered) || previous.pending === 0 || previous.raisedAt === null;
    this.backgroundWaitState = {
      pending,
      raisedAt: raise ? Date.now() : previous.raisedAt,
      labels: [...this.pendingWaitDescriptions.values()]
        .toReversed()
        .filter((label) => label.length > 0)
        .slice(0, PI_WAIT_LABEL_LIMIT),
    };
  }

  private clearBackgroundWaits(): void {
    this.pendingWaitDescriptions.clear();
    this.backgroundWaitState = { pending: 0, raisedAt: null, labels: [] };
  }

  async initializeFeatures(): Promise<void> {
    this.featureState = await this.requestFeatures();
    const configuredValues = this.config.featureValues;
    if (configuredValues) {
      for (const feature of this.featureState) {
        if (!Object.prototype.hasOwnProperty.call(configuredValues, feature.id)) continue;
        const value = configuredValues[feature.id];
        if (Object.is(feature.value, value)) continue;
        this.featureState = await this.requestFeatures({
          featureId: feature.id,
          value,
        });
      }
    }

    const availableFeatureIds = new Set(this.featureState.map((feature) => feature.id));
    this.config.featureValues = Object.fromEntries(
      Object.entries(configuredValues ?? {}).filter(([featureId]) =>
        availableFeatureIds.has(featureId),
      ),
    );
  }

  private async resetCurrentFeaturesBeforeModelChange(nextModelReference: string): Promise<void> {
    const currentModel = this.state.model;
    const currentModelReference = currentModel
      ? `${currentModel.provider}/${currentModel.id}`
      : this.config.model;
    if (!currentModelReference || currentModelReference === nextModelReference) return;

    const defaults = resolveSelectionPolicyFeatureDefaults(
      this.selectionPolicy,
      currentModelReference,
    );
    for (const feature of this.featureState) {
      if (!Object.prototype.hasOwnProperty.call(defaults, feature.id)) continue;
      const value = defaults[feature.id];
      if (Object.is(feature.value, value)) continue;
      this.featureState = await this.requestFeatures({ featureId: feature.id, value });
    }
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<AgentRunResult> {
    return runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: (p, o) => this.startTurn(p, o),
      subscribe: (callback) => this.subscribe(callback),
      getSessionId: () => this.state.sessionId,
      reduceFinalText: ({ current, item }) =>
        item.type === "assistant_message" ? `${current}${item.text}` : current,
    });
  }

  async startTurn(prompt: AgentPromptInput, options?: AgentRunOptions): Promise<StartTurnResult> {
    await this.relaunchExitedRuntime();
    if (this.activeTurnId) {
      throw new Error("A Pi turn is already active");
    }

    const payload = convertPromptInput(prompt, { model: this.state.model });
    const turnId = randomUUID();
    this.activeTurnId = turnId;
    this.lastInterruptedTurnId = null;
    this.activeClientMessageId = options?.clientMessageId ?? null;
    this.awaitingInitialUserMessage = true;
    this.activePromptText = payload.text;
    this.pendingSteeringCorrelations.splice(0);
    this.clearPendingSettlement();
    this.activeAssistantMessageId = null;
    this.activeTurnStarted = false;
    this.activePromptRequestId = null;
    this.clearNoTurnBuffers();
    this.activeNoTurnPromptText = payload.text;
    const shouldProbeForNoTurnPrompt = this.parseSlashCommandInput(payload.text) !== null;

    if (this.isCompacting()) {
      if (this.deferredPromptWhileCompacting) {
        throw new Error("A Pi prompt is already waiting for compaction to finish");
      }
      this.deferredPromptWhileCompacting = { turnId, payload, shouldProbeForNoTurnPrompt };
      return { turnId };
    }

    this.sendTurnPrompt(turnId, payload, shouldProbeForNoTurnPrompt);
    return { turnId };
  }

  /**
   * True while this session is compacting, from the moment the command is
   * issued rather than from `compaction_start`: Pi rejects a prompt for the
   * whole window, including the gap before it reports the start.
   */
  private isCompacting(): boolean {
    return this.openCompaction !== null || this.outOfBandCompactionEmit !== null;
  }

  private sendHeldPromptsAfterCompaction(): void {
    if (this.isCompacting()) {
      return;
    }
    const deferred = this.deferredPromptWhileCompacting;
    if (!deferred) {
      void this.releaseHeldSteers();
      return;
    }
    this.deferredPromptWhileCompacting = null;
    if (this.activeTurnId !== deferred.turnId) {
      return;
    }
    // A failed or canceled compaction still leaves Pi idle, so the prompt goes
    // out either way; dropping it would lose the user's message.
    this.sendTurnPrompt(deferred.turnId, deferred.payload, deferred.shouldProbeForNoTurnPrompt);
  }

  private sendTurnPrompt(
    turnId: string,
    payload: PiPromptPayload,
    shouldProbeForNoTurnPrompt: boolean,
  ): void {
    this.turnPromptUnanswered = true;
    void (async () => {
      try {
        const ack = await this.runtimeSession.prompt(payload.text, payload.images);
        this.turnPromptUnanswered = false;
        if (this.activeTurnId !== turnId) {
          return;
        }
        this.activePromptRequestId = ack.requestId ?? null;
        const correlatedResult = ack.requestId
          ? this.pendingPromptResults.get(ack.requestId)
          : undefined;
        if (ack.requestId) {
          this.pendingPromptResults.delete(ack.requestId);
        }
        const agentInvoked = correlatedResult ?? ack.agentInvoked;
        if (agentInvoked === false) {
          await this.completeNoTurnPrompt(turnId);
          return;
        }
        if (agentInvoked === undefined && shouldProbeForNoTurnPrompt) {
          await this.completePromptIfHandledWithoutTurn(turnId);
        }
      } catch (error) {
        this.turnPromptUnanswered = false;
        if (this.activeTurnId !== turnId) {
          return;
        }
        if (this.interruptingTurnId === turnId) {
          // Closing the RPC pipe rejects pending prompts before the process exits.
          // The interrupt acknowledgement or process-exit event must settle this turn.
          return;
        }
        const wasAborted = isPiRequestAbortError(error);
        this.dropHeldPrompts(wasAborted ? "the turn was stopped" : "the turn failed");
        this.activeTurnId = null;
        this.clearTurnInputCorrelations();
        this.clearPendingSettlement();
        this.activeTurnStarted = false;
        this.activeAssistantMessageId = null;
        this.clearNoTurnBuffers();
        if (wasAborted) {
          this.emit({
            type: "turn_canceled",
            provider: this.provider,
            turnId,
            reason: toDiagnosticErrorMessage(error),
          });
          return;
        }
        this.emit({
          type: "turn_failed",
          provider: this.provider,
          turnId,
          error: toDiagnosticErrorMessage(error),
        });
      }
    })().then(() => this.releaseHeldSteers());
  }

  async steerTurn(
    prompt: AgentPromptInput,
    expectedTurnId: string,
    options?: AgentRunOptions,
  ): Promise<{ turnId: string }> {
    if (!this.activeTurnId || this.activeTurnId !== expectedTurnId) {
      throw new Error("Pi turn ended before steering was accepted");
    }
    const payload = convertPromptInput(prompt, { model: this.state.model });
    const clientMessageId = options?.clientMessageId ?? null;
    if (this.mustHoldSteer()) {
      this.heldSteers.push({ payload, clientMessageId });
      return { turnId: expectedTurnId };
    }
    await this.sendSteer(payload, clientMessageId);
    // Pi has the message now, even when the turn ended meanwhile: it runs it next, and the manager
    // knows its entry by the text. Failing here made the sender send it a second time.
    return { turnId: expectedTurnId };
  }

  private async sendSteer(payload: PiPromptPayload, clientMessageId: string | null): Promise<void> {
    const correlation = { clientMessageId, text: payload.text };
    this.pendingSteeringCorrelations.push(correlation);
    this.activeSteeringRequests += 1;
    try {
      const ack = await this.runtimeSession.steer(payload.text, payload.images);
      if (ack.agentInvoked === false) this.forgetSteeringCorrelation(correlation);
    } catch (error) {
      this.forgetSteeringCorrelation(correlation);
      throw error;
    } finally {
      this.activeSteeringRequests = Math.max(0, this.activeSteeringRequests - 1);
    }
  }

  private forgetSteeringCorrelation(correlation: { text: string }): void {
    const index = this.pendingSteeringCorrelations.findIndex((entry) => entry === correlation);
    if (index >= 0) this.pendingSteeringCorrelations.splice(index, 1);
  }

  /**
   * Pi refuses input during a manual /compact, and takes it during an automatic one. A message also
   * waits for the ones sent before it.
   */
  private mustHoldSteer(): boolean {
    return (
      this.isManuallyCompacting() ||
      this.deferredPromptWhileCompacting !== null ||
      this.heldSteers.length > 0 ||
      this.releasingHeldSteers
    );
  }

  private isManuallyCompacting(): boolean {
    return this.outOfBandCompactionEmit !== null || this.openCompaction?.trigger === "manual";
  }

  /** Passes the held messages on one by one, once Pi has the turn's own prompt. */
  private async releaseHeldSteers(): Promise<void> {
    if (this.releasingHeldSteers || this.turnPromptUnanswered) return;
    this.releasingHeldSteers = true;
    try {
      while (this.heldSteers.length > 0 && !this.isManuallyCompacting()) {
        const { payload, clientMessageId } = this.heldSteers.shift()!;
        try {
          await this.sendSteer(payload, clientMessageId);
        } catch (error) {
          this.reportUndeliveredMessage(payload.text, toDiagnosticErrorMessage(error));
        }
      }
    } finally {
      this.releasingHeldSteers = false;
    }
  }

  /** The sender was told the message is accepted, so its loss has to show in the conversation. */
  private reportUndeliveredMessage(text: string, reason: string): void {
    if (this.closed || this.runtimeExited) return;
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.currentTurnIdForEvent(),
      item: {
        type: "error",
        message: `Pi did not take the message "${text.slice(0, 80)}": ${reason}`,
      },
    });
  }

  /** The turn's prompt was a command that starts no run: the next held message becomes its prompt. */
  private promptWithNextHeldSteer(turnId: string): boolean {
    const held = this.heldSteers.shift();
    if (!held) return false;
    this.activeClientMessageId = held.clientMessageId;
    this.awaitingInitialUserMessage = true;
    this.activePromptText = held.payload.text;
    this.activeNoTurnPromptText = held.payload.text;
    const isCommand = this.parseSlashCommandInput(held.payload.text) !== null;
    this.sendTurnPrompt(turnId, held.payload, isCommand);
    return true;
  }

  private dropHeldPrompts(reason: string): void {
    this.deferredPromptWhileCompacting = null;
    this.dropHeldSteers(reason);
  }

  /** Call it while the turn is still active: the rows belong to it. */
  private dropHeldSteers(reason: string): void {
    for (const { payload } of this.heldSteers.splice(0)) {
      this.reportUndeliveredMessage(payload.text, `it was not delivered because ${reason}`);
    }
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    await this.requestEntryCapture("history");
    const history = await this.runtimeSession.getHistory();
    yield* streamPiHistory(this.provider, history.messages, history.userEntries);
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    await this.refreshState();
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      model: modelToId(this.state.model),
      thinkingOptionId: resolveThinkingOptionId(
        this.lastKnownThinkingOptionId,
        this.state.thinkingLevel,
      ),
      modeId: this.currentModeId,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return [];
  }

  async getCurrentMode(): Promise<string | null> {
    return this.currentModeId;
  }

  async setMode(_modeId: string): Promise<void | AgentProviderNotice> {
    throw new Error("Pi does not expose selectable modes");
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [...this.pendingExtensionUiRequests.values()];
  }

  async respondToPermission(requestId: string, response: AgentPermissionResponse): Promise<void> {
    const request = this.pendingExtensionUiRequests.get(requestId);
    if (!request) {
      throw new Error(`No pending permission request with id '${requestId}'`);
    }
    this.pendingExtensionUiRequests.delete(requestId);

    if (isCombinedAskUserPermission(request)) {
      const combined = buildCombinedAskUserSelectionResponse(request, response);
      this.pendingCombinedAskUserResponse = combined.pendingResponse;
      this.runtimeSession.respondToExtensionUiRequest(requestId, combined.uiResponse);
    } else {
      this.runtimeSession.respondToExtensionUiRequest(
        requestId,
        buildExtensionUiResponse(request, response),
      );
    }
    this.emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution: response,
      turnId: this.currentTurnIdForEvent(),
    });
  }

  getRuntimeProcessId(): number | null {
    return this.runtimeSession.processId ?? null;
  }

  describePersistence(): AgentPersistenceHandle | null {
    return {
      provider: this.provider,
      sessionId: this.state.sessionId,
      nativeHandle: this.state.sessionFile,
      metadata: {
        cwd: this.config.cwd,
        ...(this.config.model ? { model: this.config.model } : {}),
        ...(this.config.thinkingOptionId ? { thinkingOptionId: this.config.thinkingOptionId } : {}),
        ...(this.currentModeId ? { modeId: this.currentModeId } : {}),
      },
    };
  }

  async interrupt(): Promise<void> {
    const turnId = this.activeTurnId;
    if (turnId) {
      this.interruptingTurnId = turnId;
      this.lastInterruptedTurnId = turnId;
    }
    // Before the abort: Pi ends its compaction on it, which would send what waits here.
    const ownPrompt = this.deferredPromptWhileCompacting;
    if (ownPrompt) {
      this.reportUndeliveredMessage(
        ownPrompt.payload.text,
        "it was not delivered because the turn was stopped",
      );
    }
    this.dropHeldPrompts("the turn was stopped");
    try {
      await this.runtimeSession.abort();
    } catch (error) {
      if (this.interruptingTurnId === turnId) {
        this.interruptingTurnId = null;
      }
      if (this.interruptedTerminalError?.turnId === turnId) {
        const terminalError = this.interruptedTerminalError;
        this.interruptedTerminalError = null;
        this.dropHeldPrompts("the turn was stopped");
        this.activeTurnId = null;
        this.clearTurnInputCorrelations();
        this.clearPendingSettlement();
        this.activeTurnStarted = false;
        this.activeAssistantMessageId = null;
        this.clearNoTurnBuffers();
        this.emit({
          type: "turn_failed",
          provider: this.provider,
          turnId,
          error: terminalError.error,
        });
      }
      // Pi never had this turn's prompt, so nothing else would end it.
      if (ownPrompt) this.cancelInterruptedTurn(turnId);
      throw error;
    }
    this.cancelInterruptedTurn(turnId);
    if (this.interruptingTurnId === turnId) {
      this.interruptingTurnId = null;
    }
    if (this.interruptedTerminalError?.turnId === turnId) {
      this.interruptedTerminalError = null;
    }
  }

  private cancelInterruptedTurn(turnId: string | null): void {
    if (!turnId || this.activeTurnId !== turnId) return;
    this.dropHeldPrompts("the turn was stopped");
    this.activeTurnId = null;
    this.clearTurnInputCorrelations();
    this.clearPendingSettlement();
    this.activeTurnStarted = false;
    this.activeAssistantMessageId = null;
    this.clearNoTurnBuffers();
    this.emit({
      type: "turn_canceled",
      provider: this.provider,
      reason: "interrupted",
      turnId,
    });
  }

  async revertConversation(input: { messageId: string }): Promise<void> {
    if (this.activeTurnId) {
      throw new Error("Cannot rewind the Pi conversation while a turn is active");
    }
    await this.refreshState().catch(() => undefined);
    await this.requestEntryCapture("rewind");
    const targetEntry = this.treeUserEntriesById.get(input.messageId);
    if (!targetEntry) {
      throw new Error(`Pi rewind target ${input.messageId} was not found in captured tree entries`);
    }
    await revertPiConversation({
      messageId: input.messageId,
      navigator: {
        navigateTree: (treeEntryId) => this.runPiTreeExtensionCommand(treeEntryId),
      },
    });
    this.currentLeafOverrideId = targetEntry.parentId;
    this.activeToolCalls.clear();
  }

  private async runPiTreeExtensionCommand(targetId: string): Promise<unknown> {
    return await this.runExtensionCommand(PASEO_PI_TREE_EXTENSION_COMMAND, { targetId });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      await this.runtimeSession.close();
    } finally {
      this.terminalizeOpenCompaction("canceled", PI_INTERRUPTED_COMPACTION_ERROR);
      this.clearTurnInputCorrelations();
      this.clearPendingSettlement();
      this.rejectAllExtensionResults(new Error("Pi session closed"));
      this.cleanup?.();
    }
  }

  async listCommands(): Promise<AgentSlashCommand[]> {
    const commands = await this.runtimeSession.getCommands();
    this.rpcCommandNames = new Set(commands.map((command) => command.name));
    return mapPiSlashCommands(commands);
  }

  /**
   * Local fork (delta 109): the names Pi's RPC lists, so an unknown `/word` can be answered
   * without a round trip. Refreshed at start, on every autocomplete listing, and per process.
   */
  private refreshRpcCommandNames(): void {
    void (async () => {
      try {
        const commands = await this.runtimeSession.getCommands();
        this.rpcCommandNames = new Set(commands.map((command) => command.name));
      } catch (error) {
        this.logger?.debug({ err: error, agentId: this.agentId }, "Pi get_commands failed");
      }
    })();
  }

  tryHandleOutOfBand(
    prompt: AgentPromptInput,
  ): { run(ctx: AgentOutOfBandContext): Promise<void> } | null {
    if (typeof prompt !== "string") {
      return null;
    }
    const token = parseSlashCommandToken(prompt);
    if (!token) {
      return null;
    }
    const commandName = token.name.toLowerCase();
    if (commandName === "compact") {
      return {
        run: async ({ emit }) => {
          await this.executeCompactCommand(token.args, emit);
        },
      };
    }
    if (commandName === "autocompact") {
      return {
        run: async ({ emit }) => {
          await this.executeAutoCompactCommand(token.args, emit);
        },
      };
    }
    const rpcCommandNames = this.rpcCommandNames;
    // An extension, prompt template, or skill of that name runs in Pi as before, even when it
    // shadows a built-in name.
    if (rpcCommandNames?.has(token.name)) {
      return null;
    }
    const builtin = findPiBuiltinCommand(commandName);
    if (builtin) {
      return {
        run: async ({ emit, host }) => {
          // A Pi that died between turns is replaced first, as the next prompt would (delta 38).
          if (builtin.name !== "reload") await this.relaunchExitedRuntime();
          await runPiBuiltinCommand({
            name: builtin.name,
            ...(token.args ? { args: token.args } : {}),
            runtime: this.runtimeSession,
            host,
            cwd: this.config.cwd,
            rpcCommandNames: [...(this.rpcCommandNames ?? [])],
            say: (text) => this.emitCommandReply(emit, text),
          });
        },
      };
    }
    if (!rpcCommandNames) {
      // Not loaded yet: keep the old behavior for this prompt rather than guess.
      this.refreshRpcCommandNames();
      return null;
    }
    // Only a likely typo of a known command is stopped. Anything else goes on as before: the
    // Claude Code harness behind the Pi bridge answers its own commands (`/code-review`, `/loop`),
    // and `/tmp 봐줘` is text.
    const suggestions = suggestTypoCommands(token.name, [
      ...PI_BUILTIN_COMMANDS.map((command) => command.name),
      ...[...rpcCommandNames].filter((name) => !PI_INTERNAL_EXTENSION_COMMANDS.has(name)),
    ]);
    if (suggestions.length === 0) {
      return null;
    }
    return {
      run: async ({ emit }) => {
        this.emitCommandReply(emit, formatUnknownSlashCommand(token.name, suggestions));
      },
    };
  }

  private emitCommandReply(emit: (event: AgentStreamEvent) => void, text: string): void {
    emit({
      type: "timeline",
      provider: this.provider,
      item: { type: "assistant_message", text },
    });
  }

  async setModel(modelId: string | null): Promise<void> {
    const parsedReference = parseModelReference(modelId);
    if (!parsedReference) {
      return;
    }
    if (!parsedReference.provider) {
      throw new Error(`Pi model id must include a provider: ${modelId}`);
    }

    await this.resetCurrentFeaturesBeforeModelChange(
      `${parsedReference.provider}/${parsedReference.id}`,
    );
    const model = await this.runtimeSession.setModel(parsedReference.provider, parsedReference.id);
    this.state = {
      ...this.state,
      model,
    };
    this.config.model = `${model.provider}/${model.id}`;
    await this.initializeFeatures();
  }

  async setThinkingOption(thinkingOptionId: string | null): Promise<void> {
    const thinkingLevel =
      normalizePiThinkingOption(thinkingOptionId) ??
      resolvePiDefaultThinkingLevel(this.config.model, this.selectionPolicy);
    await this.runtimeSession.setThinkingLevel(thinkingLevel);
    this.lastKnownThinkingOptionId = thinkingLevel;
    this.config.thinkingOptionId = thinkingLevel;
    this.state = {
      ...this.state,
      thinkingLevel,
    };
  }

  async setFeature(featureId: string, value: unknown): Promise<void> {
    const feature = this.featureState.find((candidate) => candidate.id === featureId);
    if (!feature) {
      throw new Error(`Pi feature '${featureId}' is not available for the selected model`);
    }
    if (feature.type === "toggle" && typeof value !== "boolean") {
      throw new Error(`Pi feature '${featureId}' requires a boolean value`);
    }
    if (feature.type === "select" && typeof value !== "string" && value !== null) {
      throw new Error(`Pi feature '${featureId}' requires a string or null value`);
    }
    this.featureState = await this.requestFeatures({ featureId, value });
    this.config.featureValues = {
      ...this.config.featureValues,
      [featureId]: value,
    };
  }

  async askSideQuestion(question: string): Promise<AgentSideQuestionAnswer> {
    const result = PiSideQuestionResultSchema.parse(
      await this.runSideQuestionCommand({ action: "ask", question }),
    );
    if (!result.answer) {
      throw new Error("Pi returned no side-question answer");
    }
    return {
      text: result.answer.text,
      synthetic: result.answer.synthetic,
      model: result.answer.model ?? null,
    };
  }

  async clearSideQuestions(): Promise<void> {
    await this.runSideQuestionCommand({ action: "clear" });
  }

  private async runSideQuestionCommand(
    input: { action: "ask"; question: string } | { action: "clear" },
  ): Promise<unknown> {
    // Pi runs extension commands immediately, even while a turn is streaming.
    return await this.runExtensionCommand(
      PASEO_PI_SIDE_QUESTION_EXTENSION_COMMAND,
      input,
      PI_SIDE_QUESTION_TIMEOUT_MS,
    );
  }

  private async requestFeatures(update?: {
    featureId: string;
    value: unknown;
  }): Promise<AgentFeature[]> {
    const result = await this.runExtensionCommand(PASEO_PI_FEATURE_EXTENSION_COMMAND, {
      action: update ? "set" : "get",
      ...update,
    });
    return PiAgentFeaturesResultSchema.parse(result).features;
  }

  private emit(event: AgentStreamEvent): void {
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }

  private currentTurnIdForEvent(): string | undefined {
    return this.activeTurnId ?? undefined;
  }

  private ensureAutonomousTurn(): string {
    if (this.activeTurnId) {
      return this.activeTurnId;
    }

    const turnId = randomUUID();
    this.activeTurnId = turnId;
    this.lastInterruptedTurnId = null;
    this.activeClientMessageId = null;
    this.awaitingInitialUserMessage = false;
    this.pendingSteeringCorrelations.splice(0);
    this.activeSteeringRequests = 0;
    this.clearPendingSettlement();
    this.activeAssistantMessageId = null;
    this.activeTurnStarted = false;
    this.clearNoTurnBuffers();
    return turnId;
  }

  private async completeNoTurnPrompt(turnId: string): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    if (this.activeTurnId !== turnId || this.activeTurnStarted) {
      return;
    }
    if (this.turnPromptUnanswered) return;
    this.emitBufferedNoTurnOutputs(turnId);
    if (this.promptWithNextHeldSteer(turnId)) return;
    this.completeTurn(turnId, []);
  }

  private async completePromptIfHandledWithoutTurn(turnId: string): Promise<void> {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    let runtimeState: PiSessionState;
    try {
      runtimeState = await this.runtimeSession.getState();
    } catch (error) {
      if (this.activeTurnId === turnId && !this.activeTurnStarted) {
        throw error;
      }
      return;
    }
    this.state = runtimeState;

    if (this.activeTurnId !== turnId || this.activeTurnStarted || runtimeState.isStreaming) {
      return;
    }

    if (this.turnPromptUnanswered) return;
    this.emitBufferedNoTurnOutputs(turnId);
    if (this.promptWithNextHeldSteer(turnId)) return;
    this.completeTurn(turnId, []);
  }

  private clearTurnInputCorrelations(): void {
    this.activeClientMessageId = null;
    this.awaitingInitialUserMessage = false;
    this.pendingSteeringCorrelations.splice(0);
    this.activeSteeringRequests = 0;
  }

  private clearPendingSettlement(): void {
    if (this.settlementFallbackTimer) {
      clearTimeout(this.settlementFallbackTimer);
      this.settlementFallbackTimer = null;
    }
    this.pendingAgentEnd = null;
    this.settlementCompactionTurnId = null;
  }

  private cancelSettlementProbe(): void {
    if (!this.settlementFallbackTimer) return;
    clearTimeout(this.settlementFallbackTimer);
    this.settlementFallbackTimer = null;
  }

  private scheduleSettlementProbe(delayMs = PI_AGENT_SETTLEMENT_RECHECK_MS): void {
    const pending = this.pendingAgentEnd;
    if (!pending || this.activeTurnId !== pending.turnId || this.settlementFallbackTimer) {
      return;
    }
    this.settlementFallbackTimer = setTimeout(
      () => {
        this.settlementFallbackTimer = null;
        void this.probePendingSettlement(pending.turnId);
      },
      Math.max(0, delayMs),
    );
    this.settlementFallbackTimer.unref?.();
  }

  private async probePendingSettlement(turnId: string): Promise<void> {
    const pending = this.pendingAgentEnd;
    if (!pending || pending.turnId !== turnId || this.activeTurnId !== turnId) {
      return;
    }
    if (this.settlementCompactionTurnId === turnId || this.activeSteeringRequests > 0) {
      this.scheduleSettlementProbe();
      return;
    }

    let runtimeState: PiSessionState;
    try {
      runtimeState = await this.runtimeSession.getState();
    } catch {
      this.scheduleSettlementProbe();
      return;
    }
    this.state = runtimeState;

    const current = this.pendingAgentEnd;
    if (!current || current.turnId !== turnId || this.activeTurnId !== turnId) {
      return;
    }
    if (
      runtimeState.isStreaming ||
      runtimeState.isCompacting ||
      runtimeState.pendingMessageCount > 0
    ) {
      this.scheduleSettlementProbe();
      return;
    }

    const remainingQuiescenceMs = current.endedAt + PI_AGENT_SETTLEMENT_QUIESCENCE_MS - Date.now();
    if (remainingQuiescenceMs > 0) {
      this.scheduleSettlementProbe(remainingQuiescenceMs);
      return;
    }

    this.pendingAgentEnd = null;
    this.completeTurn(turnId, current.messages);
  }

  private handleAgentEnd(
    turnId: string | undefined,
    event: Extract<PiAgentSessionEvent, { type: "agent_end" }>,
  ): void {
    if (!turnId || this.activeTurnId !== turnId) return;
    this.pendingAgentEnd = {
      turnId,
      messages: event.messages ?? [],
      endedAt: Date.now(),
    };
    this.cancelSettlementProbe();
    this.scheduleSettlementProbe();
  }

  private handleAgentSettled(turnId: string | undefined): void {
    const pending = this.pendingAgentEnd;
    // agent_settled has no wire-level run id. Requiring the current run's
    // agent_end and an idle runtime prevents a delayed settled event from
    // closing a newer active run.
    if (!turnId || !pending || pending.turnId !== turnId || this.activeTurnId !== turnId) {
      return;
    }
    void this.completeAuthoritativeSettlement(turnId, pending);
  }

  private async completeAuthoritativeSettlement(
    turnId: string,
    expected: PiPendingAgentEnd,
  ): Promise<void> {
    let runtimeState: PiSessionState;
    try {
      runtimeState = await this.runtimeSession.getState();
    } catch {
      this.scheduleSettlementProbe();
      return;
    }
    this.state = runtimeState;

    if (
      this.activeTurnId !== turnId ||
      this.pendingAgentEnd !== expected ||
      this.activeSteeringRequests > 0 ||
      runtimeState.isStreaming ||
      runtimeState.isCompacting ||
      runtimeState.pendingMessageCount > 0
    ) {
      this.scheduleSettlementProbe();
      return;
    }

    const messages = expected.messages;
    this.clearPendingSettlement();
    this.completeTurn(turnId, messages);
  }

  private clearNoTurnBuffers(): void {
    this.activeNoTurnPromptText = null;
    this.activePromptRequestId = null;
    this.pendingPromptResults.clear();
    this.pendingNoTurnOutputs.splice(0, this.pendingNoTurnOutputs.length);
  }

  private emitBufferedNoTurnOutputs(turnId: string): void {
    const promptText = this.activeNoTurnPromptText;
    const outputs = this.pendingNoTurnOutputs.filter((output) => output.turnId === turnId);
    this.clearNoTurnBuffers();
    if (promptText) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "user_message",
          text: promptText,
          ...(this.activeClientMessageId ? { clientMessageId: this.activeClientMessageId } : {}),
        },
      });
      this.activeClientMessageId = null;
      this.awaitingInitialUserMessage = false;
    }
    for (const output of outputs) {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: output.message,
        },
      });
    }
  }

  private bufferNoTurnOutput(message: string): void {
    if (!this.activeTurnId || this.activeTurnStarted) {
      return;
    }
    this.pendingNoTurnOutputs.push({ turnId: this.activeTurnId, message });
  }

  private parseSlashCommandInput(text: string): PiSlashCommandInvocation | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/") || trimmed.length <= 1) {
      return null;
    }
    const withoutPrefix = trimmed.slice(1);
    const firstWhitespaceIdx = withoutPrefix.search(/\s/);
    const commandName =
      firstWhitespaceIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, firstWhitespaceIdx);
    if (!commandName || commandName.includes("/")) {
      return null;
    }
    const rawArgs =
      firstWhitespaceIdx === -1 ? "" : withoutPrefix.slice(firstWhitespaceIdx + 1).trim();
    return rawArgs.length > 0 ? { commandName, args: rawArgs } : { commandName };
  }

  private async executeCompactCommand(
    customInstructions: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    if (this.outOfBandCompactionEmit) {
      throw new Error("A Pi compact command is already running");
    }
    this.outOfBandCompactionEmit = emit;
    this.outOfBandCompactionStarted = false;
    this.outOfBandCompactionCompleted = false;
    try {
      // A Pi that died between turns is replaced first, as the next prompt would (delta 38).
      await this.relaunchExitedRuntime();
      await this.runtimeSession.compact(customInstructions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        this.outOfBandCompactionEmit === emit &&
        this.outOfBandCompactionStarted &&
        !this.outOfBandCompactionCompleted
      ) {
        this.openCompaction = null;
        this.emitCompactionTimeline({
          turnId: undefined,
          item: {
            type: "compaction",
            status: "completed",
            trigger: "manual",
            outcome: "failed",
            error: message,
          },
        });
      }
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to compact context: ${message}`,
        },
      });
    } finally {
      if (this.outOfBandCompactionEmit === emit && !this.outOfBandCompactionStarted) {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
      // A compaction that never reported an end still leaves Pi idle, so a
      // prompt parked behind it must not be stranded here.
      this.sendHeldPromptsAfterCompaction();
    }
  }

  private async executeAutoCompactCommand(
    mode: string | undefined,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<void> {
    let enabled = parseAutoCompactMode(mode);
    if (enabled === "unknown") {
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: "[Error] Usage: /autocompact [on|off|toggle]",
        },
      });
      return;
    }
    try {
      await this.relaunchExitedRuntime();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitCommandReply(emit, `[Error] Failed to set auto-compaction: ${message}`);
      return;
    }
    if (enabled === "toggle") {
      const state = await this.runtimeSession.getState();
      if (typeof state.autoCompactionEnabled !== "boolean") {
        emit({
          type: "timeline",
          provider: this.provider,
          item: {
            type: "assistant_message",
            text: "[Error] Auto-compaction state is unavailable. Use /autocompact on or /autocompact off.",
          },
        });
        return;
      }
      enabled = !state.autoCompactionEnabled;
    }

    try {
      await this.runtimeSession.setAutoCompaction(enabled);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `[Error] Failed to set auto-compaction: ${message}`,
        },
      });
      return;
    }
    this.state = {
      ...this.state,
      autoCompactionEnabled: enabled,
    };
    emit({
      type: "timeline",
      provider: this.provider,
      item: {
        type: "assistant_message",
        text: `Auto-compaction ${enabled ? "enabled" : "disabled"}.`,
      },
    });
  }

  private async requestEntryCapture(reason: string): Promise<void> {
    await this.runExtensionCommand(PASEO_PI_CAPTURE_EXTENSION_COMMAND, { reason });
  }

  private async runExtensionCommand(
    command: string,
    input: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const requestId = randomUUID();
    const resultPromise = this.waitForExtensionResult(requestId, timeoutMs);
    // Nothing awaits the result until Pi accepts the command. A dying Pi, a session
    // close, or the timeout can reject it before that, and an unhandled rejection
    // ends the whole daemon worker.
    resultPromise.catch(() => undefined);
    const payload = Buffer.from(JSON.stringify({ requestId, ...input })).toString("base64url");
    try {
      await this.runtimeSession.prompt(`/${command} ${payload}`);
      return await resultPromise;
    } catch (error) {
      const commandError = error instanceof Error ? error : new Error(String(error));
      this.rejectExtensionResult(requestId, commandError);
      throw commandError;
    }
  }

  private waitForExtensionResult(
    requestId: string,
    timeoutMs: number = this.extensionTimeoutMs,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingExtensionResults.delete(requestId);
        reject(new Error(`Pi extension result timed out for request ${requestId}`));
      }, timeoutMs);
      this.pendingExtensionResults.set(requestId, { resolve, reject, timer });
    });
  }

  private resolveExtensionResult(requestId: string, result: unknown): void {
    const pending = this.pendingExtensionResults.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingExtensionResults.delete(requestId);
    pending.resolve(result);
  }

  private rejectExtensionResult(requestId: string, error: Error): void {
    const pending = this.pendingExtensionResults.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingExtensionResults.delete(requestId);
    pending.reject(error);
  }

  private rejectAllExtensionResults(error: Error): void {
    for (const requestId of this.pendingExtensionResults.keys()) {
      this.rejectExtensionResult(requestId, error);
    }
  }

  private recordCapturedUserEntries(entries: PiCapturedEntry[]): void {
    this.treeUserEntriesById.clear();
    for (const entry of entries) {
      this.treeUserEntriesById.set(entry.id, entry);
    }
  }

  /**
   * Pair a delivered mid-turn entry with the steer that sent it. Pi also delivers
   * entries no client steered (a wait_for wake, an extension's follow-up), so a
   * plain FIFO shift gave such an entry the user's clientMessageId: the user's row
   * was acknowledged under the wake, the wake boundary vanished, and the user's own
   * entry arrived unidentified and was recorded again below the response.
   */
  private takeSteeringCorrelation(text: string): string | null {
    const queue = this.pendingSteeringCorrelations;
    const exact = queue.findIndex((correlation) => correlation.text === text);
    if (exact >= 0) {
      return queue.splice(exact, 1)[0]?.clientMessageId ?? null;
    }
    if (PI_WAIT_ENVELOPE_PATTERN.test(text)) {
      return null;
    }
    return queue.shift()?.clientMessageId ?? null;
  }

  /**
   * A wake (or another system notice) that started a run just before the turn's own prompt arrived.
   * It used to take the prompt's identity: its row vanished into the user's, and the user's entry,
   * then unknown, was recorded a second time below (2026-12-23).
   */
  private isForeignInitialEntry(text: string): boolean {
    const prompt = this.activePromptText;
    if (prompt === null || text === prompt || !PI_WAIT_ENVELOPE_PATTERN.test(text)) return false;
    return readPiWaitEnvelope(text) !== null || !PI_WAIT_ENVELOPE_PATTERN.test(prompt);
  }

  private handleSubmittedUserEntryMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, PASEO_PI_SUBMITTED_USER_ENTRY_MARKER);
    if (!payload) {
      return false;
    }
    const [entry] = parseCapturedEntries([payload.entry]);
    if (!entry) {
      return true;
    }
    const wake = readPiWaitEnvelope(entry.text);
    if (wake) {
      this.recordBackgroundWaits(wake.pending, {
        settled: wake.settledWaitIds,
        source: "wake",
      });
    }
    let clientMessageId: string | null;
    let steering = false;
    if (this.awaitingInitialUserMessage && !this.isForeignInitialEntry(entry.text)) {
      clientMessageId = this.activeClientMessageId;
      this.activeClientMessageId = null;
      this.awaitingInitialUserMessage = false;
    } else {
      clientMessageId = this.takeSteeringCorrelation(entry.text);
      steering = true;
    }
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.currentTurnIdForEvent(),
      item: {
        type: "user_message",
        text: entry.text,
        messageId: entry.id,
        ...(clientMessageId ? { clientMessageId } : {}),
        ...(steering ? { steering: true } : {}),
      },
    });
    return true;
  }

  private handleEntryCaptureMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, PASEO_PI_ENTRY_CAPTURE_MARKER);
    if (!payload) {
      return false;
    }
    this.recordCapturedUserEntries(parseCapturedEntries(payload.treeEntries));
    if (typeof payload.requestId === "string") {
      this.resolveExtensionResult(payload.requestId, undefined);
    }
    return true;
  }

  private handleCommandResultMarker(message: string): boolean {
    const payload = parseExtensionMarkerPayload(message, PASEO_PI_COMMAND_RESULT_MARKER);
    if (!payload) {
      return false;
    }
    if (typeof payload.requestId !== "string") {
      return true;
    }
    if (payload.ok === true) {
      this.resolveExtensionResult(payload.requestId, payload.result);
      return true;
    }
    const error = typeof payload.error === "string" ? payload.error : "Pi extension command failed";
    this.rejectExtensionResult(payload.requestId, new Error(error));
    return true;
  }

  private handleExtensionUiRequest(
    event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  ): void {
    if (isWaitStatusRequest(event)) {
      this.handleWaitStatus(event.statusText);
      return;
    }
    const message = optionalString(event.message);
    if (event.method === "notify" && message) {
      if (
        this.handleSubmittedUserEntryMarker(message) ||
        this.handleEntryCaptureMarker(message) ||
        this.handleCommandResultMarker(message)
      ) {
        return;
      }
      this.bufferNoTurnOutput(message);
    }

    if (this.respondToCombinedAskUserFollowUp(event)) {
      return;
    }

    const shouldCombineOptionalComment =
      event.method === "select" &&
      this.activeAskUserDialog?.allowComment === true &&
      this.activeAskUserDialog.allowMultiple === false;
    const request = mapExtensionUiRequestToPermission(event, {
      provider: this.provider,
      label: "Pi",
      combineOptionalComment: shouldCombineOptionalComment,
      allowFreeform: this.activeAskUserDialog?.allowFreeform,
    });
    if (!request) {
      return;
    }

    this.pendingExtensionUiRequests.set(request.id, request);
    this.emit({
      type: "permission_requested",
      provider: this.provider,
      request,
      turnId: this.currentTurnIdForEvent(),
    });
  }

  /**
   * Pi settled a dialog on its own: the extension's AbortSignal fired or the dialog timed out
   * (for example a login code prompt that the browser callback made unnecessary). Stock Pi RPC
   * mode resolves such a dialog silently, so the request stayed pending here and its card stayed
   * on screen. The pi-local runtime patch emits `extension_ui_dismissed`; close the card.
   */
  private handleExtensionUiDismissed(requestId: string | undefined): void {
    if (!requestId || !this.pendingExtensionUiRequests.delete(requestId)) {
      return;
    }
    this.emit({
      type: "permission_resolved",
      provider: this.provider,
      requestId,
      resolution: { behavior: "deny", message: "Dismissed by Pi" },
      turnId: this.currentTurnIdForEvent(),
    });
  }

  private respondToCombinedAskUserFollowUp(
    event: Extract<PiRuntimeEvent, { type: "extension_ui_request" }>,
  ): boolean {
    const pending = this.pendingCombinedAskUserResponse;
    if (!pending || event.method !== "input") {
      return false;
    }

    const placeholder = optionalString(event.placeholder);
    if (pending.freeform !== null && !isOptionalInputPlaceholder(placeholder)) {
      this.pendingCombinedAskUserResponse = {
        ...pending,
        freeform: null,
      };
      this.runtimeSession.respondToExtensionUiRequest(event.id, { value: pending.freeform });
      return true;
    }

    if (isOptionalInputPlaceholder(placeholder)) {
      this.pendingCombinedAskUserResponse = null;
      this.runtimeSession.respondToExtensionUiRequest(event.id, { value: pending.comment });
      return true;
    }

    return false;
  }

  private handleCommandOutput(textValue: unknown): void {
    if (!this.activeTurnId) {
      return;
    }
    const text = stripAnsi(optionalString(textValue) ?? "").trim();
    if (!text) {
      return;
    }
    if (!this.activeTurnStarted) {
      this.bufferNoTurnOutput(text);
      return;
    }
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.currentTurnIdForEvent(),
      item: { type: "assistant_message", text },
    });
  }

  private handleRuntimeEvent(event: PiRuntimeEvent): void {
    if (isExtensionUiRequestEvent(event)) {
      this.handleExtensionUiRequest(event);
      return;
    }
    if (event.type === "extension_ui_dismissed") {
      this.handleExtensionUiDismissed(optionalString("id" in event ? event.id : undefined));
      return;
    }
    if (isProcessExitEvent(event)) {
      this.handleProcessExit(event.error);
      return;
    }
    if (event.type === "command_output") {
      this.handleCommandOutput(event.text);
      return;
    }
    if (event.type === "prompt_result") {
      const requestId = optionalString("id" in event ? event.id : undefined);
      const agentInvoked =
        "agentInvoked" in event && typeof event.agentInvoked === "boolean"
          ? event.agentInvoked
          : undefined;
      if (requestId && agentInvoked !== undefined) {
        if (
          requestId === this.activePromptRequestId &&
          agentInvoked === false &&
          this.activeTurnId
        ) {
          void this.completeNoTurnPrompt(this.activeTurnId);
        } else if (this.activePromptRequestId === null) {
          this.pendingPromptResults.set(requestId, agentInvoked);
        }
      }
      return;
    }
    if (isPiAgentSessionEvent(event)) {
      this.handleSessionEvent(event);
      return;
    }
  }

  private attachRuntime(runtime: PiRuntimeSession): void {
    this.detachRuntimeEvents?.();
    this.runtimeSession = runtime;
    this.detachRuntimeEvents = runtime.onEvent((event) => {
      // A replaced process can still flush a last frame; only the current one drives the session.
      if (this.runtimeSession !== runtime) return;
      this.handleRuntimeEvent(event);
    });
  }

  private async relaunchExitedRuntime(): Promise<void> {
    const relaunch = this.relaunchRuntime;
    if (!this.runtimeExited || !relaunch || this.closed) {
      return;
    }
    this.runtimeRelaunch ??= this.performRuntimeRelaunch(relaunch).finally(() => {
      this.runtimeRelaunch = null;
    });
    await this.runtimeRelaunch;
  }

  private async performRuntimeRelaunch(
    relaunch: (input: PiRuntimeRelaunchInput) => Promise<PiRuntimeSession>,
  ): Promise<void> {
    const sessionFile = this.state.sessionFile;
    if (!sessionFile) {
      return;
    }
    const runtime = await relaunch({
      sessionFile,
      ...(this.config.model ? { model: this.config.model } : {}),
      ...(this.lastKnownThinkingOptionId
        ? { thinkingOptionId: this.lastKnownThinkingOptionId }
        : {}),
    });
    if (this.closed) {
      await runtime.close().catch(() => undefined);
      throw new Error("Pi session closed");
    }
    const exited = this.runtimeSession;
    this.attachRuntime(runtime);
    this.runtimeExited = false;
    this.refreshRpcCommandNames();
    void exited.close().catch(() => undefined);
    this.state = await runtime.getState();
    // Feature toggles such as fast mode live in the Pi process; reapply the configured values.
    await this.initializeFeatures();
    this.logger?.info(
      { agentId: this.agentId, sessionId: this.state.sessionId },
      "Pi runtime relaunched after an unexpected exit",
    );
  }

  private handleProcessExit(error: string): void {
    this.dropHeldPrompts(
      this.interruptingTurnId ? "the turn was stopped" : "Pi stopped unexpectedly",
    );
    this.rejectAllExtensionResults(new Error(error));
    this.reportedWaitProgress = null;
    if (this.closed) {
      // close() ends the process on purpose (archive, reload, idle unload, daemon shutdown).
      this.clearBackgroundWaits();
      this.logger?.debug({ agentId: this.agentId }, "Pi runtime exited after close");
      return;
    }
    this.runtimeExited = true;
    if (!this.activeTurnId) {
      this.reportRuntimeExitBetweenTurns(error);
      return;
    }
    // wait_for waits die with the Pi process, so nothing will wake the agent.
    const lostWaits = this.takeLostBackgroundWaits();
    const lostDuringTurn = lostWaits
      ? { lostBackgroundWaits: { ...lostWaits, duringTurn: true } }
      : {};
    const turnId = this.activeTurnId;
    this.terminalizeOpenCompaction("failed", error);
    this.activeTurnId = null;
    this.clearTurnInputCorrelations();
    this.clearPendingSettlement();
    this.activeTurnStarted = false;
    this.clearNoTurnBuffers();
    if (this.interruptingTurnId === turnId) {
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        turnId,
        reason: "interrupted",
        ...lostDuringTurn,
      });
      return;
    }
    this.emit({
      type: "turn_failed",
      provider: this.provider,
      turnId,
      error,
      ...lostDuringTurn,
    });
  }

  /** The waits that die with the process, cleared here; null when none was pending. */
  private takeLostBackgroundWaits(): LostBackgroundWaitsReport | null {
    const { pending } = this.backgroundWaitState;
    const labels = [...this.pendingWaitDescriptions.values()].filter((label) => label.length > 0);
    this.clearBackgroundWaits();
    return pending > 0 ? { pending, labels } : null;
  }

  // Nothing else observes a death between turns: the agent would stay idle, and the wait_for
  // wakes that were going to continue its work died with the process.
  private reportRuntimeExitBetweenTurns(error: string): void {
    const lostWaits = this.takeLostBackgroundWaits();
    this.logger?.warn(
      {
        agentId: this.agentId,
        sessionId: this.state.sessionId,
        pendingBackgroundWaits: lostWaits?.pending ?? 0,
        error,
      },
      "Pi runtime exited between turns",
    );
    const [summary = "", ...stderr] = error.trim().split("\n");
    const diagnostic = stderr.join("\n").trim();
    const code = summary.match(/\bcode\s+(\d+)\b/i)?.[1];
    const sentences = [`Pi stopped unexpectedly (${describePiExit(summary)}).`];
    if (lostWaits) {
      const { labels } = lostWaits;
      const labelList = labels.length > 0 ? ` (${labels.join(", ")})` : "";
      sentences.push(
        `${lostWaits.pending} background wait(s) it was holding were lost${labelList}; Daseo is prompting the agent to re-check and continue.`,
      );
    }
    this.emit({
      type: "turn_failed",
      provider: this.provider,
      error: sentences.join(" "),
      ...(code ? { code } : {}),
      ...(diagnostic ? { diagnostic } : {}),
      ...(lostWaits ? { lostBackgroundWaits: lostWaits } : {}),
    });
  }

  private handleSessionEvent(event: PiAgentSessionEvent): void {
    let turnId = this.currentTurnIdForEvent();

    switch (event.type) {
      case "agent_start":
        turnId = this.ensureAutonomousTurn();
        this.activeTurnStarted = true;
        this.cancelSettlementProbe();
        this.clearNoTurnBuffers();
        this.emit({
          type: "thread_started",
          provider: this.provider,
          sessionId: this.state.sessionId,
        });
        return;
      case "turn_start":
        turnId = this.ensureAutonomousTurn();
        this.activeTurnStarted = true;
        this.cancelSettlementProbe();
        this.clearNoTurnBuffers();
        this.emit({
          type: "turn_started",
          provider: this.provider,
          turnId,
        });
        return;
      case "message_start":
        this.handleMessageStart(event);
        return;
      case "message_end":
        this.handleMessageEnd(event, turnId);
        return;
      case "message_update":
        this.handleMessageUpdate(event, turnId);
        return;
      case "tool_execution_start": {
        const toolCall = parseToolArgs(event.toolName, event.args);
        this.activeToolCalls.set(event.toolCallId, toolCall);
        this.activeAskUserDialog = readActiveAskUserDialog(event.toolName, event.args);
        this.emitToolCallEvent(event.toolCallId, toolCall, "running", null, null);
        return;
      }
      case "tool_execution_update": {
        const toolCall = this.activeToolCalls.get(event.toolCallId);
        if (!toolCall) {
          return;
        }

        const partialResult = parseToolResult(event.partialResult);
        this.emitToolCallEvent(event.toolCallId, toolCall, "running", partialResult, null);
        return;
      }
      case "tool_execution_end": {
        this.handleToolExecutionEnd(event);
        return;
      }
      case "compaction_start":
        this.handleCompactionStart(event, turnId);
        return;
      case "compaction_end":
        this.handleCompactionEnd(event, turnId);
        return;
      case "agent_end":
        this.handleAgentEnd(turnId, event);
        return;
      case "agent_settled":
        this.handleAgentSettled(turnId);
        return;
      case "queue_update":
        return;
      default:
        return;
    }
  }

  private handleToolExecutionEnd(
    event: Extract<PiAgentSessionEvent, { type: "tool_execution_end" }>,
  ): void {
    const toolCall =
      this.activeToolCalls.get(event.toolCallId) ?? parseToolArgs(event.toolName, null);
    this.activeToolCalls.delete(event.toolCallId);

    if (event.toolName === "ask_user") {
      this.activeAskUserDialog = null;
      this.pendingCombinedAskUserResponse = null;
    }

    const waitSignal = readPiWaitToolSignal(event.toolName, event.result, event.isError);
    if (waitSignal) {
      this.recordBackgroundWaits(waitSignal.pending, {
        registered: waitSignal.registered,
        settled: waitSignal.cancelled,
      });
    }

    const result = parseToolResult(event.result);
    const error = event.isError ? event.result : null;
    const status = event.isError ? "failed" : "completed";
    this.emitToolCallEvent(event.toolCallId, toolCall, status, result, error);
    this.emitTodoSnapshot(event);
  }

  /** Daseo delta 95: an rpiv-todo call becomes the session's task list (the composer status line). */
  private emitTodoSnapshot(
    event: Extract<PiAgentSessionEvent, { type: "tool_execution_end" }>,
  ): void {
    const item = mapPiTodoToolResult({
      toolName: event.toolName,
      details: readPiResultDetails(event.result),
      isError: Boolean(event.isError),
    });
    if (!item || !this.todoSnapshots.accept(item)) {
      return;
    }
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.currentTurnIdForEvent(),
      item,
    });
  }

  private handleCompactionStart(
    event: Extract<PiAgentSessionEvent, { type: "compaction_start" }>,
    turnId: string | undefined,
  ): void {
    // Auto-compaction runs between agent_end and a continuation. Mark it as
    // active before emitting UI state so even legacy fallback cannot settle.
    if (turnId) {
      this.settlementCompactionTurnId = turnId;
      this.cancelSettlementProbe();
    }
    // Pi can start a second compaction after a first one was interrupted without
    // reporting its end. Close the stale row before opening a new one.
    this.terminalizeOpenCompaction("canceled", PI_INTERRUPTED_COMPACTION_ERROR);
    const trigger = event.reason === "manual" ? "manual" : "auto";
    this.openCompaction = { turnId, trigger };
    this.emitCompactionTimeline({
      turnId,
      item: { type: "compaction", status: "loading", trigger },
    });
  }

  private handleCompactionEnd(
    event: Extract<PiAgentSessionEvent, { type: "compaction_end" }>,
    turnId: string | undefined,
  ): void {
    const open = this.openCompaction;
    this.openCompaction = null;
    const failure = readPiCompactionFailure(event);
    this.emitCompactionTimeline({
      turnId,
      item: {
        type: "compaction",
        status: "completed",
        trigger: event.reason === "manual" ? "manual" : (open?.trigger ?? "auto"),
        ...failure,
      },
    });
    if (turnId && this.settlementCompactionTurnId === turnId) {
      this.settlementCompactionTurnId = null;
      this.scheduleSettlementProbe();
    }
    this.sendHeldPromptsAfterCompaction();
  }

  /**
   * Close an open compaction row without a matching `compaction_end`. Pi stops
   * reporting one when its process dies or a turn ends around it, and a row left
   * in `loading` renders as a spinner that outlives the work forever.
   */
  private terminalizeOpenCompaction(outcome: "failed" | "canceled", error: string): void {
    const open = this.openCompaction;
    if (!open) return;
    this.openCompaction = null;
    this.emitCompactionTimeline({
      turnId: open.turnId,
      item: {
        type: "compaction",
        status: "completed",
        trigger: open.trigger,
        outcome,
        error,
      },
    });
  }

  private emitCompactionTimeline(input: {
    turnId: string | undefined;
    item: Extract<AgentStreamEvent, { type: "timeline" }>["item"];
  }): void {
    const emitOutOfBand = this.outOfBandCompactionEmit;
    if (emitOutOfBand && input.item.type === "compaction") {
      if (input.item.status === "loading") {
        this.outOfBandCompactionStarted = true;
      }
      if (input.item.status === "completed") {
        this.outOfBandCompactionCompleted = true;
      }
    }
    const event: AgentStreamEvent = {
      type: "timeline",
      provider: this.provider,
      ...(emitOutOfBand ? {} : { turnId: input.turnId }),
      item: input.item,
    };
    if (emitOutOfBand) {
      emitOutOfBand(event);
      if (input.item.type === "compaction" && input.item.status === "completed") {
        this.outOfBandCompactionEmit = null;
        this.outOfBandCompactionStarted = false;
        this.outOfBandCompactionCompleted = false;
      }
      return;
    }
    this.emit(event);
  }

  private handleMessageUpdate(
    event: Extract<PiAgentSessionEvent, { type: "message_update" }>,
    turnId: string | undefined,
  ): void {
    if (event.message && event.message.role !== "assistant") {
      return;
    }
    if (event.assistantMessageEvent.type === "text_delta") {
      // Pi-compatible runtimes may emit updates without a preceding message_start.
      this.activeAssistantMessageId ??= event.message?.responseId || randomUUID();
      const phase =
        event.message?.role === "assistant" ? getPiAssistantMessagePhase(event.message) : undefined;
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "assistant_message",
          text: event.assistantMessageEvent.delta ?? "",
          messageId: this.activeAssistantMessageId,
          ...(phase ? { phase } : {}),
        },
      });
      return;
    }
    if (event.assistantMessageEvent.type === "thinking_delta") {
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: {
          type: "reasoning",
          text: event.assistantMessageEvent.delta ?? "",
        },
      });
    }
  }

  private handleMessageStart(event: Extract<PiAgentSessionEvent, { type: "message_start" }>): void {
    if (event.message.role === "assistant") {
      this.activeAssistantMessageId = event.message.responseId || null;
    }
  }

  private handleMessageEnd(
    event: Extract<PiAgentSessionEvent, { type: "message_end" }>,
    turnId: string | undefined,
  ): void {
    if (event.message.role === "assistant") {
      const messageId = event.message.responseId || this.activeAssistantMessageId;
      // Signature phases are finalized at text_end/message_end, and the
      // stop-reason fallback is only meaningful on the completed message (see
      // getPiStopReasonPhase), so both are resolved here rather than per delta.
      const phase = getPiAssistantMessageEndPhase(event.message);
      if (messageId && phase) {
        // Emit a metadata-only update so streamed text receives the same phase
        // as replayed history.
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text: "", messageId, phase },
        });
      }
      this.activeAssistantMessageId = null;
      return;
    }
    if (event.message.role === "custom") {
      // Pi hides display:false extension messages (model-only steering such as the
      // reply-language guard); the timeline and finish notices must not show them either.
      if (event.message.display === false) return;
      const text = getUserMessageText(event.message.content);
      if (text) {
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId,
          item: { type: "assistant_message", text, phase: "commentary" },
        });
      }
      // Completion is correlated by the prompt acknowledgement/no-turn probe.
      // A custom message alone may be an unrelated background notification and
      // therefore can never authoritatively close a user prompt.
      return;
    }
  }

  private emitToolCallEvent(
    toolCallId: string,
    toolCall: PiTrackedToolCall,
    status: "running" | "completed" | "failed",
    result: PiToolResult,
    error: unknown,
  ): boolean {
    const turnId = this.currentTurnIdForEvent();
    const detail = this.mapToolDetail(toolCallId, toolCall, result);
    if (!detail) {
      return false;
    }
    const baseItem = {
      type: "tool_call" as const,
      callId: toolCallId,
      name: resolveToolCallName(toolCall, result),
      detail,
    };
    const item =
      status === "failed" ? { ...baseItem, status, error } : { ...baseItem, status, error: null };
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId,
      item,
    });
    return true;
  }

  private mapToolDetail(
    _toolCallId: string,
    toolCall: PiTrackedToolCall,
    result: PiToolResult,
  ): ToolCallDetail | null {
    return mapToolDetail(toolCall, result);
  }

  private completeTurn(turnId: string, messages: PiAgentMessage[]): void {
    if (this.activeTurnId !== turnId) {
      return;
    }
    const wasAborted = isPiAbortedTerminalResponse(messages);
    if (this.interruptingTurnId === turnId && wasAborted) {
      this.interruptedTerminalError = {
        turnId,
        error: latestPiErrorMessage(messages) ?? "Pi turn failed",
      };
      return;
    }
    if (wasAborted && turnId === this.lastInterruptedTurnId) {
      this.lastInterruptedTurnId = null;
      return;
    }
    this.terminalizeOpenCompaction("canceled", PI_INTERRUPTED_COMPACTION_ERROR);
    this.activeTurnId = null;
    this.deferredPromptWhileCompacting = null;
    this.clearTurnInputCorrelations();
    this.clearPendingSettlement();
    this.activeAssistantMessageId = null;
    this.activeTurnStarted = false;
    this.clearNoTurnBuffers();
    if (wasAborted) {
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        turnId,
        reason: "aborted",
      });
      return;
    }
    const errorMessage = latestPiErrorMessage(messages);
    if (typeof errorMessage === "string" && errorMessage.length > 0) {
      this.emit({
        type: "turn_failed",
        provider: this.provider,
        turnId,
        error: errorMessage,
      });
      return;
    }
    this.emit({
      type: "turn_completed",
      provider: this.provider,
      turnId,
    });
    void this.refreshAfterTurn(turnId);
  }

  private async refreshState(): Promise<void> {
    this.state = await this.runtimeSession.getState();
  }

  private async refreshAfterTurn(turnId: string | undefined): Promise<void> {
    await this.refreshState().catch(() => undefined);
    const usage = await this.runtimeSession
      .getSessionStats()
      .then((stats) => {
        return toAgentUsage(stats);
      })
      .catch(() => undefined);
    if (usage) {
      this.emit({
        type: "usage_updated",
        provider: this.provider,
        turnId,
        usage,
      });
    }
  }
}

export class PiRpcAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags;

  private readonly logger: Logger;
  private readonly runtimeSettings?: ProviderRuntimeSettings;
  private readonly providerParams: PiProviderParams;
  private readonly selectionPolicy?: AgentProviderSelectionPolicy;
  private readonly runtime: PiRuntime;
  private readonly catalogScopeProjectionFactory: () => PiCatalogScopeProjection | null;
  private mcpAdapterDetection: Promise<boolean> | null = null;
  private knownAvailableUntil = 0;

  constructor(options: PiRpcAgentClientOptions) {
    this.provider = PI_PROVIDER;
    this.capabilities = capabilitiesForClient();
    this.logger = options.logger;
    this.runtimeSettings = options.runtimeSettings;
    this.providerParams = PiProviderParamsSchema.parse(options.providerParams ?? {});
    this.selectionPolicy = options.selectionPolicy;
    this.runtime =
      options.runtime ??
      createRuntime(options.logger, options.runtimeSettings, this.providerParams.rpcTimeoutMs);
    this.catalogScopeProjectionFactory =
      options.catalogScopeProjectionFactory ?? createPiCatalogScopeProjection;
  }

  // The original launch (cwd, env, MCP config, Paseo extension) resumed on the session file with
  // the model and thinking level the session holds now.
  private relaunchRuntime(
    startInput: PiStartSessionInput,
    relaunch: PiRuntimeRelaunchInput,
  ): Promise<PiRuntimeSession> {
    return this.runtime.startSession({
      ...startInput,
      session: relaunch.sessionFile,
      model: relaunch.model ?? startInput.model,
      thinkingOptionId: relaunch.thinkingOptionId ?? startInput.thinkingOptionId,
    });
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const mcpEnv = {
      ...this.runtimeSettings?.env,
      ...launchContext?.env,
    };
    const paseoExtension = createPiPaseoExtensionFile(
      composeSystemPromptParts(config.systemPrompt, config.daemonAppendSystemPrompt),
    );
    const requestedStart: PiStartSessionInput = {
      cwd: config.cwd,
      model: config.model,
      thinkingOptionId:
        normalizePiThinkingOption(config.thinkingOptionId) ??
        resolvePiDefaultThinkingLevel(config.model, this.selectionPolicy),
      noSession: config.internal === true,
      env: launchContext?.env,
      extensionPaths: [paseoExtension.path],
    };
    const started = await this.startWithMcp(requestedStart, config.mcpServers, mcpEnv).catch(
      (error) => {
        paseoExtension.cleanup();
        throw error;
      },
    );
    const { runtimeSession, startInput, mcpConfig } = started;
    try {
      const session = new PiRpcAgentSession({
        runtimeSession,
        config,
        initialState: started.initialState,
        capabilities: capabilitiesForSession(mcpConfig !== null),
        cleanup: combineCleanup([mcpConfig?.cleanup, paseoExtension.cleanup]),
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        selectionPolicy: this.selectionPolicy,
        logger: this.logger,
        agentId: launchContext?.agentId,
        ...(config.internal === true
          ? {}
          : { relaunchRuntime: (relaunch) => this.relaunchRuntime(startInput, relaunch) }),
      });
      await session.initializeFeatures();
      return session;
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      mcpConfig?.cleanup();
      paseoExtension.cleanup();
      throw error;
    }
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const sessionFile = handle.nativeHandle;
    if (!sessionFile) {
      throw new Error("Pi resume requires a native session file handle");
    }

    const persistenceMetadata = parsePersistenceMetadata(handle.metadata);
    const resumeConfig = buildResumeConfig(persistenceMetadata, overrides, this.provider);

    const mcpEnv = {
      ...this.runtimeSettings?.env,
      ...launchContext?.env,
    };
    const paseoExtension = createPiPaseoExtensionFile(
      composeSystemPromptParts(
        resumeConfig.config.systemPrompt,
        resumeConfig.config.daemonAppendSystemPrompt,
      ),
    );
    const requestedStart = buildResumeStartInput({
      resumeConfig,
      sessionFile,
      launchContext,
      paseoExtension,
    });
    const started = await this.startWithMcp(
      requestedStart,
      resumeConfig.config.mcpServers,
      mcpEnv,
    ).catch((error) => {
      paseoExtension.cleanup();
      throw error;
    });
    const { runtimeSession, startInput, mcpConfig } = started;
    try {
      const session = new PiRpcAgentSession({
        runtimeSession,
        config: resumeConfig.config,
        initialState: started.initialState,
        capabilities: capabilitiesForSession(mcpConfig !== null),
        cleanup: combineCleanup([mcpConfig?.cleanup, paseoExtension.cleanup]),
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        selectionPolicy: this.selectionPolicy,
        logger: this.logger,
        agentId: launchContext?.agentId,
        relaunchRuntime: (relaunch) => this.relaunchRuntime(startInput, relaunch),
      });
      await session.initializeFeatures();
      return session;
    } catch (error) {
      await runtimeSession.close().catch(() => undefined);
      mcpConfig?.cleanup();
      paseoExtension.cleanup();
      throw error;
    }
  }

  async fetchCatalog(
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ): Promise<ProviderCatalog> {
    const catalogScopeProjection = this.catalogScopeProjectionFactory();
    let runtimeSession: PiRuntimeSession | undefined;
    let closePromise: Promise<void> | undefined;
    const closeSession = () => {
      if (!runtimeSession) return Promise.resolve();
      closePromise ??= runtimeSession.close();
      return closePromise;
    };
    const handleAbort = () => void closeSession().catch(() => undefined);
    context?.signal.addEventListener("abort", handleAbort, { once: true });
    try {
      await runProviderRefreshActivity(context, "runtime.start", async () => {
        runtimeSession = await this.runtime.startSession({
          cwd: options.scope === "global" ? homedir() : options.cwd,
          noSession: true,
          signal: context?.signal,
          extensionPaths: catalogScopeProjection ? [catalogScopeProjection.path] : undefined,
        });
        if (context?.signal.aborted) await closeSession();
      });
      if (!runtimeSession) throw new Error("Pi catalog runtime did not start");
      const catalogSession = runtimeSession;
      const [availableModels, state] = await Promise.all([
        runProviderRefreshActivity(context, "get_available_models", () =>
          catalogSession.getAvailableModels(null),
        ),
        catalogSession.getState(),
      ]);
      const models = projectPiScopedCatalog({
        models: availableModels,
        scopedModels: catalogScopeProjection?.read() ?? [],
        activeModel: state.model ?? null,
        activeThinkingLevel: normalizePiThinkingOption(state.thinkingLevel) ?? undefined,
        selectionPolicy: this.selectionPolicy,
      });
      return { models, modes: [] };
    } finally {
      context?.signal.removeEventListener("abort", handleAbort);
      await closeSession();
      catalogScopeProjection?.cleanup();
    }
  }

  async listFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    if (!config.model) return [];

    const paseoExtension = createPiPaseoExtensionFile();
    let runtimeSession: PiRuntimeSession;
    try {
      runtimeSession = await this.runtime.startSession({
        cwd: config.cwd,
        model: config.model,
        thinkingOptionId:
          normalizePiThinkingOption(config.thinkingOptionId) ??
          resolvePiDefaultThinkingLevel(config.model, this.selectionPolicy),
        noSession: true,
        extensionPaths: [paseoExtension.path],
      });
    } catch (error) {
      paseoExtension.cleanup();
      throw error;
    }

    let session: PiRpcAgentSession | undefined;
    try {
      session = new PiRpcAgentSession({
        runtimeSession,
        config,
        initialState: await runtimeSession.getState(),
        capabilities: capabilitiesForSession(false),
        cleanup: paseoExtension.cleanup,
        extensionTimeoutMs: this.providerParams.extensionTimeoutMs,
        selectionPolicy: this.selectionPolicy,
      });
      await session.initializeFeatures();
      return session.features;
    } finally {
      if (session) {
        await session.close();
      } else {
        await runtimeSession.close().catch(() => undefined);
        paseoExtension.cleanup();
      }
    }
  }

  async listImportableSessions(
    options?: ListImportableSessionsOptions,
  ): Promise<ImportableProviderSession[]> {
    return await listPiImportableSessions({
      ...options,
      sessionDir: this.providerParams.sessionDir,
      runtimeSettings: this.runtimeSettings,
    });
  }

  async importSession(input: ImportProviderSessionInput, context: ImportProviderSessionContext) {
    const importConfig = await readPiImportSessionConfig(input.providerHandleId);
    return importSessionFromPersistence({
      provider: this.provider,
      request: input,
      context,
      resumeSession: this.resumeSession.bind(this),
      config: importConfig,
    });
  }

  async isAvailable(): Promise<boolean> {
    if (Date.now() < this.knownAvailableUntil) {
      return true;
    }
    try {
      const launch = await this.resolvePiLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      if (availability.available) {
        this.knownAvailableUntil = Date.now() + PI_AVAILABILITY_MEMORY_MS;
      }
      return availability.available;
    } catch {
      return false;
    }
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    try {
      const launch = await this.resolvePiLaunch();
      const availability = await checkProviderLaunchAvailable(launch);
      const authConfigPath = join(homedir(), ".pi", "agent", "auth.json");

      return {
        diagnostic: formatProviderDiagnostic("Pi", [
          ...(await buildCommandResolutionDiagnosticRows(launch, {
            knownBinaryNames: [launch.command],
          })),
          ...(await buildBinaryDiagnosticRows(launch, availability)),
          {
            label: "Auth config (~/.pi/agent/auth.json)",
            value: existsSync(authConfigPath) ? "found" : "not found",
          },
        ]),
      };
    } catch (error) {
      this.logger.debug({ err: error }, "Pi diagnostic lookup failed");
      return {
        diagnostic: formatProviderDiagnosticError("Pi", error),
      };
    }
  }

  /**
   * Starts Pi and waits for its first answer. Pi without pi-mcp-adapter refuses
   * `--mcp-config` and exits, so a remembered adapter that has since been removed
   * shows up as an exit before that answer. Only then is the adapter looked up again,
   * and Pi started without the config if it is gone. Every other failure (a timeout,
   * a refused request, an exit with the adapter still there) is reported as it is.
   */
  private async startWithMcp(
    requested: PiStartSessionInput,
    servers: Record<string, McpServerConfig> | undefined,
    mcpEnv: Record<string, string>,
  ): Promise<PiStartedRuntime> {
    if (!servers || Object.keys(servers).length === 0) {
      return await this.startRuntime(requested, null);
    }
    const adapter = await this.findMcpAdapter(requested.cwd, mcpEnv);
    if (adapter === "absent") {
      return await this.startRuntime(requested, null);
    }

    const mcpConfig = createPiMcpConfigFile(servers, { piGlobalConfigEnv: mcpEnv });
    try {
      return await this.startRuntime({ ...requested, mcpConfigPath: mcpConfig.path }, mcpConfig);
    } catch (error) {
      mcpConfig.cleanup();
      if (adapter !== "remembered" || !(error instanceof PiExitedBeforeReadyError)) {
        throw error;
      }
      this.logger.info(
        { err: error, cwd: requested.cwd },
        "Pi exited at start with the remembered MCP adapter; looking for it again",
      );
      this.mcpAdapterDetection = null;
      if ((await this.findMcpAdapter(requested.cwd, mcpEnv)) !== "absent") {
        throw error;
      }
      return await this.startRuntime(requested, null);
    }
  }

  private async startRuntime(
    startInput: PiStartSessionInput,
    mcpConfig: PiMcpConfigFile | null,
  ): Promise<PiStartedRuntime> {
    const runtimeSession = await this.runtime.startSession(startInput);
    let exited = false;
    const unsubscribe = runtimeSession.onEvent((event) => {
      exited ||= event.type === "process_exit";
    });
    try {
      const initialState = await runtimeSession.getState();
      return { runtimeSession, initialState, startInput, mcpConfig };
    } catch (error) {
      const startError = exited ? new PiExitedBeforeReadyError(error) : error;
      await runtimeSession.close().catch(() => undefined);
      throw startError;
    } finally {
      unsubscribe();
    }
  }

  /**
   * Detection costs a whole throwaway Pi, so a found adapter is remembered. The launch
   * command is fixed per client (a config reload builds new clients), which makes this
   * per launch command. A miss is never remembered, and a caller that waited on
   * another's miss looks for itself: that one may have failed for its own folder.
   */
  private async findMcpAdapter(
    cwd: string,
    env: Record<string, string>,
  ): Promise<"remembered" | "detected" | "absent"> {
    if (this.mcpAdapterDetection && (await this.mcpAdapterDetection)) {
      return "remembered";
    }
    this.mcpAdapterDetection = this.detectMcpAdapter(cwd, env);
    return (await this.mcpAdapterDetection) ? "detected" : "absent";
  }

  private async detectMcpAdapter(cwd: string, env?: Record<string, string>): Promise<boolean> {
    const runtimeSession = await this.runtime.startSession({ cwd, env }).catch((error) => {
      this.logger.debug({ err: error, cwd }, "Pi MCP adapter probe failed to start");
      return null;
    });
    if (!runtimeSession) {
      return false;
    }
    try {
      return (await runtimeSession.getCommands()).some(isPiMcpAdapterCommand);
    } catch (error) {
      this.logger.debug({ err: error, cwd }, "Pi MCP adapter probe failed");
      return false;
    } finally {
      await runtimeSession.close().catch(() => undefined);
    }
  }

  private async resolvePiLaunch(): Promise<ResolvedProviderLaunch> {
    return resolveProviderLaunch({
      commandConfig: this.runtimeSettings?.command,
      defaultBinary: PI_BINARY_COMMAND,
    });
  }
}
