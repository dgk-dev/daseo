const retentionCounts = new Map<string, number>();
/**
 * Newly stored attachments that no state has named yet, with whether something retained them
 * since. Between the import and the draft, the other images of a batch may still be importing.
 */
const freshAttachments = new Map<string, { wasRetained: boolean }>();

export function retainAttachmentForGarbageCollection(attachmentId: string): () => void {
  retentionCounts.set(attachmentId, (retentionCounts.get(attachmentId) ?? 0) + 1);
  const fresh = freshAttachments.get(attachmentId);
  if (fresh) fresh.wasRetained = true;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const nextCount = (retentionCounts.get(attachmentId) ?? 1) - 1;
    if (nextCount <= 0) {
      retentionCounts.delete(attachmentId);
      return;
    }
    retentionCounts.set(attachmentId, nextCount);
  };
}

export function collectRetainedAttachmentIds(): ReadonlySet<string> {
  return new Set(retentionCounts.keys());
}

/** Keeps a newly stored attachment until some state has named it. One already retained has one. */
export function markAttachmentFresh(attachmentId: string): void {
  if (!retentionCounts.has(attachmentId)) {
    freshAttachments.set(attachmentId, { wasRetained: false });
  }
}

export function forgetFreshAttachment(attachmentId: string): void {
  freshAttachments.delete(attachmentId);
}

export function collectFreshAttachmentIds(): ReadonlySet<string> {
  return new Set(freshAttachments.keys());
}

/** The fresh attachments that some state names now or has retained: the normal rule applies next. */
export function collectNamedFreshAttachmentIds(referencedIds: ReadonlySet<string>): string[] {
  return [...freshAttachments].flatMap(([id, { wasRetained }]) =>
    wasRetained || referencedIds.has(id) ? [id] : [],
  );
}
