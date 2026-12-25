import { isAgentWaitingInBackground } from "@getpaseo/protocol/agent-state-bucket";
import { formatTerminalDuration } from "@/agent-stream/terminal-duration";
import { formatCoarseDuration } from "@/background-progress/wait-progress";
import { BRAILLE_SPINNER_STATIC } from "@/components/braille-spinner/frames";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";
import type { SubagentRow } from "./select";
import { isFinishedSubagent } from "./archive-finished";
import { providerSubagentLifecycleStatus } from "./provider-store";

function presentationStatus(row: SubagentRow) {
  if (row.kind === "paseo") return row.status;
  return providerSubagentLifecycleStatus(row.status);
}

export interface SubagentRowPresentationData {
  key: string;
  kind: "agent";
  label: string;
  subtitle: string;
  titleState: "ready" | "loading";
  statusBucket: SidebarStateBucket | null;
}

export function buildSubagentRowPresentationData(row: SubagentRow): SubagentRowPresentationData {
  // The task distinguishes siblings in a fan-out, so it names the row when present. Providers
  // own the compact secondary context because model, effort, and usage semantics differ.
  const description = resolveRowLabel(row.description);
  const title = resolveRowLabel(row.title);
  const label = description ?? title;
  const providerSubtitle = row.kind === "provider" ? resolveRowLabel(row.subtitle) : null;
  const subtitle = providerSubtitle ?? (description ? title : null);
  const status = presentationStatus(row);
  return {
    key: `${row.kind}_subagent_${row.id}`,
    kind: "agent",
    label: label ?? "",
    subtitle: subtitle ?? "",
    titleState: label ? "ready" : "loading",
    statusBucket: deriveSidebarStateBucket({
      status,
      requiresAttention: false,
      backgroundWaits: row.kind === "paseo" ? row.backgroundWaits : null,
    }),
  };
}

/**
 * Daseo: the track reads like `docker compose` (sketch option C). A row is in exactly one state;
 * the glyph, the state word and their colour all come from it.
 */
export type SubagentRowState = "running" | "waiting" | "done" | "error" | "canceled";

export function resolveSubagentRowState(row: SubagentRow): SubagentRowState {
  if (row.kind === "provider") {
    if (row.status === "running") return "running";
    if (row.status === "failed") return "error";
    if (row.status === "canceled") return "canceled";
    return "done";
  }
  // Blocked on the user outranks everything else, the same order the sidebar uses.
  if (row.needsInput) return "waiting";
  if (row.status === "error") return "error";
  if (
    row.status === "running" ||
    row.status === "initializing" ||
    isSubagentWaitingInBackground(row)
  ) {
    return "running";
  }
  return "done";
}

export const SUBAGENT_STATE_WORD: Record<SubagentRowState, string> = {
  running: "Running",
  waiting: "Waiting",
  done: "Done",
  error: "Error",
  canceled: "Canceled",
};

/** The static glyph of a state; a running row shows the braille spinner instead. */
export const SUBAGENT_STATE_GLYPH: Record<SubagentRowState, string> = {
  running: BRAILLE_SPINNER_STATIC,
  waiting: "?",
  done: "✔",
  error: "✘",
  canceled: "-",
};

/**
 * A row's time: live since it was created while it works, then the total up to its end. A row that
 * waits on the user counts from the request, and has no time when the host does not report one.
 */
export function resolveSubagentRowDurationMs(row: SubagentRow, nowMs: number): number | null {
  const startedMs = row.createdAt.getTime();
  if (!Number.isFinite(startedMs)) return null;
  const state = resolveSubagentRowState(row);
  if (state === "running") return Math.max(0, nowMs - startedMs);
  if (state === "waiting") {
    const askedMs = row.kind === "paseo" ? row.needsInputSince?.getTime() : undefined;
    return askedMs === undefined ? null : Math.max(0, nowMs - askedMs);
  }
  const endedMs = row.endedAt?.getTime();
  if (endedMs === undefined || !Number.isFinite(endedMs) || endedMs < startedMs) return null;
  return endedMs - startedMs;
}

export interface SubagentTrackSummary {
  total: number;
  /** Running or waiting in the background: what `Running N/M` counts. */
  running: number;
  waiting: number;
  failed: number;
  canceled: number;
  /** When the oldest running row started; the header's elapsed time counts from it. */
  oldestRunningStartedAt: number | null;
}

export function summarizeSubagentTrack(rows: readonly SubagentRow[]): SubagentTrackSummary {
  const summary: SubagentTrackSummary = {
    total: rows.length,
    running: 0,
    waiting: 0,
    failed: 0,
    canceled: 0,
    oldestRunningStartedAt: null,
  };
  for (const row of rows) {
    const state = resolveSubagentRowState(row);
    if (state === "running") {
      summary.running += 1;
      const startedAt = row.createdAt.getTime();
      if (
        Number.isFinite(startedAt) &&
        (summary.oldestRunningStartedAt === null || startedAt < summary.oldestRunningStartedAt)
      ) {
        summary.oldestRunningStartedAt = startedAt;
      }
    } else if (state === "waiting") {
      summary.waiting += 1;
    } else if (state === "error") {
      summary.failed += 1;
    } else if (state === "canceled") {
      summary.canceled += 1;
    }
  }
  return summary;
}

export interface TrackStillCounts {
  /** Running rows without any sign of life, and those whose output repeats itself. */
  quiet: number;
  same: number;
  /** Rows of any state with a wait that died. */
  lost: number;
  /** Rows that would read as done if their wait had not died. */
  lostEnded: number;
  /** Running rows that show no movement, whatever the reason. */
  still: number;
}

/** `spinner` is the bracketed braille spinner (`[⠹]`); its text is the static form. */
export type TrackHeaderTone = "spinner" | "prompt" | "strong" | "muted" | "warning" | "destructive";

export interface TrackHeaderSegment {
  text: string;
  tone: TrackHeaderTone;
  /** A still mark in the spinner's place, left out of the accessible name like the spinner. */
  isMark?: true;
}

const NONE_STILL: TrackStillCounts = { quiet: 0, same: 0, lost: 0, lostEnded: 0, still: 0 };

/**
 * The header as coloured pieces. While anything runs: `[⠹] Running 1/3  2min 13s`, the spinner
 * between the brackets, followed by the rows that need a look. Otherwise a muted
 * `[+] 3 subagents · done`, or how many ended in which way. When no running row moves, a still
 * mark takes the spinner's place (delta 180).
 */
export function buildTrackHeader(
  summary: SubagentTrackSummary,
  elapsedLabel: string | null,
  still: TrackStillCounts = NONE_STILL,
): TrackHeaderSegment[] {
  const attention = buildAttentionSegments(summary, still);
  if (summary.running > 0) {
    const segments: TrackHeaderSegment[] = [
      buildRunningMark(
        summary.running - still.still,
        still.quiet + still.same + still.lost - still.lostEnded > 0,
      ),
      { text: ` Running ${summary.running}/${summary.total}`, tone: "strong" },
    ];
    if (elapsedLabel) {
      segments.push({ text: `  ${elapsedLabel}`, tone: "muted" });
    }
    return [...segments, ...attention];
  }
  const noun = summary.total === 1 ? "subagent" : "subagents";
  const segments: TrackHeaderSegment[] = [{ text: `[+] ${summary.total} ${noun}`, tone: "muted" }];
  const doneCount =
    summary.total - summary.waiting - summary.failed - summary.canceled - still.lostEnded;
  segments.push(...attention);
  if (summary.canceled > 0) {
    segments.push({ text: ` · ${summary.canceled} canceled`, tone: "muted" });
  }
  if (doneCount === summary.total) {
    segments.push({ text: " · done", tone: "muted" });
  } else if (doneCount > 0) {
    segments.push({ text: ` · ${doneCount} done`, tone: "muted" });
  }
  return segments;
}

/** What needs the user first: the end of a long header is cut on a narrow screen. */
function buildAttentionSegments(
  summary: SubagentTrackSummary,
  still: TrackStillCounts,
): TrackHeaderSegment[] {
  const counts: Array<[number, string, TrackHeaderTone]> = [
    [summary.waiting, "waiting", "warning"],
    [summary.failed, "failed", "destructive"],
    [still.lost, "lost", "destructive"],
    [still.quiet, "quiet", "warning"],
    [still.same, "repeating", "warning"],
  ];
  return counts
    .filter(([count]) => count > 0)
    .map(([count, word, tone]) => ({ text: ` · ${count} ${word}`, tone }));
}

/**
 * The header's elapsed time. On a narrow screen the counts of rows that need a look come first: one
 * such count costs the time its seconds, a second one the whole time.
 */
export function formatTrackElapsed(input: {
  elapsedMs: number;
  isNarrow: boolean;
  summary: SubagentTrackSummary;
  still: TrackStillCounts;
}): string | null {
  const kinds = buildAttentionSegments(input.summary, input.still).length;
  if (!input.isNarrow || kinds === 0) return formatTerminalDuration(input.elapsedMs);
  return kinds === 1 ? formatCoarseDuration(input.elapsedMs) : null;
}

function buildRunningMark(movingCount: number, needsLook: boolean): TrackHeaderSegment {
  if (movingCount > 0) return { text: `[${BRAILLE_SPINNER_STATIC}]`, tone: "spinner" };
  if (needsLook) return { text: "[!]", tone: "warning", isMark: true };
  return { text: "[-]", tone: "muted", isMark: true };
}

/** The header as plain text for its accessible name; the moving spinner is left out. */
export function formatTrackHeaderText(segments: readonly TrackHeaderSegment[]): string {
  return segments
    .filter((segment) => segment.tone !== "spinner" && !segment.isMark)
    .map((segment) => segment.text)
    .join("")
    .trimStart();
}

function isSubagentWaitingInBackground(row: SubagentRow): boolean {
  return (
    row.kind === "paseo" &&
    isAgentWaitingInBackground({ status: row.status, backgroundWaits: row.backgroundWaits })
  );
}

export function countFinishedSubagents(rows: readonly SubagentRow[]): number {
  return rows.filter(isFinishedSubagent).length;
}

export function resolveRowLabel(title: string | null | undefined): string | null {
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
