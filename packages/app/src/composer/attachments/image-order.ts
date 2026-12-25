import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";

/**
 * Daseo delta 181: the one place that knows which attachments put an image into the sent `images`
 * list and in what order. The split for submit, the numbers in the composer tray, and the numbers
 * in the sent message all read it, so "the third image" is the same photo everywhere.
 */

/** Below this many images a number says nothing, so none is shown. */
const MIN_NUMBERED_IMAGES = 2;

/** The image this attachment puts into the sent `images` list, or null. */
export function getSubmittedImage(attachment: ComposerAttachment): AttachmentMetadata | null {
  if (attachment.kind === "image") return attachment.metadata;
  if (attachment.kind === "browser_element") return attachment.attachment.screenshot ?? null;
  return null;
}

/** Per attachment, its 1-based position in the sent `images` list; null when it shows none. */
export function getImageNumbers(attachments: readonly ComposerAttachment[]): (number | null)[] {
  let count = 0;
  const numbers = attachments.map((attachment) =>
    getSubmittedImage(attachment) ? (count += 1) : null,
  );
  return count >= MIN_NUMBERED_IMAGES ? numbers : attachments.map(() => null);
}

/**
 * The number of a sent message's image. A missing preview has lost its position (present images
 * are listed first), so such a message shows no numbers rather than wrong ones.
 */
export function getSentImageNumber(input: {
  index: number;
  imageCount: number;
  missingImageCount: number;
}): number | null {
  if (input.missingImageCount > 0 || input.imageCount < MIN_NUMBERED_IMAGES) return null;
  return input.index + 1;
}

/**
 * Per attachment, a unique key for an image the user can reorder; null for everything else. An
 * id that occurs again gets a suffix, so two entries of one stored photo never share a key.
 */
export function getReorderableImageKeys(
  attachments: readonly ComposerAttachment[],
): (string | null)[] {
  const seen = new Map<string, number>();
  return attachments.map((attachment) => {
    if (attachment.kind !== "image") return null;
    const { id } = attachment.metadata;
    const occurrence = (seen.get(id) ?? 0) + 1;
    seen.set(id, occurrence);
    return occurrence === 1 ? id : `${id}#${occurrence}`;
  });
}

/**
 * `items`, one per attachment, with the entry of image `key` moved to `position` among the images.
 * `keys` are the attachments' reorder keys; entries with a null key keep their place. A key that
 * is gone changes nothing, and a position past the end (images removed meanwhile) means the last
 * one. Returns the same array when nothing moves.
 */
export function moveImageEntry<T>(
  items: T[],
  keys: readonly (string | null)[],
  key: string,
  position: number,
): T[] {
  const slots = keys.flatMap((candidate, index) => (candidate === null ? [] : [index]));
  const from = slots.findIndex((slot) => keys[slot] === key);
  const to = Math.max(0, Math.min(position, slots.length - 1));
  if (from < 0 || from === to) return items;
  const order = [...slots];
  order.splice(to, 0, ...order.splice(from, 1));
  const next = [...items];
  slots.forEach((slot, index) => {
    next[slot] = items[order[index]];
  });
  return next;
}

/** Moves an image in whatever the attachment list is now (see `moveImageEntry`). */
export function moveImageAttachment<T extends ComposerAttachment>(
  attachments: T[],
  key: string,
  position: number,
): T[] {
  return moveImageEntry(attachments, getReorderableImageKeys(attachments), key, position);
}
