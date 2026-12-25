/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ImageAttachment } from "@/composer/types";
import { useImageImports } from "./use-image-imports";

function image(id: string): ImageAttachment {
  return { id, mimeType: "image/png", storageType: "web-indexeddb", storageKey: id, createdAt: 0 };
}

function renderImports() {
  const added: string[] = [];
  const addImages = (images: ImageAttachment[]) => {
    for (const { id } of images) added.push(id);
  };
  const { result } = renderHook(() => useImageImports(addImages));
  return { added, imports: result };
}

const messageOf = (error: Error) => error.message;

describe("useImageImports", () => {
  it("adds batches in the order they were given and is importing until the last one is in", async () => {
    const { added, imports } = renderImports();
    const slow = Promise.withResolvers<ImageAttachment[]>();
    const broken = Promise.withResolvers<ImageAttachment[]>();
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    let third: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = imports.current.importImages(slow.promise);
      second = imports.current.importImages(broken.promise).catch(messageOf);
      third = imports.current.importImages(Promise.resolve([image("4")]));
    });
    await act(async () => broken.reject(new Error("unreadable")));
    expect(added).toEqual([]);
    expect(imports.current.isImporting).toBe(true);

    await act(async () => {
      slow.resolve([image("1"), image("2")]);
      await Promise.all([first, second, third]);
    });
    expect(added).toEqual(["1", "2", "4"]);
    expect(await second).toBe("unreadable");
    expect(imports.current.isImporting).toBe(false);
  });
});
