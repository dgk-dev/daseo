import type {
  AgentProvider,
  AgentTaskState,
  AssistantMessagePhase,
  ToolCallDetail,
} from "@getpaseo/protocol/agent-types";
import type { AgentAttachment, AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { formatAgentInterruptLabel } from "@getpaseo/protocol/agent-interrupt";
import type { AttachmentMetadata } from "@/attachments/types";
import { extractTaskEntriesFromToolCall } from "../utils/tool-call-parsers";
import { splitMarkdownBlocks } from "@/utils/split-markdown-blocks";

/**
 * Simple hash function for deterministic ID generation
 */

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0; // Convert to 32bit integer
  }
  return Math.abs(hash).toString(36);
}

/**
 * Generate a simple unique ID (timestamp + random)
 */
export function generateMessageId(): string {
  return `msg_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
}

function createTimelineId(prefix: string, text: string, timestamp: Date): string {
  return `${prefix}_${timestamp.getTime()}_${simpleHash(text)}`;
}

function createUniqueTimelineId(
  state: StreamItem[],
  prefix: string,
  text: string,
  timestamp: Date,
): string {
  const base = createTimelineId(prefix, text, timestamp);
  // We only ever append new timeline items, and we incorporate the current
  // length as a monotonic suffix, so uniqueness is guaranteed without an O(n)
  // collision scan (important for large hydration snapshots).
  const suffixSeed = state.length;
  return `${base}_${suffixSeed.toString(36)}`;
}

function createAssistantItemId(
  state: StreamItem[],
  messageId: string | undefined,
  text: string,
  timestamp: Date,
  reservedItemIds?: ReadonlySet<string>,
): string {
  if (!messageId) {
    return createUniqueTimelineId(state, "assistant", text, timestamp);
  }

  const isOccupied = (id: string) =>
    reservedItemIds?.has(id) === true || state.some((item) => item.id === id);
  if (!isOccupied(messageId)) {
    return messageId;
  }

  const segmentId = `${messageId}:segment:${timestamp.getTime().toString(36)}`;
  if (!isOccupied(segmentId)) {
    return segmentId;
  }

  let suffix = 1;
  while (isOccupied(`${segmentId}:${suffix.toString(36)}`)) {
    suffix += 1;
  }
  return `${segmentId}:${suffix.toString(36)}`;
}

export type StreamItem =
  | UserMessageItem
  | AssistantMessageItem
  | ThoughtItem
  | ToolCallItem
  | TodoListItem
  | ActivityLogItem
  | CompactionItem;

export type UserMessageImageAttachment = AttachmentMetadata;

export interface UserMessageItem {
  kind: "user_message";
  id: string;
  clientMessageId?: string;
  messageId?: string;
  timelineCursor?: TimelinePosition;
  /** Input accepted into the provider's already-active turn. */
  steering?: boolean;
  /** A Paseo system prompt that triggered the turn, shown as a boundary row instead of a bubble. */
  origin?: "system";
  /** Canonical image count used when image bytes are unavailable after history hydration. */
  imageCount?: number;
  text: string;
  timestamp: Date;
  images?: UserMessageImageAttachment[];
  attachments?: AgentAttachment[];
}

export interface UserMessageInput {
  id?: string;
  clientMessageId?: string;
  messageId?: string;
  timelineCursor?: TimelinePosition;
  steering?: boolean;
  origin?: "system";
  imageCount?: number;
  text: string;
  timestamp: Date;
  images?: UserMessageImageAttachment[];
  attachments?: AgentAttachment[];
}

export function createUserMessage(input: UserMessageInput): UserMessageItem {
  const id = input.id ?? input.clientMessageId ?? input.messageId;
  if (!id) {
    throw new Error("User message identity is required");
  }
  return {
    kind: "user_message",
    id,
    ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
    ...(input.messageId ? { messageId: input.messageId } : {}),
    ...(input.timelineCursor ? { timelineCursor: input.timelineCursor } : {}),
    ...(input.steering ? { steering: true } : {}),
    ...(input.origin === "system" ? { origin: "system" as const } : {}),
    ...((input.imageCount ?? input.images?.length ?? 0) > 0
      ? { imageCount: input.imageCount ?? input.images?.length }
      : {}),
    text: input.text,
    timestamp: input.timestamp,
    ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
    ...(input.attachments && input.attachments.length > 0
      ? { attachments: input.attachments }
      : {}),
  };
}

export function isUnreconciledLocalUserMessage(message: UserMessageItem): boolean {
  return (
    message.clientMessageId !== undefined &&
    message.messageId === undefined &&
    message.timelineCursor === undefined
  );
}

export function appendSubmittedUserMessage(input: {
  tail: StreamItem[];
  head: StreamItem[];
  message: UserMessageItem;
}): { tail: StreamItem[]; head: StreamItem[] } {
  const clientMessageId = input.message.clientMessageId;
  if (!clientMessageId) {
    throw new Error("Submitted user message requires client identity");
  }
  const alreadyExists = [...input.tail, ...input.head].some(
    (item) => item.kind === "user_message" && item.clientMessageId === clientMessageId,
  );
  if (alreadyExists) {
    throw new Error(`Submitted user message already exists: ${clientMessageId}`);
  }
  return input.head.length > 0
    ? { tail: input.tail, head: [...input.head, input.message] }
    : { tail: [...input.tail, input.message], head: input.head };
}

export function removeSubmittedUserMessage(input: {
  tail: StreamItem[];
  head: StreamItem[];
  clientMessageId: string;
}): { tail: StreamItem[]; head: StreamItem[] } {
  const remove = (items: StreamItem[]) => {
    const next = items.filter(
      (item) =>
        item.kind !== "user_message" ||
        item.clientMessageId !== input.clientMessageId ||
        !isUnreconciledLocalUserMessage(item),
    );
    return next.length === items.length ? items : next;
  };
  return { tail: remove(input.tail), head: remove(input.head) };
}

// COMPAT(userMessageClientId): added in v0.2.0, remove after 2027-01-20 once the
// supported daemon floor emits clientMessageId on submitted user messages. Until then a
// locally submitted row (clientMessageId, no messageId) and its canonical twin from an
// old daemon (messageId, no clientMessageId) share no identifier, so canonical ingestion
// may match an explicit local candidate by the id supplied over the wire or by text.
function matchesLegacyCanonicalUserMessage(
  submitted: UserMessageItem,
  canonical: UserMessageItem,
): boolean {
  if (submitted.clientMessageId === undefined || submitted.messageId !== undefined) return false;
  if (canonical.messageId === undefined) return false;
  return canonical.messageId === submitted.clientMessageId || canonical.text === submitted.text;
}

type UserMessageMatchPolicy = "canonical-incoming" | "handoff";

function matchesUserMessage(
  existing: UserMessageItem,
  incoming: UserMessageItem,
  policy: UserMessageMatchPolicy,
): boolean {
  if (existing.clientMessageId && incoming.clientMessageId) {
    return existing.clientMessageId === incoming.clientMessageId;
  }
  if (existing.messageId && incoming.messageId) {
    return existing.messageId === incoming.messageId;
  }
  if (matchesLegacyCanonicalUserMessage(existing, incoming)) return true;
  return policy === "handoff" && matchesLegacyCanonicalUserMessage(incoming, existing);
}

export function upsertUserMessage(
  items: StreamItem[],
  incoming: UserMessageItem,
  insertAt = items.length,
): StreamItem[] {
  return produceUserMessage(items, incoming, insertAt, "existing").items;
}

type UserMessagePresentationPolicy = "existing" | "incoming";

interface UserMessageProductionResult {
  items: StreamItem[];
  index: number;
  message: UserMessageItem;
  matched: boolean;
}

function mergeMatchedUserMessage(
  existing: UserMessageItem,
  incoming: UserMessageItem,
  presentation: UserMessageItem,
): UserMessageItem {
  return createUserMessage({
    ...presentation,
    clientMessageId: incoming.clientMessageId ?? existing.clientMessageId,
    messageId: incoming.messageId ?? existing.messageId,
    timelineCursor: incoming.timelineCursor ?? existing.timelineCursor,
    steering: incoming.steering ?? existing.steering,
    origin: incoming.origin ?? existing.origin,
    imageCount: incoming.imageCount ?? existing.imageCount ?? existing.images?.length,
    images: presentation.images ?? existing.images ?? incoming.images,
    attachments: presentation.attachments ?? existing.attachments ?? incoming.attachments,
  });
}

function userMessagesSharePresentation(left: UserMessageItem, right: UserMessageItem): boolean {
  return (
    left.id === right.id &&
    left.clientMessageId === right.clientMessageId &&
    left.messageId === right.messageId &&
    left.timelineCursor === right.timelineCursor &&
    left.steering === right.steering &&
    left.origin === right.origin &&
    left.imageCount === right.imageCount &&
    left.text === right.text &&
    left.timestamp === right.timestamp &&
    left.images === right.images &&
    left.attachments === right.attachments
  );
}

function produceUserMessage(
  items: StreamItem[],
  incoming: UserMessageItem,
  insertAt: number | null,
  presentationPolicy: UserMessagePresentationPolicy,
  matchPolicy: UserMessageMatchPolicy = "canonical-incoming",
): UserMessageProductionResult {
  const index = items.findIndex(
    (item) => item.kind === "user_message" && matchesUserMessage(item, incoming, matchPolicy),
  );
  if (index < 0) {
    if (insertAt === null) {
      return { items, index: -1, message: incoming, matched: false };
    }
    return {
      items: [...items.slice(0, insertAt), incoming, ...items.slice(insertAt)],
      index: insertAt,
      message: incoming,
      matched: false,
    };
  }

  const existing = items[index];
  if (!existing || existing.kind !== "user_message") {
    throw new Error("User message upsert matched a non-user row");
  }
  const presentation = presentationPolicy === "incoming" ? incoming : existing;
  const merged = mergeMatchedUserMessage(existing, incoming, presentation);
  if (userMessagesSharePresentation(existing, merged)) {
    return { items, index, message: existing, matched: true };
  }
  const next = [...items];
  next[index] = merged;
  return { items: next, index, message: merged, matched: true };
}

export interface UserMessageStreamUpsertInput {
  tail: StreamItem[];
  head: StreamItem[];
  message: UserMessageItem;
  insert: "tail" | "head" | "prepend-tail" | "none";
  presentation: UserMessagePresentationPolicy;
  matchPolicy?: UserMessageMatchPolicy;
}

export interface UserMessageStreamUpsertResult extends ApplyStreamEventResult {
  location: {
    lane: "tail" | "head";
    index: number;
    message: UserMessageItem;
    matched: boolean;
  } | null;
}

export function upsertUserMessageAcrossStream(
  input: UserMessageStreamUpsertInput,
): UserMessageStreamUpsertResult {
  const tailResult = produceUserMessage(
    input.tail,
    input.message,
    null,
    input.presentation,
    input.matchPolicy,
  );
  if (tailResult.matched) {
    return {
      tail: tailResult.items,
      head: input.head,
      changedTail: tailResult.items !== input.tail,
      changedHead: false,
      location: {
        lane: "tail",
        index: tailResult.index,
        message: tailResult.message,
        matched: true,
      },
    };
  }
  const headResult = produceUserMessage(
    input.head,
    input.message,
    null,
    input.presentation,
    input.matchPolicy,
  );
  if (headResult.matched) {
    return {
      tail: input.tail,
      head: headResult.items,
      changedTail: false,
      changedHead: headResult.items !== input.head,
      location: {
        lane: "head",
        index: headResult.index,
        message: headResult.message,
        matched: true,
      },
    };
  }
  if (input.insert === "none") {
    return {
      tail: input.tail,
      head: input.head,
      changedTail: false,
      changedHead: false,
      location: null,
    };
  }
  if (input.insert === "head") {
    const inserted = produceUserMessage(
      input.head,
      input.message,
      input.head.length,
      input.presentation,
      input.matchPolicy,
    );
    return {
      tail: input.tail,
      head: inserted.items,
      changedTail: false,
      changedHead: true,
      location: {
        lane: "head",
        index: inserted.index,
        message: inserted.message,
        matched: false,
      },
    };
  }
  const inserted = produceUserMessage(
    input.tail,
    input.message,
    input.insert === "prepend-tail" ? 0 : input.tail.length,
    input.presentation,
    input.matchPolicy,
  );
  return {
    tail: inserted.items,
    head: input.head,
    changedTail: true,
    changedHead: false,
    location: {
      lane: "tail",
      index: inserted.index,
      message: inserted.message,
      matched: false,
    },
  };
}

function isUnconfirmed(item: StreamItem): item is UserMessageItem {
  return item.kind === "user_message" && isUnreconciledLocalUserMessage(item);
}

/**
 * Puts a recorded message behind every row that began before it was recorded. A message still
 * waiting for its own row has no seq, so only the time it was sent counts: one sent earlier stays
 * above however long it has been waiting, one sent later goes below.
 */
function placeCanonicalUserMessage(
  others: readonly StreamItem[],
  message: UserMessageItem,
  previousIndex: number,
): StreamItem[] {
  const position = message.timelineCursor;
  const firstNewer = position
    ? others.findIndex((item) => (getStartSeq(item, position.epoch) ?? -1) > position.seq)
    : -1;
  const insertAt = firstNewer < 0 ? others.length : firstNewer;
  const sentAt = message.timestamp.getTime();
  const above: StreamItem[] = [];
  const sentEarlier: StreamItem[] = [];
  const sentLater: StreamItem[] = [];
  const below: StreamItem[] = [];
  others.forEach((item, index) => {
    const isAbove = index < insertAt;
    if (!isUnconfirmed(item)) {
      (isAbove ? above : below).push(item);
      return;
    }
    const delta = item.timestamp.getTime() - sentAt;
    const wasSentLater = delta > 0 || (delta === 0 && index >= previousIndex);
    if (wasSentLater) (isAbove ? sentLater : below).push(item);
    else (isAbove ? above : sentEarlier).push(item);
  });
  return [...above, ...sentEarlier, message, ...sentLater, ...below];
}

function upsertCanonicalUserMessageInTail(
  tail: StreamItem[],
  message: UserMessageItem,
  insertWhenUnmatched: boolean,
  placement: "preserve-existing" | "event-order",
): Pick<UserMessageProductionResult, "items" | "message" | "matched"> {
  const produced = produceUserMessage(tail, message, null, "existing");
  if (!insertWhenUnmatched) return produced;
  if (!produced.matched) {
    return {
      items: placeCanonicalUserMessage(tail, produced.message, tail.length),
      message: produced.message,
      matched: false,
    };
  }
  if (placement === "preserve-existing" && !message.timelineCursor) return produced;
  const others = [
    ...produced.items.slice(0, produced.index),
    ...produced.items.slice(produced.index + 1),
  ];
  return {
    items: placeCanonicalUserMessage(others, produced.message, produced.index),
    message: produced.message,
    matched: true,
  };
}

/** Which freshly loaded rows stood above, and which below, a message that is still unconfirmed. */
function createSentPositionTest(
  message: UserMessageItem,
  previous: readonly StreamItem[],
): (item: StreamItem) => boolean {
  const messageIndex = previous.findIndex((item) => item.id === message.id);
  const above = new Set<string>();
  const below = new Set<string>();
  const lastSeqAbove = new Map<string, number>();
  const firstSeqBelow = new Map<string, number>();
  previous.forEach((item, index) => {
    if (messageIndex < 0 || index === messageIndex || isUnconfirmed(item)) return;
    const isAbove = index < messageIndex;
    (isAbove ? above : below).add(item.id);
    const epoch = item.timelineCursor?.epoch;
    const seq = epoch === undefined ? null : getStartSeq(item, epoch);
    if (epoch === undefined || seq === null) return;
    if (isAbove) lastSeqAbove.set(epoch, Math.max(lastSeqAbove.get(epoch) ?? seq, seq));
    else firstSeqBelow.set(epoch, Math.min(firstSeqBelow.get(epoch) ?? seq, seq));
  });
  return (item) => {
    if (above.has(item.id)) return true;
    if (below.has(item.id)) return false;
    const epoch = item.timelineCursor?.epoch;
    const seq = epoch === undefined ? null : getStartSeq(item, epoch);
    if (epoch !== undefined && seq !== null) {
      if (seq <= (lastSeqAbove.get(epoch) ?? -1)) return true;
      if (seq >= (firstSeqBelow.get(epoch) ?? Number.POSITIVE_INFINITY)) return false;
    }
    return item.timestamp.getTime() <= message.timestamp.getTime();
  };
}

/**
 * Puts messages the daemon has not recorded back among freshly loaded rows, in the order they
 * were sent. Rows that already stood above or below a message stay on their side; a row this app
 * had not loaded goes by time.
 */
export function insertUnconfirmedUserMessages(input: {
  tail: StreamItem[];
  head: StreamItem[];
  unconfirmed: readonly UserMessageItem[];
  previousTail: readonly StreamItem[];
  previousHead: readonly StreamItem[];
}): { tail: StreamItem[]; head: StreamItem[] } {
  let { tail, head } = input;
  if (input.unconfirmed.length === 0) return { tail, head };
  const previous = [...input.previousTail, ...input.previousHead];
  const inSentOrder = [...input.unconfirmed].sort(
    (left, right) => left.timestamp.getTime() - right.timestamp.getTime(),
  );
  for (const message of inSentOrder) {
    const loaded = [...tail, ...head];
    const insertAt = loaded.findLastIndex(createSentPositionTest(message, previous)) + 1;
    const wasInHead = input.previousHead.some((item) => item.id === message.id);
    if (insertAt > tail.length || (insertAt === loaded.length && wasInHead)) {
      const headIndex = insertAt - tail.length;
      head = [...head.slice(0, headIndex), message, ...head.slice(headIndex)];
    } else {
      tail = [...tail.slice(0, insertAt), message, ...tail.slice(insertAt)];
    }
  }
  return { tail, head };
}

export interface CanonicalStreamReplacementInput {
  canonical: StreamItem[];
  previousTail: StreamItem[];
  previousHead: StreamItem[];
  sendingClientMessageIds: readonly string[];
  preserveContinuity: boolean;
  canonicalCoverage: { epoch: string; endSeq: number | null };
}

export interface CanonicalStreamReplacementResult {
  tail: StreamItem[];
  head: StreamItem[];
  acknowledgedClientMessageIds: string[];
}

function isAfterCanonicalCoverage(
  position: TimelinePosition,
  coverage: CanonicalStreamReplacementInput["canonicalCoverage"],
): boolean {
  return (
    position.epoch === coverage.epoch &&
    (coverage.endSeq === null || position.seq > coverage.endSeq)
  );
}

function removeUserMessageAt(items: UserMessageItem[], index: number): UserMessageItem[] {
  return [...items.slice(0, index), ...items.slice(index + 1)];
}

function mergeRetainedLifecycleItem(tail: StreamItem[], retained: StreamItem): StreamItem[] | null {
  if (!retained.timelineCursor) {
    return null;
  }
  if (isAgentToolCallItem(retained)) {
    const tailIndex = findExistingAgentToolCallIndex(tail, retained.payload.data.callId);
    const existing = tail[tailIndex];
    if (tailIndex < 0 || !existing || !isAgentToolCallItem(existing)) {
      return null;
    }
    const next = [...tail];
    next[tailIndex] = mergeAgentToolCallItem(
      existing,
      retained.payload.data,
      retained.timestamp,
      retained.timelineCursor,
    );
    return next;
  }
  if (retained.kind === "todo_list") {
    const tailIndex = tail.length - 1;
    const existing = tail[tailIndex];
    if (!existing || existing.kind !== "todo_list" || existing.provider !== retained.provider) {
      return null;
    }
    const next = [...tail];
    next[tailIndex] = {
      ...existing,
      ...advanceTo(existing, retained.timelineCursor),
      timestamp: retained.timestamp,
      items: retained.items,
    };
    return next;
  }
  if (retained.kind === "compaction" && retained.status === "completed") {
    return mergeRetainedCompaction(tail, retained);
  }
  return null;
}

/**
 * Same merge as `reduceTimelineCompaction`, on the canonical-replacement path:
 * the surviving row is the completion marker, so it takes the retained row's
 * position and time while the loading row's time stays the duration anchor.
 */
function mergeRetainedCompaction(
  tail: StreamItem[],
  retained: CompactionItem,
): StreamItem[] | null {
  const tailIndex = tail.findLastIndex(
    (item) => item.kind === "compaction" && item.status === "loading",
  );
  const existing = tail[tailIndex];
  if (tailIndex < 0 || !existing || existing.kind !== "compaction") {
    return null;
  }
  const turnId = retained.turnId ?? existing.turnId;
  const next = [...tail];
  next[tailIndex] = {
    ...existing,
    ...advanceTo(existing, retained.timelineCursor),
    timestamp: retained.timestamp,
    startedAt: existing.startedAt ?? existing.timestamp,
    status: "completed",
    trigger: retained.trigger ?? existing.trigger,
    preTokens: retained.preTokens ?? existing.preTokens,
    ...(turnId ? { turnId } : {}),
    ...(retained.outcome ? { outcome: retained.outcome } : {}),
    ...(retained.error ? { error: retained.error } : {}),
  };
  return next;
}

function reconcileReplacementHeadAgainstTail(
  tail: StreamItem[],
  retainedHead: StreamItem[],
): { tail: StreamItem[]; head: StreamItem[] } {
  let reconciledTail = tail;
  const reconciledHeadIndexes = new Set<number>();
  for (const [headIndex, item] of retainedHead.entries()) {
    const nextTail = mergeRetainedLifecycleItem(reconciledTail, item);
    if (!nextTail) {
      continue;
    }
    reconciledTail = nextTail;
    reconciledHeadIndexes.add(headIndex);
  }

  const tailIds = new Set(reconciledTail.map((item) => item.id));
  return {
    tail: reconciledTail,
    head: retainedHead.filter(
      (item, index) =>
        !reconciledHeadIndexes.has(index) &&
        (item.kind === "assistant_message" || !tailIds.has(item.id)),
    ),
  };
}

function preserveReplacementHead(
  tail: StreamItem[],
  currentHead: StreamItem[],
  preserveContinuity: boolean,
  sendingClientMessageIds: ReadonlySet<string>,
  canonicalCoverage: CanonicalStreamReplacementInput["canonicalCoverage"],
): CanonicalStreamReplacementResult {
  const canonicalTailAssistant = tail.at(-1);
  const retainedHead = preserveContinuity
    ? currentHead.filter(
        (item) =>
          !item.timelineCursor ||
          isAfterCanonicalCoverage(item.timelineCursor, canonicalCoverage) ||
          (item.kind === "assistant_message" &&
            canonicalTailAssistant?.kind === "assistant_message" &&
            item.text.startsWith(canonicalTailAssistant.text)),
      )
    : currentHead.filter(
        (item) =>
          item.kind === "user_message" &&
          item.clientMessageId !== undefined &&
          sendingClientMessageIds.has(item.clientMessageId),
      );
  const { tail: reconciledTail, head: unreconciledHead } = reconcileReplacementHeadAgainstTail(
    tail,
    retainedHead,
  );
  const liveAssistantIndex = unreconciledHead[0]?.kind === "assistant_message" ? 0 : -1;
  if (liveAssistantIndex < 0) {
    return { tail: reconciledTail, head: unreconciledHead, acknowledgedClientMessageIds: [] };
  }

  const liveAssistant = unreconciledHead[liveAssistantIndex];
  const tailAssistant = reconciledTail.at(-1);
  if (
    liveAssistant.kind !== "assistant_message" ||
    !tailAssistant ||
    tailAssistant.kind !== "assistant_message"
  ) {
    return { tail: reconciledTail, head: unreconciledHead, acknowledgedClientMessageIds: [] };
  }

  const hasNewerCursor =
    liveAssistant.timelineCursor !== undefined &&
    tailAssistant.timelineCursor !== undefined &&
    liveAssistant.timelineCursor.epoch === tailAssistant.timelineCursor.epoch &&
    liveAssistant.timelineCursor.seq > tailAssistant.timelineCursor.seq;
  const hasMatchingProviderMessageId =
    liveAssistant.messageId !== undefined && liveAssistant.messageId === tailAssistant.messageId;
  const hasIdlessTextContinuation =
    liveAssistant.messageId === undefined &&
    tailAssistant.messageId === undefined &&
    liveAssistant.text.startsWith(tailAssistant.text);
  const isNewerContinuation =
    hasNewerCursor && (hasMatchingProviderMessageId || hasIdlessTextContinuation);
  if (isNewerContinuation) {
    const text = liveAssistant.text.startsWith(tailAssistant.text)
      ? liveAssistant.text
      : `${tailAssistant.text}${liveAssistant.text}`;
    const head = [
      ...unreconciledHead.slice(0, liveAssistantIndex),
      { ...liveAssistant, text },
      ...unreconciledHead.slice(liveAssistantIndex + 1),
    ];
    return {
      tail: reconciledTail.slice(0, -1),
      head,
      acknowledgedClientMessageIds: [],
    };
  }
  if (!liveAssistant.text.startsWith(tailAssistant.text)) {
    return { tail: reconciledTail, head: unreconciledHead, acknowledgedClientMessageIds: [] };
  }

  const head = [
    ...unreconciledHead.slice(0, liveAssistantIndex),
    { ...liveAssistant, text: tailAssistant.text },
    ...unreconciledHead.slice(liveAssistantIndex + 1),
  ];
  return {
    tail: reconciledTail.slice(0, -1),
    head,
    acknowledgedClientMessageIds: [],
  };
}

interface AssistantTurnOutcomeDescriptor {
  assistant: AssistantMessageItem;
  user: UserMessageItem | null;
}

function collectAssistantTurnOutcomes(
  items: readonly StreamItem[],
): AssistantTurnOutcomeDescriptor[] {
  const outcomes: AssistantTurnOutcomeDescriptor[] = [];
  let currentUser: UserMessageItem | null = null;
  for (const item of items) {
    if (item.kind === "user_message") {
      currentUser = item;
      continue;
    }
    if (item.kind === "assistant_message" && item.turnOutcome) {
      outcomes.push({ assistant: item, user: currentUser });
    }
  }
  return outcomes;
}

function scoreMatchingUser(previous: UserMessageItem, candidate: UserMessageItem): number {
  if (previous.messageId && previous.messageId === candidate.messageId) return 120;
  if (previous.clientMessageId && previous.clientMessageId === candidate.clientMessageId)
    return 120;
  if (previous.id === candidate.id) return 100;
  if (previous.text !== candidate.text) return 0;
  return previous.timestamp.getTime() === candidate.timestamp.getTime() ? 80 : 50;
}

function findMatchingCanonicalUserIndex(
  items: readonly StreamItem[],
  previous: UserMessageItem,
): number {
  let bestIndex = -1;
  let bestScore = 0;
  let bestTimestampDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item?.kind !== "user_message") continue;
    const score = scoreMatchingUser(previous, item);
    const timestampDistance = Math.abs(item.timestamp.getTime() - previous.timestamp.getTime());
    if (score > bestScore || (score === bestScore && timestampDistance < bestTimestampDistance)) {
      bestIndex = index;
      bestScore = score;
      bestTimestampDistance = timestampDistance;
    }
  }
  return bestIndex;
}

function getAssistantIndexesInTurn(items: readonly StreamItem[], userIndex: number): number[] {
  const indexes: number[] = [];
  const start = userIndex >= 0 ? userIndex + 1 : 0;
  for (let index = start; index < items.length; index += 1) {
    const item = items[index]!;
    if (userIndex >= 0 && item.kind === "user_message") break;
    if (item.kind === "assistant_message") indexes.push(index);
  }
  return indexes;
}

function scoreMatchingAssistant(
  previous: AssistantMessageItem,
  candidate: AssistantMessageItem,
): number {
  if (
    previous.timelineCursor &&
    candidate.timelineCursor &&
    previous.timelineCursor.epoch === candidate.timelineCursor.epoch &&
    previous.timelineCursor.seq === candidate.timelineCursor.seq
  ) {
    return 140;
  }
  if (previous.id === candidate.id) return 130;
  const sameText = previous.text === candidate.text;
  const containsText =
    previous.text.length > 0 &&
    (candidate.text.includes(previous.text) || previous.text.includes(candidate.text));
  if (previous.messageId && previous.messageId === candidate.messageId) {
    if (sameText) return 120;
    if (containsText) return 110;
    return 90;
  }
  if (sameText && previous.timestamp.getTime() === candidate.timestamp.getTime()) return 100;
  if (sameText) return 70;
  return containsText ? 50 : 0;
}

function findOutcomeTargetIndex(input: {
  canonical: readonly StreamItem[];
  descriptor: AssistantTurnOutcomeDescriptor;
  claimedIndexes: ReadonlySet<number>;
}): number {
  const userIndex = input.descriptor.user
    ? findMatchingCanonicalUserIndex(input.canonical, input.descriptor.user)
    : -1;
  const assistantIndexes = getAssistantIndexesInTurn(input.canonical, userIndex).filter(
    (index) => !input.claimedIndexes.has(index),
  );
  let bestIndex = -1;
  let bestScore = 0;
  for (const index of assistantIndexes) {
    const candidate = input.canonical[index];
    if (candidate?.kind !== "assistant_message") continue;
    const score = scoreMatchingAssistant(input.descriptor.assistant, candidate);
    if (score >= bestScore) {
      bestIndex = index;
      bestScore = score;
    }
  }
  // A matched user boundary is stronger evidence than provider-specific text
  // chunking, so its final assistant is the safe fallback after projection.
  if (bestIndex < 0 && userIndex >= 0) return assistantIndexes.at(-1) ?? -1;
  // A partial canonical page without the prior user boundary needs strong
  // provider identity; repeated generic text such as “Done” is not enough.
  if (userIndex < 0 && bestScore < 90) return -1;
  return bestIndex;
}

function preserveAssistantTurnOutcomes(
  previous: readonly StreamItem[],
  canonical: StreamItem[],
): StreamItem[] {
  const descriptors = collectAssistantTurnOutcomes(previous);
  if (descriptors.length === 0) return canonical;

  let next = canonical;
  const claimedIndexes = new Set<number>();
  for (const descriptor of descriptors) {
    const targetIndex = findOutcomeTargetIndex({
      canonical: next,
      descriptor,
      claimedIndexes,
    });
    if (targetIndex < 0) continue;
    const target = next[targetIndex];
    if (!target || target.kind !== "assistant_message") continue;
    claimedIndexes.add(targetIndex);
    if (target.turnOutcome === descriptor.assistant.turnOutcome) continue;
    if (next === canonical) next = [...canonical];
    next[targetIndex] = { ...target, turnOutcome: descriptor.assistant.turnOutcome };
  }
  return next;
}

export function replaceWithCanonicalStream(
  input: CanonicalStreamReplacementInput,
): CanonicalStreamReplacementResult {
  const sendingClientMessageIds = new Set(input.sendingClientMessageIds);
  let unmatchedTailMessages = input.previousTail.filter(
    (item): item is UserMessageItem =>
      item.kind === "user_message" && item.clientMessageId !== undefined,
  );
  let nextHead = input.previousHead;
  const nextTail: StreamItem[] = [];
  const acknowledgedClientMessageIds = new Set<string>();

  for (const item of input.canonical) {
    if (item.kind !== "user_message") {
      nextTail.push(item);
      continue;
    }

    const tailResult = produceUserMessage(unmatchedTailMessages, item, null, "existing");
    if (tailResult.matched) {
      unmatchedTailMessages = removeUserMessageAt(unmatchedTailMessages, tailResult.index);
      nextTail.push(tailResult.message);
      if (tailResult.message.clientMessageId) {
        acknowledgedClientMessageIds.add(tailResult.message.clientMessageId);
      }
      continue;
    }

    const headResult = produceUserMessage(nextHead, item, null, "existing");
    if (headResult.matched) {
      nextHead = [
        ...headResult.items.slice(0, headResult.index),
        ...headResult.items.slice(headResult.index + 1),
      ];
      nextTail.push(headResult.message);
      if (headResult.message.clientMessageId) {
        acknowledgedClientMessageIds.add(headResult.message.clientMessageId);
      }
      continue;
    }

    nextTail.push(item);
  }

  const retainedTailMessages: UserMessageItem[] = [];
  const unconfirmed: UserMessageItem[] = [];
  const isStillSending = (message: UserMessageItem) =>
    message.clientMessageId !== undefined && sendingClientMessageIds.has(message.clientMessageId);
  for (const local of unmatchedTailMessages) {
    const preserveLocal = input.preserveContinuity
      ? isUnreconciledLocalUserMessage(local)
      : isStillSending(local);
    if (preserveLocal) {
      unconfirmed.push(local);
    } else if (
      input.preserveContinuity &&
      local.timelineCursor &&
      isAfterCanonicalCoverage(local.timelineCursor, input.canonicalCoverage)
    ) {
      retainedTailMessages.push(local);
    }
  }
  const unconfirmedHead = nextHead.filter(isUnconfirmed);
  unconfirmed.push(
    ...unconfirmedHead.filter((item) => input.preserveContinuity || isStillSending(item)),
  );
  nextHead = [...retainedTailMessages, ...nextHead.filter((item) => !isUnconfirmed(item))];

  const outcomePreservedTail = preserveAssistantTurnOutcomes(
    [...input.previousTail, ...input.previousHead],
    nextTail,
  );
  const replacement = preserveReplacementHead(
    outcomePreservedTail,
    nextHead,
    input.preserveContinuity,
    sendingClientMessageIds,
    input.canonicalCoverage,
  );
  return {
    ...insertUnconfirmedUserMessages({
      ...replacement,
      unconfirmed,
      previousTail: input.previousTail,
      previousHead: input.previousHead,
    }),
    acknowledgedClientMessageIds: [...acknowledgedClientMessageIds],
  };
}

export type AssistantTurnOutcome = "completed" | "failed" | "canceled";

export interface AssistantMessageItem {
  kind: "assistant_message";
  id: string;
  messageId?: string;
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
  text: string;
  timestamp: Date;
  blockGroupId?: string;
  blockIndex?: number;
  /** Provider-authored distinction between interim commentary and a final answer. */
  phase?: AssistantMessagePhase;
  /** Terminal state for the turn ending at this assistant item, when observed live. */
  turnOutcome?: AssistantTurnOutcome;
}

export interface TimelinePosition {
  epoch: string;
  seq: number;
  /** Never stored in a cursor (`startAt` splits it off), and the compiler refuses a mix-up. */
  firstSeq?: never;
}

/** The position of an incoming row; a projected row can cover a range that ends at `seq`. */
export interface IncomingTimelinePosition {
  epoch: string;
  seq: number;
  firstSeq?: number;
}

/**
 * `timelineCursor` moves with every update of a row (a further text chunk, a tool result), while
 * the row keeps the place where it began. `firstSeq` remembers that beginning, and it alone
 * decides which rows stand above a message. It is absent on a row that was never updated.
 */
interface TimelineRowPosition {
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
}

function startAt(cursor: IncomingTimelinePosition | undefined): TimelineRowPosition {
  if (!cursor) return {};
  const { epoch, seq, firstSeq } = cursor;
  return {
    timelineCursor: { epoch, seq },
    ...(firstSeq !== undefined && firstSeq < seq ? { firstSeq } : {}),
  };
}

/** Moves a row's cursor to an update of it and keeps the seq where the row began. */
export function advanceTo(
  existing: TimelineRowPosition,
  cursor: IncomingTimelinePosition | undefined,
): TimelineRowPosition {
  if (!cursor) return {};
  const previous = existing.timelineCursor;
  const began = previous?.epoch === cursor.epoch ? (existing.firstSeq ?? previous.seq) : undefined;
  return startAt({ epoch: cursor.epoch, seq: cursor.seq, firstSeq: began });
}

function getStartSeq(item: StreamItem, epoch: string): number | null {
  if (item.timelineCursor?.epoch !== epoch) return null;
  return ("firstSeq" in item ? item.firstSeq : undefined) ?? item.timelineCursor.seq;
}

/** Sort key of a loaded row: where it began, and last for a row the daemon has not recorded. */
export function getRowOrder(item: StreamItem): number {
  const cursor = item.timelineCursor;
  return cursor ? (getStartSeq(item, cursor.epoch) ?? cursor.seq) : Number.POSITIVE_INFINITY;
}

export type ThoughtStatus = "loading" | "ready";

export interface ThoughtItem {
  kind: "thought";
  id: string;
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
  text: string;
  timestamp: Date;
  status: ThoughtStatus;
}

export type OrchestratorToolCallStatus = "executing" | "completed" | "failed";
export type AgentToolCallStatus = "running" | "completed" | "failed" | "canceled";

interface OrchestratorToolCallData {
  toolCallId: string;
  toolName: string;
  arguments: unknown;
  result?: unknown;
  error?: unknown;
  status: OrchestratorToolCallStatus;
}

export interface AgentToolCallData {
  provider: AgentProvider;
  callId: string;
  name: string;
  status: AgentToolCallStatus;
  error: unknown;
  detail: ToolCallDetail;
  metadata?: Record<string, unknown>;
}

export type ToolCallPayload =
  | { source: "agent"; data: AgentToolCallData }
  | { source: "orchestrator"; data: OrchestratorToolCallData };

export interface ToolCallItem {
  kind: "tool_call";
  id: string;
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
  timestamp: Date;
  payload: ToolCallPayload;
}

export type AgentToolCallItem = ToolCallItem & {
  payload: { source: "agent"; data: AgentToolCallData };
};

export function isAgentToolCallItem(item: StreamItem): item is AgentToolCallItem {
  return item.kind === "tool_call" && item.payload.source === "agent";
}

type ActivityLogType = "system" | "info" | "success" | "error";

export interface ActivityLogItem {
  kind: "activity_log";
  id: string;
  timelineCursor?: TimelinePosition;
  timestamp: Date;
  activityType: ActivityLogType;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface CompactionItem {
  kind: "compaction";
  id: string;
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
  timestamp: Date;
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
  /**
   * Turn that owns this compaction, when one does. A manual `/compact` runs
   * out of band with no foreground turn, and a row without an owner is the
   * daemon's to terminate — the app must not close it when an unrelated turn
   * ends.
   */
  turnId?: string;
  /** Start of the compaction, kept when the completed event merges in place. */
  startedAt?: Date;
  /** Absent on a completed row means the compaction succeeded. */
  outcome?: "failed" | "canceled";
  error?: string;
}

export interface TodoEntry {
  text: string;
  completed: boolean;
  id?: string;
  status?: "pending" | "in_progress" | "completed";
  activeForm?: string;
  /** Daseo delta 95: a held, waiting-for-a-decision, or dropped task. */
  state?: AgentTaskState;
  note?: string;
}

export type TaskActivity =
  | { type: "created"; count: number }
  | { type: "added" | "started" | "completed"; task: string };

export interface TodoListItem {
  kind: "todo_list";
  id: string;
  timelineCursor?: TimelinePosition;
  firstSeq?: number;
  timestamp: Date;
  provider: AgentProvider;
  items: TodoEntry[];
  activity: TaskActivity;
}

export type StreamUpdateSource = "live" | "canonical";

interface StreamUpdateOptions {
  source?: StreamUpdateSource;
  reservedItemIds?: ReadonlySet<string>;
  timelineCursor?: IncomingTimelinePosition;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeChunk(text: string): { chunk: string; hasContent: boolean } {
  if (!text) {
    return { chunk: "", hasContent: false };
  }
  const chunk = text.replace(/\r/g, "");
  if (!chunk) {
    return { chunk: "", hasContent: false };
  }
  return { chunk, hasContent: /\S/.test(chunk) };
}

function markThoughtReady(item: ThoughtItem): ThoughtItem {
  if (item.status === "ready") {
    return item;
  }
  return {
    ...item,
    status: "ready",
  };
}

export function handoffCreatedAgentUserMessageToStream(params: {
  tail: StreamItem[];
  head: StreamItem[];
  message: UserMessageItem;
}): ApplyStreamEventResult {
  const hasUserBoundary = [...params.tail, ...params.head].some(
    (item) => item.kind === "user_message",
  );
  return upsertUserMessageAcrossStream({
    ...params,
    // A new provider can stream output before the draft-create response hands
    // the first prompt to the agent pane. Without an existing user boundary,
    // keep that prompt in front of the early output on web and native streams.
    insert: hasUserBoundary ? "tail" : "prepend-tail",
    presentation: "incoming",
    matchPolicy: "handoff",
  });
}

function hasUserMessagePresentation(input: {
  hasText: boolean;
  imageCount?: number;
  attachments?: readonly AgentAttachment[];
}): boolean {
  return input.hasText || (input.imageCount ?? 0) > 0 || (input.attachments?.length ?? 0) > 0;
}

function appendUserMessage(
  state: StreamItem[],
  text: string,
  timestamp: Date,
  _source: StreamUpdateSource,
  messageId?: string,
  clientMessageId?: string,
  steering?: boolean,
  timelineCursor?: TimelinePosition,
  imageCount?: number,
  attachments?: AgentAttachment[],
  origin?: "system",
): StreamItem[] {
  const { chunk, hasContent } = normalizeChunk(text);
  if (!hasUserMessagePresentation({ hasText: hasContent, imageCount, attachments })) {
    return state;
  }

  const chunkSeed = chunk.trim() || "attachment";
  const nextItem = createUserMessage({
    id: messageId ?? createUniqueTimelineId(state, "user", chunkSeed, timestamp),
    clientMessageId,
    messageId,
    timelineCursor,
    steering,
    origin,
    imageCount,
    text: chunk,
    timestamp,
    attachments,
  });
  return upsertUserMessage(state, nextItem);
}

function applyAssistantPhase(
  state: StreamItem[],
  messageId: string | undefined,
  phase: AssistantMessagePhase,
): StreamItem[] {
  let fallbackIndex = -1;
  if (messageId === undefined) {
    for (let index = state.length - 1; index >= 0; index -= 1) {
      if (state[index]?.kind === "assistant_message") {
        fallbackIndex = index;
        break;
      }
    }
  }

  let changed = false;
  const next = state.map((item, index) => {
    const matches =
      item.kind === "assistant_message" &&
      (messageId !== undefined ? item.messageId === messageId : index === fallbackIndex);
    if (!matches || item.phase === phase) return item;
    changed = true;
    return { ...item, phase };
  });
  return changed ? next : state;
}

function assistantPhaseFields(phase: AssistantMessagePhase | undefined) {
  return phase ? { phase } : {};
}

function assistantOutcomeFields(turnOutcome: AssistantTurnOutcome | undefined) {
  return turnOutcome ? { turnOutcome } : {};
}

function isSameAssistantStream(
  existing: AssistantMessageItem,
  messageId: string | undefined,
  phase: AssistantMessagePhase | undefined,
  turnOutcome: AssistantTurnOutcome | undefined,
): boolean {
  const phaseCompatible =
    existing.phase === undefined || phase === undefined || existing.phase === phase;
  const outcomeCompatible =
    existing.turnOutcome === undefined || existing.turnOutcome === turnOutcome;
  return existing.messageId === messageId && phaseCompatible && outcomeCompatible;
}

/** The row a further chunk belongs to: the last one, seen past messages not yet recorded. */
function findRowToExtend(state: readonly StreamItem[], source: StreamUpdateSource): number {
  let index = state.length - 1;
  if (source !== "live") return index;
  while (index >= 0 && state[index]?.kind === "user_message" && !state[index]?.timelineCursor) {
    index -= 1;
  }
  return index;
}

function appendAssistantMessage(
  state: StreamItem[],
  text: string,
  timestamp: Date,
  source: StreamUpdateSource,
  messageId?: string,
  phase?: AssistantMessagePhase,
  turnOutcome?: AssistantTurnOutcome,
  reservedItemIds?: ReadonlySet<string>,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const { chunk, hasContent } = normalizeChunk(text);
  if (!chunk) {
    const phased = phase ? applyAssistantPhase(state, messageId, phase) : state;
    return turnOutcome ? markLastTurnAssistantOutcome(phased, turnOutcome) : phased;
  }

  // Messages he sent while this text streams stand below it until the daemon records them, so
  // the text they interrupt goes on above them.
  const extendIndex = findRowToExtend(state, source);
  const extended = state[extendIndex];
  if (
    extended?.kind === "assistant_message" &&
    isSameAssistantStream(extended, messageId, phase, turnOutcome)
  ) {
    const updated: AssistantMessageItem = {
      ...extended,
      text: `${extended.text}${chunk}`,
      timestamp,
      ...assistantPhaseFields(phase),
      ...assistantOutcomeFields(turnOutcome),
      ...advanceTo(extended, timelineCursor),
    };
    return [...state.slice(0, extendIndex), updated, ...state.slice(extendIndex + 1)];
  }

  if (!hasContent) {
    return state;
  }

  const idSeed = chunk.trim() || chunk;
  const entryId = createAssistantItemId(state, messageId, idSeed, timestamp, reservedItemIds);
  const item: AssistantMessageItem = {
    kind: "assistant_message",
    id: entryId,
    ...(messageId ? { messageId } : {}),
    ...assistantPhaseFields(phase),
    ...assistantOutcomeFields(turnOutcome),
    ...startAt(timelineCursor),
    text: chunk,
    timestamp,
  };
  return [...state, item];
}

function appendThought(
  state: StreamItem[],
  text: string,
  timestamp: Date,
  source: StreamUpdateSource,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const { chunk, hasContent } = normalizeChunk(text);
  if (!chunk) {
    return state;
  }

  const extendIndex = findRowToExtend(state, source);
  const extended = state[extendIndex];
  if (extended?.kind === "thought") {
    const updated: ThoughtItem = {
      ...extended,
      ...advanceTo(extended, timelineCursor),
      text: `${extended.text}${chunk}`,
      timestamp,
      status: "loading",
    };
    return [...state.slice(0, extendIndex), updated, ...state.slice(extendIndex + 1)];
  }

  if (!hasContent) {
    return state;
  }

  const idSeed = chunk.trim() || chunk;
  const item: ThoughtItem = {
    kind: "thought",
    id: createUniqueTimelineId(state, "thought", idSeed, timestamp),
    ...startAt(timelineCursor),
    text: chunk,
    timestamp,
    status: "loading",
  };
  return [...state, item];
}

function finalizeActiveThoughts(state: StreamItem[]): StreamItem[] {
  let mutated = false;
  const nextState = state.map((entry) => {
    if (entry.kind === "thought" && entry.status !== "ready") {
      mutated = true;
      return markThoughtReady(entry);
    }
    return entry;
  });

  return mutated ? nextState : state;
}

/**
 * A turn cannot end with its own compaction still running. A row left loading
 * came from a daemon or provider that stopped reporting, and the client owns the
 * same termination guarantee the daemon does so a restart cannot strand a
 * spinner.
 *
 * Scoped to the ended turn on purpose. A manual `/compact` runs out of band with
 * no turn, so an unrelated turn ending must not mark it canceled while it is
 * still working — the provider, the daemon seed, and process exit already
 * guarantee its termination.
 */
function finalizeActiveCompactions(state: StreamItem[], turnId: string | undefined): StreamItem[] {
  if (!turnId) {
    return state;
  }
  let mutated = false;
  const nextState = state.map((entry) => {
    if (entry.kind === "compaction" && entry.status === "loading" && entry.turnId === turnId) {
      mutated = true;
      return {
        ...entry,
        status: "completed",
        outcome: "canceled",
      } satisfies CompactionItem;
    }
    return entry;
  });

  return mutated ? nextState : state;
}

function findExistingAgentToolCallIndex(state: StreamItem[], callId: string): number {
  return state.findIndex(
    (entry) =>
      entry.kind === "tool_call" &&
      entry.payload.source === "agent" &&
      entry.payload.data.callId === callId,
  );
}

function hasNonEmptyObject(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0;
}

function mergeUnknownValue(existing: unknown, incoming: unknown): unknown {
  if (incoming === null) {
    return existing;
  }

  if (!hasNonEmptyObject(incoming) && hasNonEmptyObject(existing)) {
    return existing;
  }

  return incoming;
}

function hasSameIncomingFields<T extends Record<string, unknown>>(
  existing: T,
  incoming: T,
): boolean {
  return Object.entries(incoming).every(([key, value]) => existing[key] === value);
}

function mergeToolCallMetadata(
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!incoming) {
    return existing;
  }

  if (!existing) {
    return incoming;
  }

  if (hasSameIncomingFields(existing, incoming)) {
    return existing;
  }

  return { ...existing, ...incoming };
}

export function mergeToolCallDetail(
  existing: ToolCallDetail,
  incoming: ToolCallDetail,
): ToolCallDetail {
  if (existing.type === "unknown" && incoming.type !== "unknown") {
    return incoming;
  }

  if (incoming.type === "unknown" && existing.type !== "unknown") {
    return existing;
  }

  if (existing.type === "unknown" && incoming.type === "unknown") {
    const input = mergeUnknownValue(existing.input, incoming.input);
    const output = mergeUnknownValue(existing.output, incoming.output);
    if (input === existing.input && output === existing.output) {
      return existing;
    }

    return {
      type: "unknown",
      input,
      output,
    };
  }

  if (existing.type === incoming.type) {
    if (hasSameIncomingFields(existing, incoming)) {
      return existing;
    }

    return { ...existing, ...incoming } as ToolCallDetail;
  }

  return incoming;
}

function inputFromUnknownDetail(detail: ToolCallDetail): unknown {
  return detail.type === "unknown" ? detail.input : null;
}

function mergeAgentToolCallStatus(
  existing: AgentToolCallStatus,
  incoming: AgentToolCallStatus,
): AgentToolCallStatus {
  if (existing === "failed" || incoming === "failed") {
    return "failed";
  }
  if (existing === "canceled") {
    return "canceled";
  }
  if (incoming === "canceled") {
    return existing === "completed" ? "completed" : "canceled";
  }
  if (existing === "completed" || incoming === "completed") {
    return "completed";
  }
  return "running";
}

export function mergeAgentToolCallItem(
  existing: AgentToolCallItem,
  data: AgentToolCallData,
  timestamp: Date,
  timelineCursor?: IncomingTimelinePosition,
): AgentToolCallItem {
  const mergedStatus = mergeAgentToolCallStatus(existing.payload.data.status, data.status);
  const mergedError =
    mergedStatus === "failed"
      ? (data.error ?? existing.payload.data.error ?? { message: "Tool call failed" })
      : null;
  const mergedMetadata = mergeToolCallMetadata(existing.payload.data.metadata, data.metadata);
  const mergedDetail = mergeToolCallDetail(existing.payload.data.detail, data.detail);

  return {
    ...existing,
    ...advanceTo(existing, timelineCursor),
    timestamp,
    payload: {
      source: "agent",
      data: {
        ...existing.payload.data,
        ...data,
        status: mergedStatus,
        error: mergedError,
        detail: mergedDetail,
        metadata: mergedMetadata,
      },
    },
  };
}

function appendAgentToolCall(
  state: StreamItem[],
  data: AgentToolCallData,
  timestamp: Date,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const existingIndex = findExistingAgentToolCallIndex(state, data.callId);

  if (existingIndex >= 0) {
    const existing = state[existingIndex];
    if (!existing || !isAgentToolCallItem(existing)) {
      return state;
    }
    const merged = mergeAgentToolCallItem(existing, data, timestamp, timelineCursor);

    if (
      merged.payload.data.provider === existing.payload.data.provider &&
      merged.payload.data.callId === existing.payload.data.callId &&
      merged.payload.data.name === existing.payload.data.name &&
      merged.payload.data.status === existing.payload.data.status &&
      merged.payload.data.error === existing.payload.data.error &&
      merged.payload.data.detail === existing.payload.data.detail &&
      merged.payload.data.metadata === existing.payload.data.metadata &&
      merged.timelineCursor === existing.timelineCursor
    ) {
      return state;
    }

    const next = [...state];
    next[existingIndex] = merged;
    return next;
  }

  const item: ToolCallItem = {
    kind: "tool_call",
    id: `agent_tool_${data.callId}`,
    ...startAt(timelineCursor),
    timestamp,
    payload: {
      source: "agent",
      data: {
        ...data,
        error: data.status === "failed" ? data.error : null,
      },
    },
  };

  return [...state, item];
}

/**
 * Daseo delta 157: the daemon's interrupt marker row becomes one muted system line,
 * `interrupted (esc)`, after the turn it ended. Like the empty canceled row an older app
 * receives, it also marks this turn's answer canceled.
 */
function appendInterruptMarker(
  state: StreamItem[],
  source: string | null | undefined,
  timestamp: Date,
  timelineCursor: TimelinePosition | undefined,
): StreamItem[] {
  const message = formatAgentInterruptLabel(source);
  const activity: ActivityLogItem = {
    kind: "activity_log",
    id: createTimelineId("interrupt", message, timestamp),
    ...(timelineCursor ? { timelineCursor } : {}),
    timestamp,
    activityType: "system",
    message,
  };
  return appendActivityLog(markLastTurnAssistantOutcome(state, "canceled"), activity);
}

function appendActivityLog(state: StreamItem[], entry: ActivityLogItem): StreamItem[] {
  const index = state.findIndex((existing) => existing.id === entry.id);
  if (index >= 0) {
    const next = [...state];
    next[index] = entry;
    return next;
  }
  return [...state, entry];
}

function appendTodoList(
  state: StreamItem[],
  provider: AgentProvider,
  items: TodoEntry[],
  timestamp: Date,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const normalizedItems = items.map((item) => ({
    text: item.text,
    completed: item.completed,
    ...(item.id ? { id: item.id } : {}),
    ...(item.status ? { status: item.status } : {}),
    ...(item.activeForm ? { activeForm: item.activeForm } : {}),
    ...(item.state ? { state: item.state } : {}),
    ...(item.note ? { note: item.note } : {}),
  }));

  const previousIndex = state.findLastIndex(
    (item) => item.kind === "todo_list" && item.provider === provider,
  );
  const previous = state[previousIndex];
  const previousItems = previous?.kind === "todo_list" ? previous.items : [];
  const activities = deriveTaskActivities(previousItems, normalizedItems);

  if (activities.length === 0) {
    if (!previous || previous.kind !== "todo_list") return state;
    const next = [...state];
    next[previousIndex] = {
      ...previous,
      ...advanceTo(previous, timelineCursor),
      items: normalizedItems,
      timestamp,
    };
    return next;
  }

  const lastItem = state[state.length - 1];
  if (
    activities.length === 1 &&
    activities[0]?.type === "added" &&
    lastItem?.kind === "todo_list" &&
    lastItem.provider === provider &&
    lastItem.activity.type === "created" &&
    normalizedItems.every((item) => taskStatus(item) === "pending")
  ) {
    const next = [...state];
    next[next.length - 1] = {
      ...lastItem,
      ...advanceTo(lastItem, timelineCursor),
      items: normalizedItems,
      activity: { type: "created", count: normalizedItems.length },
      timestamp,
    };
    return next;
  }

  const next = [...state];
  for (const activity of activities) {
    const idSeed = `${provider}:${JSON.stringify(activity)}:${JSON.stringify(normalizedItems)}`;
    next.push({
      kind: "todo_list",
      id: createUniqueTimelineId(next, "todo", idSeed, timestamp),
      ...startAt(timelineCursor),
      timestamp,
      provider,
      items: normalizedItems,
      activity,
    });
  }
  return next;
}

function taskStatus(task: TodoEntry): NonNullable<TodoEntry["status"]> {
  if (task.completed || task.status === "completed") return "completed";
  return task.status === "in_progress" ? "in_progress" : "pending";
}

function taskKey(task: TodoEntry, index: number): string {
  return task.id ?? `${index}:${task.text}`;
}

function deriveTaskActivities(
  previous: readonly TodoEntry[],
  current: readonly TodoEntry[],
): TaskActivity[] {
  if (previous.length === 0) {
    return current.length > 0 ? [{ type: "created", count: current.length }] : [];
  }

  const previousByKey = new Map(previous.map((task, index) => [taskKey(task, index), task]));
  const activities: TaskActivity[] = [];
  for (const [index, task] of current.entries()) {
    const prior = previousByKey.get(taskKey(task, index));
    if (!prior) {
      activities.push({ type: "added", task: task.text });
      continue;
    }
    const before = taskStatus(prior);
    const after = taskStatus(task);
    if (before === after) continue;
    if (after === "completed") {
      activities.push({ type: "completed", task: task.text });
    } else if (after === "in_progress") {
      activities.push({ type: "started", task: task.text });
    }
  }
  return activities;
}

function reduceTimelineToolCall(
  state: StreamItem[],
  event: Extract<AgentStreamEventPayload, { type: "timeline" }>,
  item: Extract<
    Extract<AgentStreamEventPayload, { type: "timeline" }>["item"],
    { type: "tool_call" }
  >,
  timestamp: Date,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const normalizedToolName = item.name
    .trim()
    .replace(/[.\s-]+/g, "_")
    .toLowerCase();
  if (event.provider === "claude" && normalizedToolName === "exitplanmode") {
    return state;
  }

  if (
    event.provider === "claude" &&
    (normalizedToolName === "todowrite" || normalizedToolName === "todo_write")
  ) {
    const tasks = extractTaskEntriesFromToolCall(item.name, inputFromUnknownDetail(item.detail));
    if (!tasks) {
      return state;
    }
    return appendTodoList(
      state,
      event.provider,
      tasks.map((entry) => ({ text: entry.text, completed: entry.completed })),
      timestamp,
      timelineCursor,
    );
  }

  if (
    event.provider === "claude" &&
    (normalizedToolName === "taskcreate" ||
      normalizedToolName === "taskupdate" ||
      normalizedToolName === "tasklist")
  ) {
    return state;
  }

  const tasks = extractTaskEntriesFromToolCall(item.name, inputFromUnknownDetail(item.detail));
  if (tasks) {
    return appendTodoList(
      state,
      event.provider,
      tasks.map((entry) => ({ text: entry.text, completed: entry.completed })),
      timestamp,
      timelineCursor,
    );
  }

  return appendAgentToolCall(
    state,
    {
      provider: event.provider,
      callId: item.callId,
      name: item.name,
      status: item.status,
      error: item.error,
      detail: item.detail,
      metadata: item.metadata,
    },
    timestamp,
    timelineCursor,
  );
}

// Wire timeline items carry an index signature, so a refinement added after the
// fact reads as unknown until it is narrowed here.
function readCompactionOutcome(value: unknown): CompactionItem["outcome"] {
  return value === "failed" || value === "canceled" ? value : undefined;
}

function readCompactionError(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function reduceTimelineCompaction(
  state: StreamItem[],
  item: Extract<
    Extract<AgentStreamEventPayload, { type: "timeline" }>["item"],
    { type: "compaction" }
  >,
  timestamp: Date,
  turnId?: string,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const outcome = readCompactionOutcome(item.outcome);
  const error = readCompactionError(item.error);
  if (item.status === "completed") {
    // Match the newest open row. An interrupted compaction can leave an older
    // one behind, and closing that one instead would strand the live marker.
    const loadingIdx = state.findLastIndex(
      (s) => s.kind === "compaction" && s.status === "loading",
    );
    const existing = loadingIdx >= 0 ? state[loadingIdx] : undefined;
    if (loadingIdx >= 0 && existing && existing.kind === "compaction") {
      // The merged row is the completion marker, so it takes the completed
      // event's position and time; the loading row's time becomes the duration
      // anchor.
      const updated: CompactionItem = {
        ...existing,
        ...advanceTo(existing, timelineCursor),
        timestamp,
        startedAt: existing.startedAt ?? existing.timestamp,
        status: "completed",
        trigger: item.trigger ?? existing.trigger,
        preTokens: item.preTokens ?? existing.preTokens,
        ...(outcome ? { outcome } : {}),
        ...(error ? { error } : {}),
      };
      return [...state.slice(0, loadingIdx), updated, ...state.slice(loadingIdx + 1)];
    }
  }
  const compaction: CompactionItem = {
    kind: "compaction",
    id: createTimelineId("compaction", item.status, timestamp),
    ...startAt(timelineCursor),
    timestamp,
    status: item.status,
    trigger: item.trigger,
    preTokens: item.preTokens,
    ...(turnId ? { turnId } : {}),
    ...(item.status === "loading" ? { startedAt: timestamp } : {}),
    ...(outcome ? { outcome } : {}),
    ...(error ? { error } : {}),
  };
  return [...state, compaction];
}

function reduceTimelineEvent(
  state: StreamItem[],
  event: Extract<AgentStreamEventPayload, { type: "timeline" }>,
  timestamp: Date,
  source: StreamUpdateSource,
  reservedItemIds?: ReadonlySet<string>,
  timelineCursor?: IncomingTimelinePosition,
): StreamItem[] {
  const item = event.item;
  // A message or a marker is one row that is never updated, so it has no range to remember.
  const { timelineCursor: position } = startAt(timelineCursor);
  switch (item.type) {
    case "user_message":
      return finalizeActiveThoughts(
        appendUserMessage(
          state,
          item.text,
          timestamp,
          source,
          item.messageId,
          item.clientMessageId,
          item.steering,
          position,
          item.imageCount,
          item.attachments,
          item.origin,
        ),
      );
    case "assistant_message":
      if (item.interrupt) {
        return finalizeActiveThoughts(
          appendInterruptMarker(state, item.interrupt.source, timestamp, position),
        );
      }
      return finalizeActiveThoughts(
        appendAssistantMessage(
          state,
          item.text,
          timestamp,
          source,
          item.messageId,
          item.phase,
          item.turnOutcome,
          reservedItemIds,
          timelineCursor,
        ),
      );
    case "reasoning":
      return appendThought(state, item.text, timestamp, source, timelineCursor);
    case "tool_call":
      return finalizeActiveThoughts(
        reduceTimelineToolCall(state, event, item, timestamp, timelineCursor),
      );
    case "todo": {
      const items: TodoEntry[] = (item.items ?? []).map((todo) => ({
        text: todo.text,
        completed: todo.completed,
        id: todo.id,
        status: todo.status,
        activeForm: todo.activeForm,
        state: todo.state,
        note: todo.note,
      }));
      return finalizeActiveThoughts(
        appendTodoList(state, event.provider, items, timestamp, timelineCursor),
      );
    }
    case "error": {
      const activity: ActivityLogItem = {
        kind: "activity_log",
        id: createTimelineId("error", item.message ?? "", timestamp),
        ...(position ? { timelineCursor: position } : {}),
        timestamp,
        activityType: "error",
        message: item.message ?? "Unknown error",
      };
      return finalizeActiveThoughts(appendActivityLog(state, activity));
    }
    case "compaction":
      return finalizeActiveThoughts(
        reduceTimelineCompaction(state, item, timestamp, event.turnId, timelineCursor),
      );
    default:
      return state;
  }
}

/**
 * Reduce a single AgentManager stream event into the UI timeline
 */
export function reduceStreamUpdate(
  state: StreamItem[],
  event: AgentStreamEventPayload,
  timestamp: Date,
  options?: StreamUpdateOptions,
): StreamItem[] {
  const source = options?.source ?? "live";
  switch (event.type) {
    case "timeline":
      return reduceTimelineEvent(
        state,
        event,
        timestamp,
        source,
        options?.reservedItemIds,
        options?.timelineCursor,
      );
    case "turn_completed":
      return markLastTurnAssistantOutcome(
        finalizeActiveCompactions(finalizeActiveThoughts(state), event.turnId),
        "completed",
      );
    case "turn_failed":
      return markLastTurnAssistantOutcome(
        finalizeActiveCompactions(finalizeActiveThoughts(state), event.turnId),
        "failed",
      );
    case "turn_canceled":
      return markLastTurnAssistantOutcome(
        finalizeActiveCompactions(finalizeActiveThoughts(state), event.turnId),
        "canceled",
      );
    case "thread_started":
    case "turn_started":
    case "permission_requested":
    case "permission_resolved":
    case "attention_required":
      return finalizeActiveThoughts(state);
    default:
      return state;
  }
}

/**
 * Hydrate stream state from a batch of AgentManager stream events
 */
export function hydrateStreamState(
  events: Array<{
    event: AgentStreamEventPayload;
    timestamp: Date;
    timelineCursor?: IncomingTimelinePosition;
  }>,
  options?: { source?: StreamUpdateSource; reservedItemIds?: ReadonlySet<string> },
): StreamItem[] {
  const hydrated = events.reduce<StreamItem[]>((state, { event, timestamp, timelineCursor }) => {
    return reduceStreamUpdate(state, event, timestamp, { ...options, timelineCursor });
  }, []);

  return finalizeActiveThoughts(hydrated);
}

/**
 * Streamable item kinds - items that can be incrementally streamed
 * and should be buffered in the head before committing to tail.
 */
type StreamableKind = "assistant_message" | "thought";

const STREAMABLE_KINDS = new Set<StreamItem["kind"]>(["assistant_message", "thought"]);

function isStreamableKind(kind: StreamItem["kind"]): kind is StreamableKind {
  return STREAMABLE_KINDS.has(kind);
}

const STREAM_COMPLETION_EVENTS = new Set<AgentStreamEventPayload["type"]>([
  "turn_completed",
  "turn_failed",
  "turn_canceled",
]);

function markLastTurnAssistantOutcome(
  items: StreamItem[],
  turnOutcome: AssistantTurnOutcome,
): StreamItem[] {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    // A terminal event for a turn that produced no assistant output must not
    // annotate the previous turn's answer. A message sent into the running turn is no new turn.
    if (item.kind === "user_message" && !item.steering) return items;
    if (item.kind !== "assistant_message") continue;
    if (item.turnOutcome === turnOutcome) return items;
    const next = [...items];
    next[index] = { ...item, turnOutcome };
    return next;
  }
  return items;
}

function applyCompletionToTail(
  tail: StreamItem[],
  event: AgentStreamEventPayload,
  timestamp: Date,
  source: StreamUpdateSource,
): StreamItem[] {
  const finalized = finalizeActiveThoughts(tail);
  return reduceStreamUpdate(finalized, event, timestamp, { source });
}

/**
 * Determine what kind of StreamItem an event would produce
 */
function getEventItemKind(event: AgentStreamEventPayload): StreamItem["kind"] | null {
  if (event.type !== "timeline") {
    return null;
  }
  switch (event.item.type) {
    case "user_message":
      return "user_message";
    case "assistant_message":
      return event.item.interrupt ? "activity_log" : "assistant_message";
    case "reasoning":
      return "thought";
    case "tool_call":
      return "tool_call";
    case "todo":
      return "todo_list";
    case "error":
      return "activity_log";
    default:
      return null;
  }
}

function getIncomingAssistantMessageId(event: AgentStreamEventPayload): string | undefined {
  if (event.type !== "timeline" || event.item.type !== "assistant_message") {
    return undefined;
  }
  return event.item.messageId;
}

/**
 * Finalize head items before flushing to tail.
 * Marks thoughts as "ready" since they're no longer being streamed.
 */
function finalizeHeadItems(head: StreamItem[]): StreamItem[] {
  return head.map((item) => {
    if (item.kind === "thought" && item.status !== "ready") {
      return markThoughtReady(item);
    }
    return item;
  });
}

function createAssistantBlockId(params: { groupId: string; blockIndex: number }): string {
  return `${params.groupId}:block:${params.blockIndex}`;
}

function getTrailingNewlineSuffix(text: string): string {
  return /\n+$/.exec(text)?.[0] ?? "";
}

function getActiveAssistantHeadIndex(head: StreamItem[]): number {
  for (let index = head.length - 1; index >= 0; index -= 1) {
    if (head[index]?.kind === "assistant_message") {
      return index;
    }
  }
  return -1;
}

function getTailAssistantToResume(params: {
  incomingKind: StreamItem["kind"] | null;
  event: AgentStreamEventPayload;
  nextHead: StreamItem[];
  tailAssistant: StreamItem | undefined;
}): AssistantMessageItem | null {
  if (params.incomingKind !== "assistant_message" || params.nextHead.length !== 0) {
    return null;
  }
  if (params.tailAssistant?.kind !== "assistant_message") {
    return null;
  }
  const incomingMessageId = getIncomingAssistantMessageId(params.event);
  if (incomingMessageId !== undefined && params.tailAssistant.messageId !== incomingMessageId) {
    return null;
  }
  return params.tailAssistant;
}

function promoteCompletedAssistantBlocks(params: { tail: StreamItem[]; head: StreamItem[] }): {
  tail: StreamItem[];
  head: StreamItem[];
  changedTail: boolean;
  changedHead: boolean;
} {
  const assistantIndex = getActiveAssistantHeadIndex(params.head);
  const activeItem = params.head[assistantIndex];
  if (assistantIndex < 0 || !activeItem || activeItem.kind !== "assistant_message") {
    return {
      tail: params.tail,
      head: params.head,
      changedTail: false,
      changedHead: false,
    };
  }

  const blocks = splitMarkdownBlocks(activeItem.text);
  if (blocks.length < 2) {
    return {
      tail: params.tail,
      head: params.head,
      changedTail: false,
      changedHead: false,
    };
  }

  const blockGroupId = activeItem.blockGroupId ?? activeItem.id;
  const firstBlockIndex = activeItem.blockIndex ?? 0;
  const completedBlocks = blocks.slice(0, -1);
  const liveBlock = `${blocks[blocks.length - 1] ?? ""}${getTrailingNewlineSuffix(activeItem.text)}`;
  const promotedItems = completedBlocks.map<AssistantMessageItem>((block, offset) => ({
    ...activeItem,
    id: createAssistantBlockId({
      groupId: blockGroupId,
      blockIndex: firstBlockIndex + offset,
    }),
    blockGroupId,
    blockIndex: firstBlockIndex + offset,
    text: block,
  }));

  const nextTail = flushHeadToTail(params.tail, promotedItems);
  const liveItem: AssistantMessageItem = {
    ...activeItem,
    id: createAssistantBlockId({
      groupId: blockGroupId,
      blockIndex: firstBlockIndex + completedBlocks.length,
    }),
    blockGroupId,
    blockIndex: firstBlockIndex + completedBlocks.length,
    text: liveBlock,
  };
  const nextHead = [
    ...params.head.slice(0, assistantIndex),
    liveItem,
    ...params.head.slice(assistantIndex + 1),
  ];

  return {
    tail: nextTail,
    head: nextHead,
    changedTail: nextTail !== params.tail,
    changedHead: true,
  };
}

/**
 * Flush head items to tail, avoiding duplicates.
 */
export function flushHeadToTail(tail: StreamItem[], head: StreamItem[]): StreamItem[] {
  if (head.length === 0) {
    return tail;
  }

  const finalized = finalizeHeadItems(head);
  const tailIds = new Set(tail.map((item) => item.id));
  const newItems = finalized.filter((item) => !tailIds.has(item.id));

  if (newItems.length === 0) {
    return tail;
  }
  return [...tail, ...newItems];
}

/**
 * Determine if the head should be flushed based on incoming event kind.
 * Flush when a different streamable lane starts, including a new identified assistant message.
 */
function shouldFlushHead(input: {
  head: StreamItem[];
  incomingKind: StreamItem["kind"] | null;
  event: AgentStreamEventPayload;
}): boolean {
  const { head, incomingKind, event } = input;
  if (head.length === 0) {
    return false;
  }

  // Non-timeline events don't trigger flush (except completion events handled separately)
  if (incomingKind === null) {
    return false;
  }

  // If incoming is not streamable, flush current head
  if (!isStreamableKind(incomingKind)) {
    return true;
  }

  // Find the last streamable item in head (skip trailing non-streamable items).
  let lastStreamable: StreamItem | undefined;
  for (let i = head.length - 1; i >= 0; i--) {
    if (isStreamableKind(head[i].kind)) {
      lastStreamable = head[i];
      break;
    }
  }

  if (!lastStreamable) {
    return true;
  }

  // If incoming kind is different from current head's streamable kind, flush
  if (lastStreamable.kind !== incomingKind) {
    return true;
  }

  if (incomingKind === "assistant_message" && lastStreamable.kind === "assistant_message") {
    const incomingMessageId = getIncomingAssistantMessageId(event);
    return incomingMessageId !== undefined && lastStreamable.messageId !== incomingMessageId;
  }

  return false;
}

export interface ApplyStreamEventResult {
  tail: StreamItem[];
  head: StreamItem[];
  changedTail: boolean;
  changedHead: boolean;
  acknowledgedClientMessageIds?: string[];
}

function applyCanonicalUserMessageEvent(params: {
  tail: StreamItem[];
  head: StreamItem[];
  event: AgentStreamEventPayload;
  timestamp: Date;
  timelineCursor?: TimelinePosition;
  source: StreamUpdateSource;
  unmatchedInsert?: "tail" | "head";
}): ApplyStreamEventResult | null {
  const { tail, head, event, timestamp, timelineCursor, source, unmatchedInsert = "tail" } = params;
  if (event.type !== "timeline" || event.item.type !== "user_message") return null;
  const normalized = normalizeChunk(event.item.text);
  const hasPresentation = hasUserMessagePresentation({
    hasText: normalized.hasContent,
    imageCount: event.item.imageCount,
    attachments: event.item.attachments,
  });

  const flushedTail = head.length > 0 ? flushHeadToTail(tail, head) : tail;
  const flushedHead = head.length > 0 ? [] : head;
  const canonical = createUserMessage({
    id:
      event.item.messageId ??
      createUniqueTimelineId([...tail, ...head], "user", normalized.chunk.trim(), timestamp),
    messageId: event.item.messageId,
    clientMessageId: event.item.clientMessageId,
    timelineCursor,
    steering: event.item.steering,
    origin: event.item.origin,
    imageCount: event.item.imageCount,
    text: normalized.chunk,
    timestamp,
    attachments: event.item.attachments,
  });
  if (unmatchedInsert === "head") {
    const reconciled = upsertUserMessageAcrossStream({
      tail,
      head,
      message: canonical,
      insert: hasPresentation ? "head" : "none",
      presentation: "existing",
    });
    return {
      tail: reconciled.tail,
      head: reconciled.head,
      changedTail: reconciled.changedTail,
      changedHead: reconciled.changedHead,
      acknowledgedClientMessageIds:
        reconciled.location?.matched && reconciled.location.message.clientMessageId
          ? [reconciled.location.message.clientMessageId]
          : [],
    };
  }
  // A live echo acknowledges the submitted row and may arrive after response output.
  // Canonical replay, unlike that acknowledgement, follows event sequence.
  const reconciled = upsertCanonicalUserMessageInTail(
    flushedTail,
    canonical,
    hasPresentation,
    source === "live" ? "preserve-existing" : "event-order",
  );
  return {
    tail: reconciled.items,
    head: flushedHead,
    changedTail: flushedTail !== tail || reconciled.items !== flushedTail,
    changedHead: flushedHead !== head,
    acknowledgedClientMessageIds:
      reconciled.matched && reconciled.message.clientMessageId
        ? [reconciled.message.clientMessageId]
        : [],
  };
}

function applyAssistantPhaseEvent(input: {
  tail: StreamItem[];
  head: StreamItem[];
  event: AgentStreamEventPayload;
}): ApplyStreamEventResult {
  const item = input.event.type === "timeline" ? input.event.item : null;
  if (
    item?.type !== "assistant_message" ||
    item.messageId === undefined ||
    item.phase === undefined
  ) {
    return {
      tail: input.tail,
      head: input.head,
      changedTail: false,
      changedHead: false,
    };
  }
  const tail = applyAssistantPhase(input.tail, item.messageId, item.phase);
  const head = applyAssistantPhase(input.head, item.messageId, item.phase);
  return {
    tail,
    head,
    changedTail: tail !== input.tail,
    changedHead: head !== input.head,
  };
}

/**
 * Apply a stream event using head/tail model.
 *
 * - Tail: committed history (rarely changes during streaming)
 * - Head: active streaming items (frequently updated)
 *
 * Both use the same reduceStreamUpdate function. The difference is:
 * - Streamable items (assistant_message, thought) go to head
 * - Non-streamable items flush head to tail first, then go to tail
 * - Turn completion events flush head to tail
 */
export function applyStreamEvent(params: {
  tail: StreamItem[];
  head: StreamItem[];
  event: AgentStreamEventPayload;
  timestamp: Date;
  source?: StreamUpdateSource;
  timelineCursor?: IncomingTimelinePosition;
  unmatchedUserMessageInsert?: "tail" | "head";
}): ApplyStreamEventResult {
  const { tail, head, event, timestamp } = params;
  const source = params.source ?? "live";
  const canonicalUserResult = applyCanonicalUserMessageEvent({
    tail,
    head,
    event,
    timestamp,
    timelineCursor: startAt(params.timelineCursor).timelineCursor,
    source,
    unmatchedInsert: params.unmatchedUserMessageInsert,
  });
  if (canonicalUserResult) return canonicalUserResult;
  const phased = applyAssistantPhaseEvent({ tail, head, event });
  let nextTail = phased.tail;
  let nextHead = phased.head;
  let changedTail = phased.changedTail;
  let changedHead = phased.changedHead;

  const flushHead = () => {
    if (nextHead.length === 0) {
      return;
    }
    const flushed = flushHeadToTail(nextTail, nextHead);
    if (flushed !== nextTail) {
      nextTail = flushed;
      changedTail = true;
    }
    nextHead = [];
    changedHead = true;
  };

  // Handle turn completion events - flush everything
  if (STREAM_COMPLETION_EVENTS.has(event.type)) {
    flushHead();
    const finalized = applyCompletionToTail(nextTail, event, timestamp, source);
    if (finalized !== nextTail) {
      nextTail = finalized;
      changedTail = true;
    }
    return { tail: nextTail, head: nextHead, changedTail, changedHead };
  }

  const incomingKind = getEventItemKind(event);

  // Check if we need to flush head before processing this event
  if (
    shouldFlushHead({
      head: nextHead,
      incomingKind,
      event,
    })
  ) {
    flushHead();
  }

  const tailAssistant = getTailAssistantToResume({
    incomingKind,
    event,
    nextHead,
    tailAssistant: nextTail.at(-1),
  });
  if (tailAssistant) {
    nextTail = nextTail.slice(0, -1);
    nextHead = [tailAssistant];
    changedTail = true;
    changedHead = true;
  }

  // For streamable kinds, apply to head
  if (incomingKind !== null && isStreamableKind(incomingKind)) {
    const reservedItemIds =
      incomingKind === "assistant_message" && getActiveAssistantHeadIndex(nextHead) < 0
        ? new Set(
            nextTail.flatMap((item) =>
              item.kind === "assistant_message" && item.blockGroupId
                ? [item.id, item.blockGroupId]
                : [item.id],
            ),
          )
        : undefined;
    const reduced = reduceStreamUpdate(nextHead, event, timestamp, {
      source,
      reservedItemIds,
      timelineCursor: params.timelineCursor,
    });
    if (reduced !== nextHead) {
      nextHead = reduced;
      changedHead = true;
    }
    if (incomingKind === "assistant_message") {
      const promoted = promoteCompletedAssistantBlocks({
        tail: nextTail,
        head: nextHead,
      });
      nextTail = promoted.tail;
      nextHead = promoted.head;
      changedTail = changedTail || promoted.changedTail;
      changedHead = changedHead || promoted.changedHead;
    }
    return { tail: nextTail, head: nextHead, changedTail, changedHead };
  }

  // For non-streamable kinds or non-timeline events, apply to tail
  const reduced = reduceStreamUpdate(nextTail, event, timestamp, {
    source,
    timelineCursor: params.timelineCursor,
  });
  if (reduced !== nextTail) {
    nextTail = reduced;
    changedTail = true;
  }

  return { tail: nextTail, head: nextHead, changedTail, changedHead };
}
