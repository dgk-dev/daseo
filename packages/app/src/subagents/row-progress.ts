import type {
  AgentBackgroundWaitsPayload,
  AgentWorkPulsePayload,
} from "@getpaseo/protocol/messages";
import {
  countMoreWaits,
  deriveBackgroundWaits,
  formatCoarseDuration,
  formatProgressCount,
  WAIT_STATE_GLYPH,
  WAIT_STATE_TONE,
  type ProgressTone,
  type WaitState,
} from "@/background-progress/wait-progress";
import type { SubagentRow } from "./select";
import {
  resolveSubagentRowState,
  SUBAGENT_STATE_GLYPH,
  SUBAGENT_STATE_WORD,
  type SubagentRowState,
} from "./track-presentation";

/** A running subagent without a stream event for this long is quiet. */
export const SUBAGENT_QUIET_AFTER_MS = 10 * 60_000;
/** How far the lead's last activity must lie before a child's end, and how long ago that end is. */
export const NOT_PICKED_UP_AFTER_MS = 2 * 60_000;

/** What the host reports about a managed subagent beyond its lifecycle. Absent from older hosts. */
export interface SubagentProgressFacts {
  backgroundWaits?: AgentBackgroundWaitsPayload;
  workPulse?: AgentWorkPulsePayload;
}

type StillState = Extract<WaitState, "same" | "quiet" | "unchecked" | "lost">;
/** The row's own state, or what its times say about work that should be moving. */
export type SubagentRowMark = SubagentRowState | StillState;

export interface SubagentRowProgress {
  mark: SubagentRowMark;
  /** Steps of its plan or task list: `6/8`. */
  count: string | null;
  detail: string | null;
  detailTone: ProgressTone;
}

export function subagentMarkGlyph(mark: SubagentRowMark): string {
  if (isStillState(mark)) return WAIT_STATE_GLYPH[mark] ?? "";
  return SUBAGENT_STATE_GLYPH[mark];
}

/** The state word stays the lifecycle's, except where that would say `Done` of work that died. */
export function subagentMarkWord(mark: SubagentRowMark): string {
  if (mark === "lost") return "Lost";
  return isStillState(mark) ? SUBAGENT_STATE_WORD.running : SUBAGENT_STATE_WORD[mark];
}

function isStillState(mark: SubagentRowMark): mark is StillState {
  return mark === "same" || mark === "quiet" || mark === "unchecked" || mark === "lost";
}

/** Whether the host reports anything the plain row does not already show. */
export function hasSubagentProgress(facts: SubagentProgressFacts | undefined): boolean {
  return Boolean(
    facts?.workPulse ||
    facts?.backgroundWaits?.items?.length ||
    facts?.backgroundWaits?.lost?.length,
  );
}

export function deriveSubagentRowProgress(input: {
  row: SubagentRow;
  facts: SubagentProgressFacts | undefined;
  hostConnected: boolean;
  /** The lead's last activity while it is idle and nothing will wake it, else null. */
  leadIdleSince: number | null;
  now: number;
}): SubagentRowProgress {
  const { row, facts, hostConnected, leadIdleSince, now } = input;
  const state = resolveSubagentRowState(row);
  const plain: SubagentRowProgress = {
    mark: state,
    count: formatProgressCount(facts?.workPulse ?? {}),
    detail: null,
    detailTone: "muted",
  };
  if (row.kind !== "paseo") return plain;
  if (state === "done" || (state === "running" && row.status === "idle")) {
    const waiting = describeSubagentWaits({ facts, hostConnected, now });
    if (waiting) return { ...plain, ...waiting };
  }
  if (state === "error" && facts?.backgroundWaits?.lost?.length) {
    // The error keeps its own word; the detail tells which wait died with the agent.
    const lost = describeSubagentWaits({ facts, hostConnected, now, hasOwnWord: true });
    if (lost) return { ...plain, detail: lost.detail, detailTone: lost.detailTone };
  }
  if (state === "done") {
    const notPickedUp = describeNotPickedUp({ endedAt: row.endedAt, leadIdleSince, now });
    return notPickedUp ? { ...plain, detail: notPickedUp, detailTone: "warning" } : plain;
  }
  if (state === "running" && row.status !== "idle" && facts?.workPulse) {
    return { ...plain, ...describePulse({ pulse: facts.workPulse, hostConnected, now }) };
  }
  return plain;
}

type ProgressDescription = Pick<SubagentRowProgress, "mark" | "detail" | "detailTone">;

function describeStill(state: StillState, detail: string): ProgressDescription {
  return { mark: state, detail, detailTone: WAIT_STATE_TONE[state] };
}

/** A subagent that waits says what its wait does; the wait's own label tells which. */
function describeSubagentWaits(input: {
  facts: SubagentProgressFacts | undefined;
  hostConnected: boolean;
  now: number;
  /** The row keeps a word of its own (`Error`) that does not name the wait's state. */
  hasOwnWord?: boolean;
}): ProgressDescription | null {
  const { facts, hostConnected, now, hasOwnWord = false } = input;
  if (!facts?.backgroundWaits) return null;
  const view = deriveBackgroundWaits({ waits: facts.backgroundWaits, hostConnected, now });
  if (!view) return null;
  const [wait] = view.rows;
  const more = countMoreWaits(view);
  const label = more > 0 ? `${wait.label} +${more}` : wait.label;
  const { state } = wait;
  // The row's state word already says `Lost`, or `Running` for a wait that works.
  const isSaidByWord = (state === "lost" && !hasOwnWord) || wait.status === "working";
  const detail = [isSaidByWord ? null : wait.status, wait.note, label].filter(Boolean).join(" · ");
  if (state === "moving" || state === "working" || state === "timer") {
    return { mark: "running", detail, detailTone: "muted" };
  }
  return describeStill(state, detail);
}

function describePulse(input: {
  pulse: AgentWorkPulsePayload;
  hostConnected: boolean;
  now: number;
}): ProgressDescription {
  const { pulse, hostConnected, now } = input;
  const since = formatCoarseDuration(now - pulse.at);
  const withText = (words: string) => [words, pulse.text].filter(Boolean).join(" · ");
  if (!hostConnected) return describeStill("unchecked", `not checked · last seen ${since} ago`);
  if (now - pulse.at >= SUBAGENT_QUIET_AFTER_MS) {
    return describeStill("quiet", withText(`no change for ${since}`));
  }
  return { mark: "running", detail: withText(`${since} ago`), detailTone: "muted" };
}

/**
 * The lead was already idle well before this child ended and has done nothing since. The margin
 * covers the child's own late updates; the delay, the moment in which the finish wakes the lead.
 */
function describeNotPickedUp(input: {
  endedAt: Date | undefined;
  leadIdleSince: number | null;
  now: number;
}): string | null {
  const endedAt = input.endedAt?.getTime();
  if (endedAt === undefined || !Number.isFinite(endedAt) || input.leadIdleSince === null) {
    return null;
  }
  const sinceEnd = input.now - endedAt;
  if (endedAt - input.leadIdleSince < NOT_PICKED_UP_AFTER_MS) return null;
  if (sinceEnd < NOT_PICKED_UP_AFTER_MS) return null;
  return `finished ${formatCoarseDuration(sinceEnd)} ago · lead has not picked it up`;
}

export interface TrackStillCounts {
  quiet: number;
  unchecked: number;
  lost: number;
}

/** The rows that do not move, for the header that stands for them while the track is collapsed. */
export function countStillSubagents(input: {
  rows: readonly SubagentRow[];
  factsById: ReadonlyMap<string, SubagentProgressFacts>;
  hostConnected: boolean;
  now: number;
}): TrackStillCounts {
  const counts: TrackStillCounts = { quiet: 0, unchecked: 0, lost: 0 };
  for (const row of input.rows) {
    const { mark } = deriveSubagentRowProgress({
      row,
      facts: input.factsById.get(row.id),
      hostConnected: input.hostConnected,
      leadIdleSince: null,
      now: input.now,
    });
    if (mark === "quiet" || mark === "unchecked" || mark === "lost") counts[mark] += 1;
  }
  return counts;
}
