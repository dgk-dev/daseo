import type {
  AgentBackgroundWaitItemPayload,
  AgentBackgroundWaitsPayload,
  AgentLostBackgroundWaitPayload,
} from "@getpaseo/protocol/messages";
import { formatTerminalDuration } from "@/agent-stream/terminal-duration";

/**
 * Daseo delta 180: what one background wait is doing, read from the host's timestamps. The host
 * sends facts, never a verdict, so the same item reads differently as time passes without a new
 * message. All words are English in every locale; labels, stages and output lines stay as sent.
 */

/** Without any sign of life for this long a wait is quiet. */
export const WAIT_QUIET_AFTER_MS = 5 * 60_000;
/** Output that keeps coming but says the same for this long. */
export const WAIT_SAME_OUTPUT_AFTER_MS = 5 * 60_000;
/** The same while the command reported a named stage: a build says "building" for minutes. */
export const WAIT_SAME_OUTPUT_IN_STAGE_AFTER_MS = 15 * 60_000;
/** The host's wait extension reports at least every 30 s; older than this, nobody is looking. */
export const WAIT_OBSERVER_STALE_AFTER_MS = 90_000;
/** A change this recent is what the row shows; later only the signs of life after it are news. */
export const WAIT_RECENT_CHANGE_MS = 2 * 60_000;

/** `working` is CPU use or repeated output only: alive, but nothing new to show. */
export type WaitState = "moving" | "working" | "same" | "quiet" | "timer" | "unchecked" | "lost";

export type ProgressTone = "muted" | "warning" | "destructive";

/** The still glyph of a state; the others show the braille spinner. */
export const WAIT_STATE_GLYPH: Record<WaitState, string | null> = {
  moving: null,
  working: null,
  timer: null,
  same: "=",
  quiet: "!",
  lost: "✘",
  unchecked: "-",
};

export const WAIT_STATE_TONE: Record<WaitState, ProgressTone> = {
  moving: "muted",
  working: "muted",
  timer: "muted",
  same: "warning",
  quiet: "warning",
  lost: "destructive",
  unchecked: "muted",
};

/** The state for a screen reader, without the times that change every second. */
const WAIT_STATE_ACCESSIBLE_WORD: Record<WaitState, string> = {
  moving: "moving",
  working: "working",
  timer: "timer",
  same: "same output",
  quiet: "no change",
  lost: "lost",
  unchecked: "not checked",
};

const LOST_CAUSE_WORD: Record<string, string | undefined> = {
  daemon_restart: "Daseo restarted",
  reload: "session reloaded",
  pi_exit: "agent process ended",
};

export interface WaitRow {
  key: string;
  label: string;
  state: WaitState;
  /** A deliberate sleep: it never leads while real work waits beside it. */
  isTimer: boolean;
  /** `4/7`, only when the command counted its own work. */
  count: string | null;
  stage: string | null;
  /** Since the wait started; for a lost wait, since it was lost (its start is not known). */
  elapsedMs: number;
  /** The state in words: `8s ago`, `working`, `no change for 7min`. */
  status: string;
  /** What qualifies the state: `last output 4min ago`, `Daseo restarted`. */
  note: string | null;
  line: string | null;
}

/** `8s`, `7min`, `1h 02min`: seconds add nothing to "how long ago" once it is minutes. */
export function formatCoarseDuration(durationMs: number): string {
  return formatTerminalDuration(durationMs).replace(/(min) \d\ds$/, "$1");
}

export function formatProgressCount(progress: { done?: number; total?: number }): string | null {
  if (progress.done === undefined || progress.total === undefined) return null;
  return `${Math.min(progress.done, progress.total)}/${progress.total}`;
}

export function deriveWaitRow(input: {
  item: AgentBackgroundWaitItemPayload;
  observedAt: number | undefined;
  hostConnected: boolean;
  now: number;
}): WaitRow {
  const { item, now } = input;
  return {
    key: item.id,
    label: item.label,
    isTimer: item.endsAt !== undefined,
    count: formatProgressCount(item),
    stage: item.stage || null,
    elapsedMs: Math.max(0, now - item.startedAt),
    ...describeWait(input),
  };
}

type WaitDescription = Pick<WaitRow, "state" | "status" | "note" | "line">;

function describeWait(input: Parameters<typeof deriveWaitRow>[0]): WaitDescription {
  const { item, observedAt, hostConnected, now } = input;
  const since = (at: number) => formatCoarseDuration(now - at);
  const line = item.line || null;
  const lastLifeAt = Math.max(item.activeAt, item.changedAt, item.outputAt ?? 0);

  const observerStale = observedAt !== undefined && now - observedAt > WAIT_OBSERVER_STALE_AFTER_MS;
  if (!hostConnected || observerStale) {
    const note = `last seen ${since(observedAt ?? lastLifeAt)} ago`;
    return { state: "unchecked", status: "not checked", note, line: null };
  }
  // A plain sleep shows no sign of life by design; only one that outlives its end can be quiet.
  if (item.endsAt !== undefined && now - item.endsAt < WAIT_QUIET_AFTER_MS) {
    const status = `ends in ${formatCoarseDuration(item.endsAt - now)}`;
    return { state: "timer", status, note: null, line: null };
  }
  if (now - lastLifeAt >= WAIT_QUIET_AFTER_MS) {
    const status = `no change for ${since(Math.max(lastLifeAt, item.endsAt ?? 0))}`;
    return { state: "quiet", status, note: null, line: null };
  }
  if (isRepeatingOutput(item, now)) {
    return { state: "same", status: `same output for ${since(item.changedAt)}`, note: null, line };
  }
  if (item.outputAt === undefined && item.changedAt <= item.startedAt) {
    // Nothing shown yet, so there is no change to date.
    const status = item.activeAt > item.startedAt ? "working" : "no output yet";
    return { state: "working", status, note: null, line: null };
  }
  const nothingSinceChange = lastLifeAt <= item.changedAt;
  if (now - item.changedAt < WAIT_RECENT_CHANGE_MS || nothingSinceChange) {
    return { state: "moving", status: `${since(item.changedAt)} ago`, note: null, line };
  }
  const note = item.outputAt === undefined ? null : `last output ${since(item.outputAt)} ago`;
  return { state: "working", status: "working", note, line: null };
}

/** Output still arrives and has said the same for long; one old line under a busy CPU is not that. */
function isRepeatingOutput(item: AgentBackgroundWaitItemPayload, now: number): boolean {
  if (item.outputAt === undefined || item.outputAt <= item.changedAt) return false;
  if (now - item.outputAt >= WAIT_SAME_OUTPUT_AFTER_MS) return false;
  const limit = item.stage ? WAIT_SAME_OUTPUT_IN_STAGE_AFTER_MS : WAIT_SAME_OUTPUT_AFTER_MS;
  return now - item.changedAt >= limit;
}

export function deriveLostWaitRow(input: {
  lost: AgentLostBackgroundWaitPayload;
  index: number;
  now: number;
}): WaitRow {
  const { lost, index, now } = input;
  return {
    key: `lost:${index}:${lost.at}`,
    label: lost.label,
    state: "lost",
    isTimer: false,
    count: null,
    stage: null,
    elapsedMs: Math.max(0, now - lost.at),
    status: "lost",
    note: LOST_CAUSE_WORD[lost.cause] ?? null,
    line: null,
  };
}

export interface BackgroundWaitsView {
  /**
   * The first is the one a single line shows: lost, then quiet, then same, then the newest that is
   * not a timer, then the newest timer.
   */
  rows: [WaitRow, ...WaitRow[]];
  /** Pending waits the host left out of its list. */
  unlistedCount: number;
}

const LEADING_STATES: readonly WaitState[] = ["lost", "quiet", "same"];

/** Null when there is nothing to describe: no wait, or an older extension that sends labels only. */
export function deriveBackgroundWaits(input: {
  waits: AgentBackgroundWaitsPayload;
  hostConnected: boolean;
  now: number;
}): BackgroundWaitsView | null {
  const { waits, hostConnected, now } = input;
  const items = waits.pending > 0 ? (waits.items ?? []) : [];
  const lost = (waits.lost ?? []).map((entry, index) =>
    deriveLostWaitRow({ lost: entry, index, now }),
  );
  const pending = items.map((item) =>
    deriveWaitRow({ item, observedAt: waits.observedAt, hostConnected, now }),
  );
  const rows = [...lost, ...pending];
  const leading =
    LEADING_STATES.map((state) => rows.find((row) => row.state === state)).find(Boolean) ??
    rows.find((row) => !row.isTimer) ??
    rows[0];
  if (!leading) return null;
  return {
    rows: [leading, ...rows.filter((row) => row !== leading)],
    unlistedCount: Math.max(0, waits.pending - items.length),
  };
}

/** Waits beyond the one a single line shows. */
export function countMoreWaits(view: BackgroundWaitsView): number {
  return view.rows.length - 1 + view.unlistedCount;
}

/** `8s ago · <line>`, `working · last output 4min ago`, `lost · Daseo restarted`. */
export function formatWaitDetail(row: Pick<WaitRow, "status" | "note" | "line">): string {
  return [row.status, row.note, row.line].filter(Boolean).join(" · ");
}

/** What the older extension's labels can say. */
export function formatUnobservedWaits(
  waits: Pick<AgentBackgroundWaitsPayload, "pending" | "labels">,
): string {
  const label = waits.labels[0];
  if (!label) return "Waiting in background";
  const more = waits.pending > 1 ? ` +${waits.pending - 1}` : "";
  return `Waiting in background · ${label}${more}`;
}

/** The control's name, without the times and output lines that would be read out again and again. */
export function formatWaitsAccessibleName(view: BackgroundWaitsView): string {
  const [row] = view.rows;
  const more = countMoreWaits(view);
  return [
    `Background work: ${row.label}`,
    row.count,
    WAIT_STATE_ACCESSIBLE_WORD[row.state],
    more > 0 ? `${more} more` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

// Half an em for a half-width cell is the bundled D2Coding; other mono faces run up to 0.6.
const CELL_EM = 0.6;
const LABEL_MIN_CELLS = 12;

function countCells(text: string): number {
  let cells = 0;
  for (const char of text) {
    cells += (char.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
  }
  return cells;
}

/**
 * Which optional parts of the single line fit. The output line gives way by itself (it takes the
 * space that is left), then the elapsed time goes, then the state's note once the label would
 * shrink past recognition. An estimate is enough: when it is off, the label is cut a little early.
 */
export function fitWaitLine(input: {
  width: number;
  fontSize: number;
  row: WaitRow;
  moreCount: number;
}): { elapsed: boolean; note: boolean } {
  const { width, fontSize, row, moreCount } = input;
  const available = Math.floor(width / (fontSize * CELL_EM));
  const part = (text: string | null) => (text ? countCells(text) + 1 : 0);
  // The glyph and its gap, then every part with the gap after it.
  const fixed =
    3 +
    part(row.count ?? row.stage) +
    part(`· ${row.status}`) +
    part(moreCount > 0 ? `+${moreCount}` : null);
  const note = part(row.note ? `· ${row.note}` : null);
  const elapsed = part(`· ${formatTerminalDuration(row.elapsedMs)}`);
  const label = countCells(row.label) + 1;
  const showNote = fixed + note + Math.min(label, LABEL_MIN_CELLS) <= available;
  return { elapsed: showNote && fixed + note + elapsed + label <= available, note: showNote };
}
