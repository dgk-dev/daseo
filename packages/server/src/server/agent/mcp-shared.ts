import { z } from "zod";
import type { Logger } from "pino";

import type { AgentPermissionRequest } from "./agent-sdk-types.js";
import type { AgentManager, ManagedAgent, WaitForAgentResult } from "./agent-manager.js";
import { curateAgentActivity, withoutSystemPrompts } from "./activity-curator.js";
import { selectItemsByProjectedLimit } from "./timeline-projection.js";
import type { AgentStorage } from "./agent-storage.js";
import { serializeAgentSnapshot } from "../messages.js";
import { StoredScheduleSchema } from "@getpaseo/protocol/schedule/types";
import type { AgentProvider } from "./agent-sdk-types.js";

export const AgentProviderEnum = z.string();

export const AgentStatusEnum = z.enum(["initializing", "idle", "running", "error", "closed"]);

export const ProviderModeSchema = z
  .object({
    id: z.string(),
    label: z.string().nullish(),
    description: z.string().nullish(),
    icon: z.string().nullish(),
    colorTier: z.string().nullish(),
  })
  .passthrough();

export const ProviderSummarySchema = z
  .object({
    id: z.string(),
    label: z.string().nullish(),
    description: z.string().nullish(),
    enabled: z.boolean().optional().default(true),
    modes: z.array(ProviderModeSchema).nullish(),
  })
  .passthrough();

export const AgentSelectOptionSchema = z
  .object({
    id: z.string(),
    label: z.string().nullish(),
    description: z.string().nullish(),
    isDefault: z.boolean().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

export const AgentModelSchema = z
  .object({
    provider: z.string(),
    id: z.string(),
    label: z.string().nullish(),
    description: z.string().nullish(),
    isDefault: z.boolean().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
    thinkingOptions: z.array(AgentSelectOptionSchema).nullish(),
    defaultThinkingOptionId: z.string().nullish(),
  })
  .passthrough();

// 30 seconds - surface friendly message before SDK tool timeout (~60s)
export const AGENT_WAIT_TIMEOUT_MS = 30000;

export interface ResolvedProviderModel {
  provider: AgentProvider;
  model: string | undefined;
}

export function resolveRequiredProviderModel(
  providerValue: string,
): Required<ResolvedProviderModel> {
  const providerInput = providerValue.trim();
  const slashIndex = providerInput.indexOf("/");
  if (slashIndex <= 0 || slashIndex === providerInput.length - 1) {
    throw new Error("provider must be provider/model, for example codex/gpt-5.4");
  }

  const provider = providerInput.slice(0, slashIndex).trim();
  const model = providerInput.slice(slashIndex + 1).trim();
  if (!provider || !model) {
    throw new Error("provider must be provider/model, for example codex/gpt-5.4");
  }

  return {
    provider: provider,
    model,
  };
}

/**
 * Wraps agentManager.waitForAgentEvent with a self-imposed timeout.
 * Returns a friendly message when timeout occurs, rather than letting
 * the SDK tool timeout trigger a generic "tool failed" error.
 */
export async function waitForAgentWithTimeout(
  agentManager: AgentManager,
  agentId: string,
  options?: {
    signal?: AbortSignal;
    waitForActive?: boolean;
  },
): Promise<WaitForAgentResult> {
  const timeoutController = new AbortController();
  const combinedController = new AbortController();

  const timeoutId = setTimeout(() => {
    timeoutController.abort(new Error("wait timeout"));
  }, AGENT_WAIT_TIMEOUT_MS);

  const forwardAbort = (reason: unknown) => {
    if (!combinedController.signal.aborted) {
      combinedController.abort(reason);
    }
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      forwardAbort(options.signal.reason);
    } else {
      options.signal.addEventListener("abort", () => forwardAbort(options.signal!.reason), {
        once: true,
      });
    }
  }

  timeoutController.signal.addEventListener(
    "abort",
    () => forwardAbort(timeoutController.signal.reason),
    { once: true },
  );

  try {
    const result = await agentManager.waitForAgentEvent(agentId, {
      signal: combinedController.signal,
      waitForActive: options?.waitForActive,
    });
    return result;
  } catch (error) {
    if (error instanceof Error && error.message === "wait timeout") {
      const snapshot = agentManager.getAgent(agentId);
      const timeline = agentManager.getTimeline(agentId);
      const recent = selectItemsByProjectedLimit({
        items: withoutSystemPrompts(timeline),
        direction: "tail",
        limit: 5,
      });
      const recentActivity = curateAgentActivity(recent.items);
      const waitedSeconds = Math.round(AGENT_WAIT_TIMEOUT_MS / 1000);
      const message = `Awaiting the agent timed out after ${waitedSeconds}s. This does not mean the agent failed - it is still running. Call get_agent_status to check on it, or continue with other work if you will receive a finish notification.\n\nRecent activity:\n${recentActivity}`;
      return {
        status: snapshot?.lifecycle ?? "idle",
        permission: null,
        lastMessage: message,
      };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function sanitizePermissionRequest(
  permission: AgentPermissionRequest,
): AgentPermissionRequest;
export function sanitizePermissionRequest(permission: null | undefined): null;
export function sanitizePermissionRequest(
  permission: AgentPermissionRequest | null | undefined,
): AgentPermissionRequest | null;
export function sanitizePermissionRequest(
  permission: AgentPermissionRequest | null | undefined,
): AgentPermissionRequest | null {
  if (!permission) {
    return null;
  }
  const sanitized: AgentPermissionRequest = { ...permission };
  if (sanitized.title === undefined) {
    delete sanitized.title;
  }
  if (sanitized.description === undefined) {
    delete sanitized.description;
  }
  if (sanitized.input === undefined) {
    delete sanitized.input;
  }
  if (sanitized.detail === undefined) {
    delete sanitized.detail;
  }
  if (sanitized.suggestions === undefined) {
    delete sanitized.suggestions;
  }
  if (sanitized.actions === undefined) {
    delete sanitized.actions;
  }
  if (sanitized.metadata === undefined) {
    delete sanitized.metadata;
  }
  return sanitized;
}

export async function resolveAgentTitle(
  agentStorage: AgentStorage,
  agentId: string,
  logger: Logger,
): Promise<string | null> {
  try {
    const record = await agentStorage.get(agentId);
    return record?.title ?? null;
  } catch (error) {
    logger.error({ err: error, agentId }, "Failed to load agent title");
    return null;
  }
}

export async function serializeSnapshotWithMetadata(
  agentStorage: AgentStorage,
  snapshot: ManagedAgent,
  logger: Logger,
) {
  const title = await resolveAgentTitle(agentStorage, snapshot.id, logger);
  return serializeAgentSnapshot(snapshot, { title });
}

export function parseDurationString(input: string): number {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }

  let totalMs = 0;
  let hasMatch = false;
  // `d` (24 hours) since Daseo delta 108: `expiresIn: "2d"` was refused four times in two weeks.
  // The scan still accepts any string containing a match, as before; tightening it is a separate change.
  const regex = /(\d+)([smhd])/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(trimmed)) !== null) {
    hasMatch = true;
    const value = Number.parseInt(match[1], 10);
    switch (match[2]) {
      case "s":
        totalMs += value * 1000;
        break;
      case "m":
        totalMs += value * 60 * 1000;
        break;
      case "h":
        totalMs += value * 60 * 60 * 1000;
        break;
      case "d":
        totalMs += value * 24 * 60 * 60 * 1000;
        break;
    }
  }

  if (!hasMatch) {
    throw new Error(
      `Invalid duration format: ${input}. Use formats like: 5m, 30s, 1h, 2h30m, 2d, 1d12h`,
    );
  }

  return totalMs;
}

export function toScheduleSummary(schedule: z.infer<typeof StoredScheduleSchema>) {
  const { runs: _runs, ...summary } = schedule;
  return summary;
}

export const SCHEDULE_LISTING_PROMPT_CHARS = 160;

export interface ScheduleListingOptions {
  status: "open" | "completed" | "all";
  includePrompt: boolean;
}

// What list_schedules returns (Daseo delta 167): by default the schedules that can still run,
// soonest next run first, with prompts cut short. With 556 schedules the old listing was
// 1.9 MB and an agent saw only the oldest ten before its output limit.
export function selectSchedulesForListing<T extends z.infer<typeof StoredScheduleSchema>>(
  schedules: T[],
  options: ScheduleListingOptions,
): T[] {
  const selected = schedules.filter((schedule) => {
    if (options.status === "all") return true;
    const completed = schedule.status === "completed";
    return options.status === "completed" ? completed : !completed;
  });
  // ISO timestamps order as plain strings; a schedule with no next run goes last.
  selected.sort((left, right) => {
    if (left.nextRunAt && right.nextRunAt) return compareText(left.nextRunAt, right.nextRunAt);
    if (left.nextRunAt) return -1;
    if (right.nextRunAt) return 1;
    return compareText(left.updatedAt, right.updatedAt);
  });
  if (options.includePrompt) return selected;
  return selected.map((schedule) => shortenSchedulePrompt(schedule));
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function shortenSchedulePrompt<T extends z.infer<typeof StoredScheduleSchema>>(schedule: T): T {
  if (schedule.prompt.length <= SCHEDULE_LISTING_PROMPT_CHARS) return schedule;
  const copy = Object.assign({}, schedule);
  copy.prompt = `${schedule.prompt.slice(0, SCHEDULE_LISTING_PROMPT_CHARS)}…`;
  return copy;
}

// The model sees only this text (Daseo delta 177), so it says what is needed to recognize a
// schedule and whether it can still run; inspect_schedule has the rest.
export function formatScheduleListing(
  schedules: Array<z.infer<typeof StoredScheduleSchema>>,
  options: Pick<ScheduleListingOptions, "includePrompt">,
): string {
  if (schedules.length === 0) return "No schedules.";
  const rows = schedules.map((schedule) => {
    const line = formatScheduleLine(schedule);
    return options.includePrompt ? `${line}\n${indentPrompt(schedule.prompt)}` : line;
  });
  return [`${schedules.length} schedule(s)`, ...rows].join("\n");
}

function formatScheduleLine(schedule: z.infer<typeof StoredScheduleSchema>): string {
  const cadence =
    schedule.cadence.type === "cron"
      ? `${schedule.cadence.expression}${schedule.cadence.timezone ? ` ${schedule.cadence.timezone}` : ""}`
      : `every ${schedule.cadence.everyMs}ms`;
  const config = schedule.target.type === "new-agent" ? schedule.target.config : null;
  const model = [config?.model ?? "-", config?.thinkingOptionId].filter(Boolean).join(" ");
  // The same count that completes a schedule at maxRuns: a run still going is not in it.
  const finishedRuns = schedule.runs.filter((run) => run.status !== "running").length;
  return [
    schedule.id,
    schedule.status,
    cadence,
    `next ${schedule.nextRunAt ?? "-"}`,
    model,
    config?.cwd ?? "-",
    schedule.name ?? "",
    ...(schedule.maxRuns === null ? [] : [`runs ${finishedRuns}/${schedule.maxRuns}`]),
    ...(schedule.lastRunAt ? [`last ${schedule.lastRunAt}`] : []),
    ...(schedule.expiresAt ? [`expires ${schedule.expiresAt}`] : []),
  ].join(" | ");
}

function indentPrompt(prompt: string): string {
  return prompt
    .split(/\r?\n/)
    .map((line) => (line ? `    ${line}` : ""))
    .join("\n");
}
