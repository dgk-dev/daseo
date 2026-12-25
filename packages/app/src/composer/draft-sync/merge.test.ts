import { describe, expect, it } from "vitest";
import type { UserComposerAttachment } from "@/attachments/types";
import {
  includeDraft,
  findCommonDraft,
  getBaseRevision,
  type IncludedDraft,
} from "./included-drafts";
import { mergeDrafts, type DraftSide } from "./merge";
import { toWireDraft } from "./wire";

// Daseo delta 139: combining a draft changed on two devices. One letter is one uploaded photo;
// "*" is a photo still uploading and "f" a workspace file.

function attachment(id: string): UserComposerAttachment {
  if (id === "f")
    return { kind: "workspace_file", path: "a.ts", selection: { kind: "whole_file" } };
  const hostUpload = { uploadId: `upload_${id}`, mimeType: "image/png", thumbnail: null };
  return {
    kind: "image",
    metadata: {
      id,
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: id,
      createdAt: 0,
      ...(id === "*" ? {} : { hostUpload }),
    },
  };
}

function draft(ids: string, text = "") {
  return { text, attachments: Array.from(ids, attachment) };
}

function merge(base: string | null, local: string, remote: string, later: DraftSide): string {
  const merged = mergeDrafts({
    base: base === null ? null : toWireDraft(draft(base)),
    local: draft(local),
    remote: toWireDraft(draft(remote)),
    serverId: "srv",
    later: { text: later, attachments: later },
  });
  return merged.attachments
    .map((entry) => (entry.kind === "image" ? entry.metadata.id : "f"))
    .join("");
}

describe("mergeDrafts", () => {
  it.each([
    ["adds of both sides", "a", "am", "ap", "remote", "amp"],
    ["a removal on the other side", "abc", "abc", "ac", "local", "ac"],
    ["a removal here", "abc", "ac", "abcd", "remote", "acd"],
    ["the same photo removed on both sides", "ab", "a", "a", "local", "a"],
    ["an order changed only there", "abc", "abc", "cab", "local", "cab"],
    ["an order changed only here", "abc", "cab", "abc", "remote", "cab"],
    ["two new orders, the later one there", "abc", "cba", "bca", "remote", "bca"],
    ["two new orders, the later one here", "abc", "cba", "bca", "local", "cba"],
    ["a new order and a new photo", "abc", "cab", "abcd", "remote", "cabd"],
    ["a photo still uploading, in its place", "ab", "a*b", "ab", "remote", "a*b"],
    ["another attachment between photos", "afb", "afbc", "bfa", "remote", "bfac"],
  ] as const)("keeps %s", (_label, base, local, remote, later, expected) => {
    expect(merge(base, local, remote, later)).toBe(expected);
  });

  it("removes nothing when it is unknown what both sides had", () => {
    expect(merge(null, "ab", "bc", "remote")).toBe("abc");
  });

  it.each([
    ["written there", "a", "a", "ab", "ab"],
    ["written here", "a", "ac", "a", "ac"],
    ["written on both sides, the later one", "a", "ac", "ab", "ab"],
    ["emptied here, written there", "a", "", "ab", "ab"],
    ["emptied there, written here", "a", "ac", "", "ac"],
    ["emptied there", "a", "a", "", ""],
  ])("takes the text %s", (_label, base, local, remote, expected) => {
    const merged = mergeDrafts({
      base: { text: base, attachments: [] },
      local: draft("", local),
      remote: { text: remote, attachments: [] },
      serverId: "srv",
      later: { text: "remote", attachments: "remote" },
    });
    expect(merged.text).toBe(expected);
  });
});

describe("included drafts", () => {
  const entry = (revision: number, kind: IncludedDraft["kind"]): IncludedDraft => ({
    revision,
    kind,
    draft: { text: `${revision}`, attachments: [] },
  });
  const include = (...entries: IncludedDraft[]) =>
    entries.reduce<IncludedDraft[]>(includeDraft, []);

  it("names an own write as base only once the one stored before it is included", () => {
    const crossed = include(entry(4, "whole"), entry(6, "own"));
    expect(getBaseRevision(crossed)).toBe(4);
    expect(getBaseRevision(includeDraft(crossed, entry(5, "whole")))).toBe(6);
    expect(getBaseRevision(includeDraft(crossed, entry(5, "partial")))).toBe(4);
  });

  it("finds the latest draft both devices had", () => {
    const included = include(entry(2, "whole"), entry(3, "own"), entry(5, "whole"));
    expect(findCommonDraft(included, { revision: 6, baseRevision: 3 })?.text).toBe("3");
    expect(findCommonDraft(included, { revision: 6, baseRevision: 4 })?.text).toBe("3");
    expect(findCommonDraft(included, { revision: 6, baseRevision: 1 })).toBeNull();
    // A daemon that does not pass the base on.
    expect(findCommonDraft(included, { revision: 6 })?.text).toBe("5");
  });

  it("stays small and keeps the base", () => {
    const own = Array.from({ length: 40 }, (_, index) => entry(index + 6, "own"));
    const included = include(entry(4, "whole"), ...own);
    expect(included).toHaveLength(17);
    expect(getBaseRevision(included)).toBe(4);
  });
});
