// Local fork (DASEO.md delta 180): what a managed subagent did last, for its row in the lead's
// track. It only observes: it never touches `updatedAt`, the activity clock the idle unloader
// reads, or the finish watcher's silence clock.

import type { AgentWorkPulsePayload } from "@getpaseo/protocol/messages";
import { buildToolCallDisplayModel } from "@getpaseo/protocol/tool-call-display";

import type { AgentStreamEvent, AgentTaskItem, AgentTimelineItem } from "./agent-sdk-types.js";
import {
  defaultPlansRoot,
  parsePlanReference,
  PlanStepsReader,
  type StepCount,
} from "./plan-steps.js";

type ToolCallItem = Extract<AgentTimelineItem, { type: "tool_call" }>;

/** At most one broadcast, and one look at the plan file, per agent in this time. */
export const WORK_PULSE_INTERVAL_MS = 10_000;
const MAX_TEXT_LENGTH = 80;
/** Enough to fill the line after whitespace is folded, without scanning a long heredoc. */
const ARGUMENT_SCAN_LENGTH = 1_000;
/**
 * Inputs that name what a tool without a known shape is working on, the telling ones first: a
 * wait's description says more than its command, and any of them more than an action like `create`.
 */
const MAIN_ARGUMENT_KEYS = ["tool", "description", "path", "url", "query", "command", "action"];
const LEADING_CD_PATTERN = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;|\n)\s*(?=\S)/;

function readMainArgument(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  for (const key of MAIN_ARGUMENT_KEYS) {
    const value: unknown = Reflect.get(input, key);
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function mainArgument(item: ToolCallItem, cwd: string): string {
  const { detail } = item;
  const argument =
    detail.type === "unknown"
      ? readMainArgument(detail.input)
      : buildToolCallDisplayModel({ ...item, cwd }).summary;
  const text = (argument ?? "").slice(0, ARGUMENT_SCAN_LENGTH).trim();
  // Nearly every command starts by entering a folder; the command after it is the news.
  return detail.type === "shell" ? text.replace(LEADING_CD_PATTERN, "") : text;
}

function toolLeafName(name: string): string {
  const parts = name.split(/__|\./).filter((part) => part.length > 0);
  return parts.at(-1) ?? name;
}

/** `bash npm run typecheck`: the tool and its main argument on one short line, never its output. */
export function describeToolCall(item: ToolCallItem, cwd: string): string {
  const line = `${toolLeafName(item.name)} ${mainArgument(item, cwd)}`.replace(/\s+/g, " ").trim();
  const characters = Array.from(line);
  if (characters.length <= MAX_TEXT_LENGTH) return line;
  return `${characters
    .slice(0, MAX_TEXT_LENGTH - 1)
    .join("")
    .trimEnd()}…`;
}

export function countTaskSteps(tasks: readonly AgentTaskItem[]): StepCount | null {
  const kept = tasks.filter((task) => task.state !== "deleted");
  if (kept.length === 0) return null;
  return { done: kept.filter((task) => task.completed).length, total: kept.length };
}

export interface WorkPulseTrackerOptions {
  /** The agent's first prompt, or null while none is recorded. */
  readFirstPrompt: (agentId: string) => string | null;
  /** The agent's newest recorded task list, or null. */
  readTasks: (agentId: string) => AgentTaskItem[] | null;
  /** Broadcast the agent; the broadcast reads the pulse through `take`. */
  publish: (agentId: string) => void;
  plansRoot?: string;
}

interface PulseEntry {
  at: number;
  text?: string;
  steps: StepCount | null;
  tasks: AgentTaskItem[] | null;
  /** Undefined until the first prompt is known; null when it names no plan. */
  plan: PlanStepsReader | null | undefined;
  /** The pulse clients last received. */
  published: string | null;
  lastFlushAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  flushing: boolean;
  /** An event arrived after the running flush began. */
  dirty: boolean;
}

export class WorkPulseTracker {
  private readonly entries = new Map<string, PulseEntry>();
  private readonly plansRoot: string;

  constructor(private readonly options: WorkPulseTrackerOptions) {
    this.plansRoot = options.plansRoot ?? defaultPlansRoot();
  }

  /** Records a live stream event of a subagent. */
  note(agent: { id: string; cwd: string }, event: AgentStreamEvent): void {
    let entry = this.entries.get(agent.id);
    if (!entry) {
      entry = {
        at: 0,
        steps: null,
        tasks: this.options.readTasks(agent.id),
        plan: undefined,
        published: null,
        lastFlushAt: Number.NEGATIVE_INFINITY,
        timer: null,
        flushing: false,
        dirty: false,
      };
      this.entries.set(agent.id, entry);
    }
    entry.at = Date.now();
    if (event.type === "timeline") {
      if (event.item.type === "tool_call") entry.text = describeToolCall(event.item, agent.cwd);
      if (event.item.type === "todo") entry.tasks = event.item.items;
    }
    this.schedule(agent.id, entry);
  }

  get(agentId: string): AgentWorkPulsePayload | undefined {
    const entry = this.entries.get(agentId);
    if (!entry) return undefined;
    return {
      at: entry.at,
      ...(entry.text ? { text: entry.text } : {}),
      ...entry.steps,
    };
  }

  /** The pulse for a broadcast that is going out now, so it is not sent a second time. */
  take(agentId: string): AgentWorkPulsePayload | undefined {
    const pulse = this.get(agentId);
    const entry = this.entries.get(agentId);
    if (entry) entry.published = JSON.stringify(pulse);
    return pulse;
  }

  /** The agent's runtime closed: nothing more to send, but its last pulse stays readable. */
  pause(agentId: string): void {
    const entry = this.entries.get(agentId);
    if (!entry?.timer) return;
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  forget(agentId: string): void {
    this.pause(agentId);
    this.entries.delete(agentId);
  }

  private schedule(agentId: string, entry: PulseEntry): void {
    if (entry.flushing) {
      entry.dirty = true;
      return;
    }
    if (entry.timer) return;
    const delayMs = Math.max(0, entry.lastFlushAt + WORK_PULSE_INTERVAL_MS - Date.now());
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.flush(agentId, entry);
    }, delayMs);
    entry.timer.unref?.();
  }

  private async flush(agentId: string, entry: PulseEntry): Promise<void> {
    entry.flushing = true;
    entry.dirty = false;
    entry.steps = await this.readSteps(agentId, entry);
    entry.flushing = false;
    if (this.entries.get(agentId) !== entry) return;
    entry.lastFlushAt = Date.now();
    if (JSON.stringify(this.get(agentId)) !== entry.published) this.options.publish(agentId);
    if (entry.dirty) this.schedule(agentId, entry);
  }

  private async readSteps(agentId: string, entry: PulseEntry): Promise<StepCount | null> {
    if (entry.plan === undefined) {
      const prompt = this.options.readFirstPrompt(agentId);
      if (prompt !== null) {
        const reference = parsePlanReference(prompt);
        entry.plan = reference ? new PlanStepsReader(reference, this.plansRoot) : null;
      }
    }
    const result = entry.plan ? await entry.plan.read() : ({ kind: "no_plan" } as const);
    if (result.kind === "steps") return result.steps;
    if (result.kind === "no_steps") return null;
    return entry.tasks ? countTaskSteps(entry.tasks) : null;
  }
}
