import { describe, expect, it } from "vitest";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import {
  getImageNumbers,
  getReorderableImageKeys,
  getSentImageNumber,
  moveImageAttachment,
} from "./image-order";
import { splitComposerAttachmentsForSubmit } from "./submit";

function metadata(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 0,
  };
}

function image(id: string): ComposerAttachment {
  return { kind: "image", metadata: metadata(id) };
}

function file(id: string): ComposerAttachment {
  return {
    kind: "file",
    attachment: {
      type: "uploaded_file",
      id,
      fileName: `${id}.txt`,
      mimeType: "text/plain",
      size: 1,
      path: `/tmp/${id}.txt`,
    },
  };
}

function browserElement(id: string, screenshotId?: string): ComposerAttachment {
  return {
    kind: "browser_element",
    attachment: {
      url: `https://example.com/${id}`,
      selector: "#x",
      tag: "div",
      text: "",
      outerHTML: "<div></div>",
      computedStyles: {},
      boundingRect: { x: 0, y: 0, width: 1, height: 1 },
      reactSource: null,
      parentChain: [],
      children: [],
      formatted: "div",
      ...(screenshotId ? { screenshot: metadata(screenshotId) } : {}),
    },
  };
}

const names = (attachments: readonly ComposerAttachment[]) =>
  attachments.map((attachment) => {
    if (attachment.kind === "image") return attachment.metadata.id;
    if (attachment.kind === "file") return attachment.attachment.id;
    return attachment.kind;
  });

describe("image numbers", () => {
  it("are the positions in the images list the submit sends", () => {
    const attachments = [
      image("a"),
      file("doc"),
      image("b"),
      browserElement("no-shot"),
      browserElement("shot", "s"),
      image("c"),
    ];
    const numbers = getImageNumbers(attachments);
    expect(numbers).toEqual([1, null, 2, null, 3, 4]);

    const sent = splitComposerAttachmentsForSubmit(attachments).images;
    const idByNumber = new Map([
      [1, "a"],
      [2, "b"],
      [3, "s"],
      [4, "c"],
    ]);
    expect(sent.map((entry) => entry.id)).toEqual(sent.map((_, i) => idByNumber.get(i + 1)));
    expect(sent).toHaveLength(4);
  });

  it("are left out for a single image", () => {
    expect(getImageNumbers([image("a"), file("doc")])).toEqual([null, null]);
    expect(getImageNumbers([image("a"), browserElement("shot", "s")])).toEqual([1, 2]);
  });

  it("are left out of a sent message whose preview is missing", () => {
    expect(getSentImageNumber({ index: 1, imageCount: 3, missingImageCount: 0 })).toBe(2);
    expect(getSentImageNumber({ index: 0, imageCount: 1, missingImageCount: 0 })).toBeNull();
    expect(getSentImageNumber({ index: 0, imageCount: 3, missingImageCount: 1 })).toBeNull();
  });
});

describe("moveImageAttachment", () => {
  it("moves an image among the images and keeps every other attachment in its place", () => {
    const attachments = [image("a"), file("doc"), image("b"), image("c"), file("log")];
    expect(names(moveImageAttachment(attachments, "c", 0))).toEqual(["c", "doc", "a", "b", "log"]);
    expect(names(moveImageAttachment(attachments, "a", 2))).toEqual(["b", "doc", "c", "a", "log"]);
  });

  it("sends the images in the new order", () => {
    const moved = moveImageAttachment(["a", "b", "c", "d"].map(image), "c", 0);
    expect(splitComposerAttachmentsForSubmit(moved).images.map((entry) => entry.id)).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("moves across a long list", () => {
    const ids = Array.from({ length: 12 }, (_, index) => `i${index}`);
    expect(names(moveImageAttachment(ids.map(image), "i11", 0))).toEqual([
      "i11",
      ...ids.slice(0, 11),
    ]);
  });

  it("changes nothing for an image that was removed or is already there", () => {
    const attachments = [image("a"), image("b")];
    expect(moveImageAttachment(attachments, "gone", 0)).toBe(attachments);
    expect(moveImageAttachment(attachments, "b", 1)).toBe(attachments);
    expect(moveImageAttachment(attachments, "b", 9)).toBe(attachments);
  });

  it("keeps an image that was attached after the drag began", () => {
    const attachments = [image("a"), image("b"), image("new")];
    expect(names(moveImageAttachment(attachments, "b", 0))).toEqual(["b", "a", "new"]);
  });

  it("tells two entries of the same photo apart", () => {
    const attachments = [image("a"), image("b"), image("a")];
    expect(getReorderableImageKeys(attachments)).toEqual(["a", "b", "a#2"]);
    expect(names(moveImageAttachment(attachments, "a#2", 1))).toEqual(["a", "a", "b"]);
  });
});
