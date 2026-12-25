import type { ComposerDraft } from "@getpaseo/protocol/messages";
import type { UserComposerAttachment } from "@/attachments/types";
import {
  getAttachmentKeys,
  hasSameOrder,
  insertAtOwnPlace,
  isSameSequence,
} from "@/composer/draft-sync/attachment-sequence";
import {
  findCommonDraft,
  includeDraft,
  type IncludedDraft,
} from "@/composer/draft-sync/included-drafts";
import { parseWireAttachments, toWireDraft, type WireDraft } from "@/composer/draft-sync/wire";
import type { DraftInput } from "@/stores/draft-store/state";

/**
 * Daseo delta 139: combines two drafts that were both changed since `base`, a draft both writers
 * had included. Without a known base nothing counts as removed.
 *
 * - Attachments: what either side added is kept, what either side removed stays removed. If one
 *   side changed the order, that order holds; if both did, the later one.
 * - Text: the side that changed it wins; if both did, the later one, but never an emptied text
 *   over a written one (a send must not erase what was written meanwhile).
 */
export type DraftSide = "local" | "remote";

export interface DraftMergeInput {
  base: WireDraft | null;
  local: DraftInput;
  remote: WireDraft;
  serverId: string;
  /** Which side's change is the later one. */
  later: { text: DraftSide; attachments: DraftSide };
}

export function mergeDrafts(input: DraftMergeInput): DraftInput {
  return { text: mergeText(input), attachments: mergeAttachments(input) };
}

function mergeText({ base, local, remote, later }: DraftMergeInput): string {
  if (local.text === base?.text) return remote.text;
  if (remote.text === base?.text) return local.text;
  if (local.text.length === 0) return remote.text;
  if (remote.text.length === 0) return local.text;
  return later.text === "local" ? local.text : remote.text;
}

function mergeAttachments(input: DraftMergeInput): UserComposerAttachment[] {
  const { base, local, remote, serverId, later } = input;
  const remoteAttachments = parseWireAttachments(remote, local.attachments, serverId);
  const baseKeys = base ? getAttachmentKeys(parseWireAttachments(base, [], serverId)) : [];
  const localKeys = getAttachmentKeys(local.attachments);
  const remoteKeys = getAttachmentKeys(remoteAttachments);
  const isInBase = isIn(baseKeys);
  const isInLocal = isIn(localKeys);
  const isInRemote = isIn(remoteKeys);

  const isShared = (key: string) => isInBase(key) && isInLocal(key) && isInRemote(key);
  const baseOrder = baseKeys.filter(isShared);
  const isLocalMoved = !isSameSequence(localKeys.filter(isShared), baseOrder);
  const isRemoteMoved = !isSameSequence(remoteKeys.filter(isShared), baseOrder);
  let ordering = later.attachments;
  if (isLocalMoved !== isRemoteMoved) ordering = isLocalMoved ? "local" : "remote";

  const isKept = (key: string) => !isInBase(key) || (isInLocal(key) && isInRemote(key));
  const [first, second] = ordering === "local" ? [localKeys, remoteKeys] : [remoteKeys, localKeys];
  const keys = insertAtOwnPlace(first.filter(isKept), second, isKept);

  const byKey = new Map<string, UserComposerAttachment>();
  localKeys.forEach((key, index) => byKey.set(key, local.attachments[index]));
  remoteKeys.forEach((key, index) => byKey.set(key, remoteAttachments[index]));
  return keys.flatMap((key) => byKey.get(key) ?? []);
}

function isIn(keys: readonly string[]): (key: string) => boolean {
  const set = new Set(keys);
  return (key) => set.has(key);
}

/** A stored draft as this app would send it: attachments it cannot read are left out. */
export function readableDraft(stored: WireDraft, local: DraftInput, serverId: string): WireDraft {
  return toWireDraft({
    text: stored.text,
    attachments: parseWireAttachments(stored, local.attachments, serverId),
  });
}

export interface StoredDraftsMerge {
  draft: DraftInput;
  included: IncludedDraft[];
  /** Another device's text was left out because the owner is writing here. */
  isTextHeld: boolean;
}

/** Takes the changes of other devices' stored drafts, by revision, into the local draft. */
export function mergeStoredDrafts(input: {
  included: readonly IncludedDraft[];
  local: DraftInput;
  stored: readonly ComposerDraft[];
  serverId: string;
  /** The owner is writing here: the text stays as it is. */
  keepText: boolean;
  /** Whose text is the later one when both changed it; by default the one not stored yet. */
  laterText?: DraftSide;
}): StoredDraftsMerge {
  const { local, serverId, keepText } = input;
  let included = [...input.included];
  let draft = local;
  let isTextHeld = false;
  for (const stored of input.stored) {
    const latest = included.at(-1);
    // What this device already sent is older than a later revision; the rest is newer.
    const isOverwritten = latest !== undefined && stored.revision < latest.revision;
    const sentAttachments = parseWireAttachments(latest?.draft ?? stored, [], serverId);
    const isTextSent = !isOverwritten && draft.text === latest?.draft.text;
    const isOrderSent = !isOverwritten && hasSameOrder(draft.attachments, sentAttachments);
    const base = findCommonDraft(included, stored);
    const merged = mergeDrafts({
      base,
      local: draft,
      remote: stored,
      serverId,
      later: {
        text: input.laterText ?? (isTextSent ? "remote" : "local"),
        attachments: isOrderSent ? "remote" : "local",
      },
    });
    const isHeld = keepText && merged.text !== draft.text;
    if (isHeld) merged.text = draft.text;
    isTextHeld ||= isHeld;
    const content = readableDraft(stored, draft, serverId);
    included = includeDraft(included, {
      revision: stored.revision,
      draft: isHeld ? { ...content, text: base?.text ?? draft.text } : content,
      kind: isHeld ? "partial" : "whole",
    });
    draft = merged;
  }
  return { draft, included, isTextHeld };
}
