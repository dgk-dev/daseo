import type { UserComposerAttachment } from "@/attachments/types";

/** JSON with sorted keys: an attachment that went over the wire can have them in another order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
      : entry,
  );
}

function getAttachmentKey(attachment: UserComposerAttachment): string {
  if (attachment.kind === "image") return `image:${attachment.metadata.id}`;
  if (attachment.kind === "file") return `file:${attachment.attachment.id}`;
  return canonicalJson(attachment);
}

/** One key per attachment, the same on every device; an attachment that occurs again gets its own. */
export function getAttachmentKeys(attachments: readonly UserComposerAttachment[]): string[] {
  const seen = new Map<string, number>();
  return attachments.map((attachment) => {
    const key = getAttachmentKey(attachment);
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    return occurrence === 1 ? key : `${key}#${occurrence}`;
  });
}

export function isSameSequence(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

/**
 * `keys` plus those of `source` that are missing and wanted, each right after the key it follows
 * in `source`, or first when none before it is there. Those at the end of `source` come after all
 * of its keys, also when `keys` has these in another order.
 */
export function insertAtOwnPlace(
  keys: readonly string[],
  source: readonly string[],
  isWanted: (key: string) => boolean,
): string[] {
  const result = [...keys];
  const present = new Set(keys);
  const lastShared = source.findLastIndex((key) => present.has(key));
  let place = 0;
  for (const [index, key] of source.entries()) {
    if (present.has(key)) {
      const after = result.indexOf(key) + 1;
      place = index === lastShared ? endOf(result, source) : after;
    } else if (isWanted(key)) {
      result.splice(place, 0, key);
      place += 1;
    }
  }
  return result;
}

/** The place after the last of `source`'s keys in `keys`. */
function endOf(keys: readonly string[], source: readonly string[]): number {
  const inSource = new Set(source);
  return keys.findLastIndex((key) => inSource.has(key)) + 1;
}

/** The attachments both lists have come in the same order. */
export function hasSameOrder(
  a: readonly UserComposerAttachment[],
  b: readonly UserComposerAttachment[],
): boolean {
  const keysA = getAttachmentKeys(a);
  const keysB = getAttachmentKeys(b);
  const inA = new Set(keysA);
  const inB = new Set(keysB);
  return isSameSequence(
    keysA.filter((key) => inB.has(key)),
    keysB.filter((key) => inA.has(key)),
  );
}
