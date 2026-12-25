// Local fork (DASEO.md delta 180): what a managed subagent did last, for its row in the lead's
// track. It only observes: it never touches `updatedAt`, the activity clock the idle unloader
// reads, or the finish watcher's silence clock.

import type { AgentWorkPulsePayload } from "@getpaseo/protocol/messages";
import { buildToolCallDisplayModel } from "@getpaseo/protocol/tool-call-display";

import type { AgentStreamEvent, AgentTaskItem, AgentTimelineItem } from "./agent-sdk-types.js";
import { isSystemInjectedEnvelope } from "./agent-prompt.js";
import { hideSecrets } from "./display-secrets.js";
import {
  defaultPlansRoot,
  parsePlanReference,
  PlanStepsReader,
  type PlanReference,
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
  const text = scannedPart(argument ?? "").trim();
  // Nearly every command starts by entering a folder; the command after it is the news.
  return detail.type === "shell" ? text.replace(LEADING_CD_PATTERN, "") : text;
}

/** A word the cut ran through goes too: half a token no longer looks like a secret. */
function scannedPart(argument: string): string {
  if (argument.length <= ARGUMENT_SCAN_LENGTH) return argument;
  return argument.slice(0, ARGUMENT_SCAN_LENGTH).replace(/[\w\-+/=.%~]+$/, "");
}

function toolLeafName(name: string): string {
  const parts = name.split(/__|\./).filter((part) => part.length > 0);
  return parts.at(-1) ?? name;
}

/**
 * `bash npm run typecheck`: the tool and its main argument on one short line, never its output and
 * never a credential in it.
 */
export function describeToolCall(item: ToolCallItem, cwd: string): string {
  // Secrets go before the cut, for the same reason.
  const line = hideSecrets(`${toolLeafName(item.name)} ${mainArgument(item, cwd)}`)
    .replace(/\s+/g, " ")
    .trim();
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
  /** The agent's recorded prompts, oldest first. */
  readPrompts: (agentId: string) => string[];
  /** The agent's newest recorded task list, or null. */
  readTasks: (agentId: string) => AgentTaskItem[] | null;
  /** Broadcast the agent; the broadcast reads the pulse through `take`. */
  publish: (agentId: string) => void;
  plansRoot?: string;
}

interface PulseEntry {
  at: number;
  /** The last tool call of the current turn. */
  text?: string;
  /** Tool calls that still run, oldest first. */
  openCalls: Map<string, { since: number; text: string }>;
  turn: { id: string | undefined; open: boolean } | null;
  steps: StepCount | null;
  tasks: AgentTaskItem[] | null;
  /** The task list of the turn before, until it is known whether this turn goes on with it. */
  previousTasks: AgentTaskItem[] | null;
  plan: { reference: PlanReference; reader: PlanStepsReader } | null;
  /** A prompt may have arrived since `plan` was read from them. */
  promptsChanged: boolean;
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
        openCalls: new Map(),
        turn: null,
        steps: null,
        tasks: this.options.readTasks(agent.id),
        previousTasks: null,
        plan: null,
        promptsChanged: true,
        published: null,
        lastFlushAt: Number.NEGATIVE_INFINITY,
        timer: null,
        flushing: false,
        dirty: false,
      };
      this.entries.set(agent.id, entry);
    }
    entry.at = Date.now();
    if (event.type === "timeline") this.noteItem(entry, event.item, agent.cwd);
    if (event.type === "turn_started") this.noteTurnStart(entry, event.turnId);
    if (
      event.type === "turn_completed" ||
      event.type === "turn_failed" ||
      event.type === "turn_canceled"
    ) {
      entry.openCalls.clear();
      entry.turn = { id: event.turnId, open: false };
    }
    this.schedule(agent.id, entry);
  }

  private noteItem(entry: PulseEntry, item: AgentTimelineItem, cwd: string): void {
    if (item.type === "tool_call") {
      const text = describeToolCall(item, cwd);
      entry.text = text;
      if (item.status === "running") {
        const since = entry.openCalls.get(item.callId)?.since ?? Date.now();
        entry.openCalls.set(item.callId, { since, text });
      } else {
        entry.openCalls.delete(item.callId);
      }
    }
    if (item.type === "todo") {
      entry.tasks = item.items;
      entry.previousTasks = null;
    }
    if (item.type === "user_message") {
      entry.promptsChanged = true;
      // A wake or a sub-agent's notice goes on with the work at hand; a prompt is new work.
      if (isSystemInjectedEnvelope(item.text)) entry.tasks ??= entry.previousTasks;
      entry.previousTasks = null;
    }
  }

  /** Pi reports `turn_started` for every model round of a turn; only the first one counts. */
  private noteTurnStart(entry: PulseEntry, turnId: string | undefined): void {
    const isNewTurn = !entry.turn?.open || entry.turn.id !== turnId;
    entry.turn = { id: turnId, open: true };
    if (!isNewTurn) return;
    entry.text = undefined;
    entry.openCalls.clear();
    entry.steps = null;
    entry.previousTasks = entry.tasks ?? entry.previousTasks;
    entry.tasks = null;
    entry.promptsChanged = true;
  }

  get(agentId: string): AgentWorkPulsePayload | undefined {
    const entry = this.entries.get(agentId);
    if (!entry) return undefined;
    // With several calls at once the oldest is the one that may hang.
    const [running] = entry.openCalls.values();
    const text = running?.text ?? entry.text;
    return {
      at: entry.at,
      ...(text ? { text } : {}),
      ...(running ? { runningSince: running.since } : {}),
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
    if (entry.promptsChanged) this.findPlan(agentId, entry);
    const planned = await entry.plan?.reader.read();
    return planned ?? (entry.tasks ? countTaskSteps(entry.tasks) : null);
  }

  /** The newest plan a prompt named; a later prompt without one is about the same plan. */
  private findPlan(agentId: string, entry: PulseEntry): void {
    const prompts = this.options.readPrompts(agentId);
    entry.promptsChanged = prompts.length === 0;
    for (const prompt of prompts.toReversed()) {
      const reference = parsePlanReference(prompt);
      if (!reference) continue;
      const current = entry.plan?.reference;
      if (current?.planPath !== reference.planPath || current.lane !== reference.lane) {
        entry.plan = { reference, reader: new PlanStepsReader(reference, this.plansRoot) };
      }
      return;
    }
  }
}
