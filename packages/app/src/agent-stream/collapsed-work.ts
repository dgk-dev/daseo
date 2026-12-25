import { isWaitNotedReply } from "@getpaseo/protocol/wait-noted";
import type { StreamItem } from "@/types/stream";
import { isMidTurnMessage, isMidTurnNotice, startsTurn } from "./turn-rows";

/**
 * Provider-neutral completed-turn projection. The canonical stream remains
 * untouched; only render output changes. Completed intermediate activity folds
 * behind one summary row, while explicit final answers stay visible. Messages
 * without phase metadata retain the legacy positional fallback. Expanding a row
 * therefore restores the exact original item order.
 *
 * A message he sends into a running turn starts a new segment of that turn: the
 * work before it and the work after it fold separately, each on its own side of
 * the message, and the last answer before it stays beside it.
 */

const WORK_KINDS = new Set<StreamItem["kind"]>([
  "thought",
  "tool_call",
  "todo_list",
  "activity_log",
  "compaction",
]);
const ERROR_ASSISTANT_PREFIX = /^\[(?:system )?error\]/i;

/**
 * What a folded turn did, by kind of tool call, for the summary row: `Worked for 7s · 2 edits ·
 * 1 command` (the Ovis/herdr web UI work-block header). Thoughts, todo updates, and activity
 * rows are not counted; a tool call whose detail is not one of the named kinds counts as other.
 */
export interface WorkActivityCounts {
  edits: number;
  reads: number;
  commands: number;
  searches: number;
  other: number;
}

export function summarizeWorkActivity(items: readonly StreamItem[]): WorkActivityCounts {
  const counts: WorkActivityCounts = { edits: 0, reads: 0, commands: 0, searches: 0, other: 0 };
  for (const item of items) {
    if (item.kind !== "tool_call") continue;
    if (item.payload.source !== "agent") {
      counts.other += 1;
      continue;
    }
    switch (item.payload.data.detail.type) {
      case "edit":
      case "write":
        counts.edits += 1;
        break;
      case "read":
        counts.reads += 1;
        break;
      case "shell":
        counts.commands += 1;
        break;
      case "search":
      case "fetch":
        counts.searches += 1;
        break;
      default:
        counts.other += 1;
    }
  }
  return counts;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** The counts as summary parts, most consequential first; empty kinds are left out. */
export function formatWorkActivity(counts: WorkActivityCounts): string[] {
  const parts: string[] = [];
  if (counts.edits > 0) parts.push(plural(counts.edits, "edit", "edits"));
  if (counts.commands > 0) parts.push(plural(counts.commands, "command", "commands"));
  if (counts.reads > 0) parts.push(plural(counts.reads, "file read", "file reads"));
  if (counts.searches > 0) parts.push(plural(counts.searches, "search", "searches"));
  if (counts.other > 0) parts.push(plural(counts.other, "other tool", "other tools"));
  return parts;
}

/**
 * The summary rows of the folded work. A row's key is the provider identity of the answer that
 * ends its work, so an opened row stays open while the transcript reconciles.
 */
interface WorkSummaries {
  /** Folded-detail count per row key, including opened rows. */
  workCountByTurnKey: Map<string, number>;
  /** Folded tool calls by kind per row key, including opened rows. */
  workActivityByTurnKey: Map<string, WorkActivityCounts>;
  /** How long the work of a row took, answer included. */
  workDurationMsByTurnKey: Map<string, number>;
  /** Answer the row stands above -> row key. */
  summaryTurnKeyByAssistantId: Map<string, string>;
  /** Message or answer the row stands below, when no answer follows the work -> row key. */
  summaryTurnKeyBelowItemId: Map<string, string>;
  /** Last answer of a row's work -> row key. */
  turnKeyByTurnEndAssistantId: Map<string, string>;
}

function createWorkSummaries(): WorkSummaries {
  return {
    workCountByTurnKey: new Map(),
    workActivityByTurnKey: new Map(),
    workDurationMsByTurnKey: new Map(),
    summaryTurnKeyByAssistantId: new Map(),
    summaryTurnKeyBelowItemId: new Map(),
    turnKeyByTurnEndAssistantId: new Map(),
  };
}

export interface CollapsedWorkResult extends WorkSummaries {
  items: StreamItem[];
}

/**
 * The agent's answer to a wake that needed nothing (pi-local `wait_for` footer). It says
 * nothing to the reader, and left visible it would end the turn in place of the real answer.
 */
function isWaitNotedRow(item: StreamItem): boolean {
  return item.kind === "assistant_message" && isWaitNotedReply(item.text);
}

function withoutWaitNotedReplies(items: StreamItem[]): StreamItem[] {
  return items.some(isWaitNotedRow) ? items.filter((item) => !isWaitNotedRow(item)) : items;
}

export function isCollapsibleWorkItem(item: StreamItem): boolean {
  return WORK_KINDS.has(item.kind) || isMidTurnNotice(item);
}

interface Turn {
  start: number;
  end: number; // exclusive
  segments: Segment[];
}

/** The part of a turn that begins at one of his messages and ends before the next. */
interface Segment {
  start: number;
  end: number; // exclusive
  /** False for a page that begins mid-turn: what came before is unknown, so it never folds. */
  hasStart: boolean;
}

/** One summary row: the work it folds and where it stands. */
interface WorkRow {
  key: string;
  details: StreamItem[];
  durationMs: number;
  anchorId: string;
  side: "above" | "below";
  lastAnswerId: string | null;
}

function splitTurns(items: readonly StreamItem[]): Turn[] {
  const turns: Turn[] = [];
  items.forEach((item, index) => {
    const isTurnStart = startsTurn(item);
    if (isTurnStart || turns.length === 0) {
      turns.push({ start: index, end: items.length, segments: [] });
    }
    const turn = turns.at(-1)!;
    const isSegmentStart = isTurnStart || isMidTurnMessage(item);
    if (isSegmentStart || turn.segments.length === 0) {
      turn.segments.push({ start: index, end: items.length, hasStart: isSegmentStart });
    }
    turn.end = index + 1;
    turn.segments.at(-1)!.end = index + 1;
  });
  return turns;
}

function isIncompleteDetail(item: StreamItem): boolean {
  if (item.kind === "thought") return item.status === "loading";
  if (item.kind === "compaction") return item.status === "loading";
  if (item.kind !== "tool_call") return false;
  return item.payload.data.status === "running" || item.payload.data.status === "executing";
}

function mustRemainVisible(item: StreamItem): boolean {
  if (item.kind === "assistant_message") return ERROR_ASSISTANT_PREFIX.test(item.text.trimStart());
  if (item.kind === "activity_log") return item.activityType === "error";
  if (item.kind !== "tool_call") return isIncompleteDetail(item);
  return (
    item.payload.data.status === "failed" ||
    (item.payload.source === "agent" && item.payload.data.status === "canceled") ||
    isIncompleteDetail(item)
  );
}

function getAssistantIndices(
  items: readonly StreamItem[],
  range: { start: number; end: number },
): number[] {
  const assistantIndices: number[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    if (items[index]?.kind === "assistant_message") assistantIndices.push(index);
  }
  return assistantIndices;
}

function addLogicalAssistantGroup(input: {
  items: readonly StreamItem[];
  assistantIndices: readonly number[];
  terminalIndex: number;
  visibleIndices: Set<number>;
}): void {
  const terminal = input.items[input.terminalIndex];
  const blockGroupId = terminal?.kind === "assistant_message" ? terminal.blockGroupId : undefined;
  if (blockGroupId) {
    // Markdown streaming may promote one logical assistant response into
    // several render items. blockGroupId is authoritative when present;
    // messageId is not, because providers can reuse one message id before and
    // after tool activity.
    for (const index of input.assistantIndices) {
      const assistant = input.items[index];
      if (assistant?.kind === "assistant_message" && assistant.blockGroupId === blockGroupId) {
        input.visibleIndices.add(index);
      }
    }
    return;
  }

  // Older/custom providers may emit one response as adjacent assistant rows
  // without grouping metadata. A work item still separates distinct output.
  input.visibleIndices.add(input.terminalIndex);
  for (let index = input.terminalIndex - 1; index >= 0; index -= 1) {
    if (input.items[index]?.kind !== "assistant_message") break;
    input.visibleIndices.add(index);
  }
}

function getFinalGroupIndices(
  items: readonly StreamItem[],
  assistantIndices: readonly number[],
  lastAssistantIndex: number,
): Set<number> {
  const finalGroupIndices = new Set<number>();
  let hasExplicitFinalAnswer = false;
  for (const index of assistantIndices) {
    const assistant = items[index];
    if (assistant?.kind !== "assistant_message" || assistant.phase !== "final_answer") {
      continue;
    }
    hasExplicitFinalAnswer = true;
    addLogicalAssistantGroup({
      items,
      assistantIndices,
      terminalIndex: index,
      visibleIndices: finalGroupIndices,
    });
  }

  if (!hasExplicitFinalAnswer) {
    for (const index of assistantIndices) {
      const assistant = items[index];
      if (
        assistant?.kind !== "assistant_message" ||
        assistant.phase !== undefined ||
        assistant.turnOutcome !== "completed"
      ) {
        continue;
      }
      // A phase-less provider can settle, wake for autonomous extension work,
      // and settle again without another user message. Each completed output is
      // an authoritative response boundary; preserving it avoids folding an
      // earlier answer behind the later background notification.
      addLogicalAssistantGroup({
        items,
        assistantIndices,
        terminalIndex: index,
        visibleIndices: finalGroupIndices,
      });
    }
  }

  const lastAssistant = items[lastAssistantIndex];
  // Codex treats absent phase as "unknown" for provider compatibility. Keep
  // the legacy last-message fallback unless the provider explicitly says the
  // trailing output is commentary and already supplied a final answer.
  if (
    !hasExplicitFinalAnswer ||
    lastAssistant?.kind !== "assistant_message" ||
    lastAssistant.phase !== "commentary"
  ) {
    addLogicalAssistantGroup({
      items,
      assistantIndices,
      terminalIndex: lastAssistantIndex,
      visibleIndices: finalGroupIndices,
    });
  }
  return finalGroupIndices;
}

/**
 * Prose length of an assistant row, for the "never hide more than you show"
 * check below. Non-assistant rows count as nothing.
 */
function assistantTextLength(item: StreamItem | undefined): number {
  return item?.kind === "assistant_message" ? item.text.trim().length : 0;
}

/**
 * A hidden answer this long is a real answer, not narration, so it is worth
 * keeping on screen even when a later message formally ends the turn.
 */
const SUBSTANTIVE_ANSWER_CHARS = 500;

/**
 * Enforce the one thing a summary row must never do: hide more of the answer
 * than it leaves visible.
 *
 * Phase metadata is only as trustworthy as its source. Codex receives
 * commentary/final_answer from the model, so folding untagged text is safe
 * there. Pi derives it from stopReason — `stop` plus text means final answer,
 * anything else stays untagged — so an answer written just before one last
 * tool call is untagged and folds, while a short wrap-up afterwards is the
 * only thing left expanded. Measured over 1278 local pi-claude turns: 893
 * fold something (that is the feature working), and in 17 the folded prose
 * outweighs everything still visible. Those 17 are the ones that hide what
 * the reader came for.
 *
 * Revealing only those keeps one-line narration folded, which is the point of
 * the collapse; adopting codex's polarity wholesale — treat untagged as final
 * — would un-fold roughly 70% of turns for this provider.
 *
 * Answers are weighed as a whole, not row by row: while a turn streams, each
 * completed markdown block is promoted to its own row, so a 1000-character
 * answer arrives as paragraphs that are each under the threshold. Hydrated
 * history merges them back into one row, which is why the 1278-turn measurement
 * never saw this; live turns do.
 */
function revealOverweightHiddenAnswers(
  items: readonly StreamItem[],
  assistantIndices: readonly number[],
  visibleIndices: Set<number>,
): void {
  for (;;) {
    const hidden = assistantIndices.filter((index) => !visibleIndices.has(index));
    if (hidden.length === 0) return;
    let largest = hidden[0]!;
    let largestLength = -1;
    for (const index of hidden) {
      const group = new Set<number>();
      addLogicalAssistantGroup({
        items,
        assistantIndices,
        terminalIndex: index,
        visibleIndices: group,
      });
      let groupLength = 0;
      for (const member of group) {
        if (!visibleIndices.has(member)) groupLength += assistantTextLength(items[member]);
      }
      if (groupLength > largestLength) {
        largest = index;
        largestLength = groupLength;
      }
    }
    if (largestLength < SUBSTANTIVE_ANSWER_CHARS) return;
    let visibleLength = 0;
    for (const index of visibleIndices) visibleLength += assistantTextLength(items[index]);
    if (largestLength <= visibleLength) return;
    addLogicalAssistantGroup({
      items,
      assistantIndices,
      terminalIndex: largest,
      visibleIndices,
    });
  }
}

/** Folded work and the answers it led to; the next part begins after a long answer. */
interface SegmentPart {
  start: number;
  end: number; // exclusive
  details: StreamItem[];
  answerIndices: number[];
}

/**
 * A long answer closes its part, so work done after it is never counted in a row above it. The
 * short answers of one part share its row.
 */
function splitSegmentParts(
  items: readonly StreamItem[],
  segment: Segment,
  visibleIndices: ReadonlySet<number>,
  isLastOfTurn: boolean,
): SegmentPart[] {
  const lastVisibleIndex = Math.max(-1, ...visibleIndices);
  // What the last segment does after its answer (a compaction, a wake nobody answered) is the
  // end of the conversation as it stands, so it stays on screen.
  const workEnd = isLastOfTurn && lastVisibleIndex >= 0 ? lastVisibleIndex : segment.end;
  const createPart = (start: number): SegmentPart => ({
    start,
    end: segment.end,
    details: [],
    answerIndices: [],
  });
  let part = createPart(segment.start);
  const parts = [part];
  let answerLength = 0;
  for (let index = segment.start; index < segment.end; index += 1) {
    const item = items[index]!;
    if (visibleIndices.has(index)) {
      part.answerIndices.push(index);
      answerLength += assistantTextLength(item);
      if (!visibleIndices.has(index + 1)) {
        if (answerLength >= SUBSTANTIVE_ANSWER_CHARS && index + 1 < segment.end) {
          part.end = index + 1;
          part = createPart(index + 1);
          parts.push(part);
        }
        answerLength = 0;
      }
      continue;
    }
    if (item.kind === "assistant_message" || (isCollapsibleWorkItem(item) && index < workEnd)) {
      part.details.push(item);
    }
  }
  return parts;
}

function getUserIdentity(item: StreamItem): string {
  return item.kind === "user_message"
    ? (item.clientMessageId ?? item.messageId ?? item.id)
    : item.id;
}

function getAnswerIdentity(item: StreamItem): string {
  // Provider message identity survives block promotion and canonical
  // hydration more reliably than a renderer-row id, preserving manual
  // expansion state while the transcript reconciles.
  return item.kind === "assistant_message"
    ? (item.messageId ?? item.blockGroupId ?? item.id)
    : item.id;
}

function getPartDurationMs(
  items: readonly StreamItem[],
  segment: Segment,
  part: SegmentPart,
): number {
  // A later part's work begins when the answer before it was complete.
  const startedAt = part.start === segment.start ? part.start : part.start - 1;
  let endedAt = part.end - 1;
  // The turn clock ignores a wake that led to nothing; see deriveStreamTurnTiming.
  while (endedAt > startedAt && items[endedAt]!.kind === "user_message") endedAt -= 1;
  return Math.max(0, items[endedAt]!.timestamp.getTime() - items[startedAt]!.timestamp.getTime());
}

function createWorkRow(
  items: readonly StreamItem[],
  segment: Segment,
  part: SegmentPart,
): WorkRow | null {
  const details = part.details.filter((item) => !mustRemainVisible(item));
  if (details.length === 0) return null;
  const row = { details, durationMs: getPartDurationMs(items, segment, part) };
  const firstAnswer = items[part.answerIndices[0] ?? -1];
  const lastAnswer = items[part.answerIndices.at(-1) ?? -1];
  if (firstAnswer && lastAnswer) {
    return {
      ...row,
      key: getAnswerIdentity(lastAnswer),
      anchorId: firstAnswer.id,
      side: "above",
      lastAnswerId: lastAnswer.id,
    };
  }
  const anchor = items[part.start === segment.start ? segment.start : part.start - 1]!;
  return {
    ...row,
    key: `${anchor.kind === "user_message" ? getUserIdentity(anchor) : getAnswerIdentity(anchor)}:work`,
    anchorId: anchor.id,
    side: "below",
    lastAnswerId: null,
  };
}

function projectSegment(
  items: readonly StreamItem[],
  segment: Segment,
  isLastOfTurn: boolean,
): { parts: SegmentPart[]; rows: WorkRow[] } {
  if (!segment.hasStart) return { parts: [], rows: [] };
  const assistantIndices = getAssistantIndices(items, segment);
  const lastAssistantIndex = assistantIndices.at(-1);
  let visibleIndices = new Set<number>();
  if (lastAssistantIndex !== undefined) {
    visibleIndices = getFinalGroupIndices(items, assistantIndices, lastAssistantIndex);
    revealOverweightHiddenAnswers(items, assistantIndices, visibleIndices);
  }
  const parts = splitSegmentParts(items, segment, visibleIndices, isLastOfTurn);
  const rows = parts.flatMap((part) => createWorkRow(items, segment, part) ?? []);
  return { parts, rows };
}

function projectTurn(items: readonly StreamItem[], turn: Turn): WorkRow[] {
  const assistantIndices = getAssistantIndices(items, turn);
  if (assistantIndices.length === 0) return [];
  const hasExceptionalOutcome = assistantIndices.some((index) => {
    const assistant = items[index];
    return (
      assistant?.kind === "assistant_message" &&
      (assistant.turnOutcome === "failed" || assistant.turnOutcome === "canceled")
    );
  });
  if (hasExceptionalOutcome) return [];

  const lastSegment = turn.segments.at(-1);
  const segments = turn.segments.map((segment) =>
    projectSegment(items, segment, segment === lastSegment),
  );
  // Loading thoughts, running tools, and loading compaction markers indicate a
  // partial projection even if agent liveness briefly reports idle.
  if (segments.some(({ parts }) => parts.some((part) => part.details.some(isIncompleteDetail)))) {
    return [];
  }
  return segments.flatMap(({ rows }) => rows);
}

export interface CollapsedStreamResult extends WorkSummaries {
  tail: StreamItem[];
  head: StreamItem[];
}

/**
 * Collapse across the tail/head boundary. While a turn is active only settled
 * history collapses (the in-flight turn streams fully); once idle the buffers
 * are folded together so a turn spanning both buffers gets one summary row.
 */
export function collapseCompletedWorkStream(input: {
  tail: StreamItem[];
  head: StreamItem[];
  expandedTurnKeys: ReadonlySet<string>;
  isTurnActive: boolean;
}): CollapsedStreamResult {
  const { expandedTurnKeys, isTurnActive } = input;
  const tail = withoutWaitNotedReplies(input.tail);
  const head = withoutWaitNotedReplies(input.head);
  if (isTurnActive || head.length === 0) {
    const { items, ...summaries } = collapseCompletedWork({
      items: tail,
      expandedTurnKeys,
      keepLastTurnExpanded: isTurnActive,
    });
    return { tail: items, head, ...summaries };
  }
  const headItems = new Set(head);
  const { items, ...summaries } = collapseCompletedWork({
    items: [...tail, ...head],
    expandedTurnKeys,
    keepLastTurnExpanded: false,
  });
  const tailOut: StreamItem[] = [];
  const headOut: StreamItem[] = [];
  for (const item of items) {
    (headItems.has(item) ? headOut : tailOut).push(item);
  }
  return { tail: tailOut, head: headOut, ...summaries };
}

export function collapseCompletedWork(input: {
  items: StreamItem[];
  expandedTurnKeys: ReadonlySet<string>;
  /** Never summarize the trailing settled slice while its turn is active. */
  keepLastTurnExpanded: boolean;
}): CollapsedWorkResult {
  const { items, expandedTurnKeys, keepLastTurnExpanded } = input;
  const summaries = createWorkSummaries();
  const turns = splitTurns(items);
  const hidden = new Set<StreamItem>();
  for (const turn of keepLastTurnExpanded ? turns.slice(0, -1) : turns) {
    for (const row of projectTurn(items, turn)) {
      // A provider can reuse one message id before and after tool activity.
      let key = row.key;
      for (let copy = 2; summaries.workCountByTurnKey.has(key); copy += 1) {
        key = `${row.key}:${copy}`;
      }
      summaries.workCountByTurnKey.set(key, row.details.length);
      summaries.workActivityByTurnKey.set(key, summarizeWorkActivity(row.details));
      summaries.workDurationMsByTurnKey.set(key, row.durationMs);
      (row.side === "above"
        ? summaries.summaryTurnKeyByAssistantId
        : summaries.summaryTurnKeyBelowItemId
      ).set(row.anchorId, key);
      if (row.lastAnswerId) summaries.turnKeyByTurnEndAssistantId.set(row.lastAnswerId, key);
      if (expandedTurnKeys.has(key)) continue;
      for (const item of row.details) hidden.add(item);
    }
  }
  return {
    items: hidden.size === 0 ? items : items.filter((item) => !hidden.has(item)),
    ...summaries,
  };
}
