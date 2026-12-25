import type { WireDraft } from "@/composer/draft-sync/wire";

/** A stored draft whose changes this device's draft includes, with its content at that revision. */
export interface IncludedDraft {
  revision: number;
  draft: WireDraft;
  /**
   * `own`: written here, so it counts as fully included only when the revision before it does; a
   * write of another device may have been stored in between. `partial`: another device's draft
   * whose text was held back because the owner was writing here.
   */
  kind: "own" | "whole" | "partial";
}

/** Enough for the writes under way on a slow link. An older base counts as unknown. */
const INCLUDED_DRAFT_LIMIT = 16;

/** `included` plus `entry`, by revision; the latest and the one to name as base stay. */
export function includeDraft(
  included: readonly IncludedDraft[],
  entry: IncludedDraft,
): IncludedDraft[] {
  const all = [...included.filter(({ revision }) => revision !== entry.revision), entry].sort(
    (a, b) => a.revision - b.revision,
  );
  const base = getBaseRevision(all);
  const firstKept = all.length - INCLUDED_DRAFT_LIMIT;
  return all.filter(({ revision }, index) => revision === base || index >= firstKept);
}

/**
 * The latest revision up to which the local draft includes everything, for a write to name as its
 * base. Naming a revision with something missing would make that look removed here.
 */
export function getBaseRevision(included: readonly IncludedDraft[]): number | undefined {
  let base: number | undefined;
  for (const { revision, kind } of included) {
    if (kind === "whole" || (kind === "own" && revision - 1 === base)) base = revision;
  }
  return base;
}

/**
 * The draft to compare a stored one with: the latest included here that its writer had included
 * too. Null when none is known, for example after this app was restarted.
 */
export function findCommonDraft(
  included: readonly IncludedDraft[],
  stored: { revision: number; baseRevision?: number },
): WireDraft | null {
  // COMPAT(composerDraftBaseRevision): added in v0.5.199, remove after 2027-06-26. A daemon before
  // it does not pass the base on; the writer is then taken to have seen the draft before its own.
  const base = stored.baseRevision ?? stored.revision - 1;
  return included.findLast(({ revision }) => revision <= base)?.draft ?? null;
}
