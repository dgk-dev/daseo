import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata, AttachmentStore, SaveAttachmentInput } from "@/attachments/types";
import {
  collectFreshAttachmentIds,
  forgetFreshAttachment,
  retainAttachmentForGarbageCollection,
} from "./gc-retention";
import { __setAttachmentStoreForTests } from "./store";
import { hostUploadThumbnails } from "./host-upload-thumbnails";
import {
  deleteAttachments,
  encodeAttachmentsForSend,
  garbageCollectAttachments,
  persistAttachmentFromBytes,
  resolveAttachmentPreviewUrl,
} from "./service";

function createAttachment(input: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return {
    id: input.id ?? "att_1",
    mimeType: input.mimeType ?? "image/png",
    storageType: input.storageType ?? "web-indexeddb",
    storageKey: input.storageKey ?? "att_1",
    fileName: input.fileName,
    byteSize: input.byteSize,
    createdAt: input.createdAt ?? 1700000000000,
  };
}

function createRecordingStore(): AttachmentStore & {
  savedSources: SaveAttachmentInput[];
  releasedUrls: string[];
} {
  const savedSources: SaveAttachmentInput[] = [];
  const releasedUrls: string[] = [];

  return {
    storageType: "web-indexeddb",
    savedSources,
    releasedUrls,
    async save(input) {
      savedSources.push(input);
      return createAttachment({
        id: input.id,
        mimeType: input.mimeType,
        fileName: input.fileName,
        byteSize: 4,
      });
    },
    async encodeBase64({ attachment }) {
      return `${attachment.id}:base64`;
    },
    async resolvePreviewUrl({ attachment }) {
      return `blob:${attachment.id}`;
    },
    async releasePreviewUrl({ url }) {
      releasedUrls.push(url);
    },
    async delete() {},
    async garbageCollect() {},
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** A store that keeps real bytes, for paths that decode what they stored. */
function createBytesStore(): AttachmentStore & { deletedIds: string[] } {
  const bytesById = new Map<string, Uint8Array>();
  const deletedIds: string[] = [];
  let next = 0;
  return {
    storageType: "web-indexeddb",
    deletedIds,
    async save(input) {
      const id = input.id ?? `saved_${(next += 1)}`;
      let bytes: Uint8Array;
      if (input.source.kind === "bytes") bytes = input.source.bytes;
      else if (input.source.kind === "blob")
        bytes = new Uint8Array(await input.source.blob.arrayBuffer());
      else throw new Error("unsupported source in test");
      bytesById.set(id, bytes);
      return createAttachment({
        id,
        storageKey: id,
        mimeType: input.mimeType,
        fileName: input.fileName,
        byteSize: bytes.byteLength,
      });
    },
    async encodeBase64({ attachment }) {
      return bytesToBase64(bytesById.get(attachment.id) ?? new Uint8Array());
    },
    async resolvePreviewUrl({ attachment }) {
      return `blob:${attachment.id}`;
    },
    async delete({ attachment }) {
      deletedIds.push(attachment.id);
      bytesById.delete(attachment.id);
    },
    async garbageCollect() {},
  };
}

function forgetFreshAttachments(): void {
  for (const id of collectFreshAttachmentIds()) forgetFreshAttachment(id);
}

describe("attachment service", () => {
  afterEach(() => {
    forgetFreshAttachments();
    __setAttachmentStoreForTests(null);
    vi.unstubAllGlobals();
  });

  it("persists raw bytes without requiring a base64 wrapper", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const bytes = new Uint8Array([0, 1, 2, 3]);

    const attachment = await persistAttachmentFromBytes({
      id: "att_bytes",
      bytes,
      mimeType: "image/png",
      fileName: "image.png",
    });

    expect(attachment).toEqual({
      id: "att_bytes",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "att_1",
      fileName: "image.png",
      byteSize: 4,
      createdAt: 1700000000000,
    });
    expect(store.savedSources).toEqual([
      {
        id: "att_bytes",
        mimeType: "image/png",
        fileName: "image.png",
        source: { kind: "bytes", bytes },
      },
    ]);
  });

  it("keeps provider send output byte-compatible", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const attachment = createAttachment({ id: "att_send", mimeType: "image/jpeg" });
    const legacyJpgAttachment = createAttachment({ id: "att_jpg", mimeType: "image/jpg" });

    await expect(encodeAttachmentsForSend([attachment, legacyJpgAttachment])).resolves.toEqual([
      { data: "att_send:base64", mimeType: "image/jpeg" },
      { data: "att_jpg:base64", mimeType: "image/jpeg" },
    ]);
  });

  it("fails the whole send instead of silently omitting an unreadable image", async () => {
    const store: AttachmentStore = {
      ...createRecordingStore(),
      async encodeBase64() {
        throw new Error("missing attachment bytes");
      },
    };
    __setAttachmentStoreForTests(store);

    await expect(
      encodeAttachmentsForSend([
        createAttachment({ id: "att_missing", fileName: "clipboard.png" }),
      ]),
    ).rejects.toThrow("Failed to read image attachment 'clipboard.png'. The message was not sent.");
  });

  it("rejects an empty encoded image instead of sending an invisible attachment", async () => {
    const store: AttachmentStore = {
      ...createRecordingStore(),
      async encodeBase64() {
        return "";
      },
    };
    __setAttachmentStoreForTests(store);

    await expect(encodeAttachmentsForSend([createAttachment({ id: "att_empty" })])).rejects.toThrow(
      "Failed to read image attachment 'att_empty'. The message was not sent.",
    );
  });

  it("rejects provider-incompatible formats before silently dropping them", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);

    await expect(
      encodeAttachmentsForSend([
        createAttachment({
          id: "att_heic",
          mimeType: "image/heic",
          fileName: "camera.heic",
        }),
      ]),
    ).rejects.toThrow("Unsupported image format 'image/heic'. Use PNG, JPEG, GIF, or WebP.");
  });

  it("refuses at attach time an image format this runtime cannot convert, instead of failing at send", async () => {
    const store = createBytesStore();
    __setAttachmentStoreForTests(store);
    vi.stubGlobal("createImageBitmap", undefined);

    await expect(
      persistAttachmentFromBytes({
        id: "att_heic",
        bytes: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
        mimeType: "image/heic",
        fileName: "camera.heic",
      }),
    ).rejects.toThrow("camera.heic is a HEIC image, which this device can't convert");
    expect(store.deletedIds).toEqual(["att_heic"]);
  });

  it("converts a decodable BMP to JPEG when it is attached", async () => {
    const store = createBytesStore();
    __setAttachmentStoreForTests(store);
    const bitmap = { width: 2, height: 1, close: vi.fn() };
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bitmap),
    );
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
        }
        async convertToBlob() {
          return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
        }
      },
    );
    const bmp = new Uint8Array(30);
    bmp.set([0x42, 0x4d]);
    new DataView(bmp.buffer).setUint32(14, 40, true);
    new DataView(bmp.buffer).setInt32(18, 2, true);
    new DataView(bmp.buffer).setInt32(22, 1, true);

    const attachment = await persistAttachmentFromBytes({
      id: "att_bmp",
      bytes: bmp,
      mimeType: "image/bmp",
      fileName: "diagram.bmp",
    });

    expect(attachment).toMatchObject({ mimeType: "image/jpeg", fileName: "diagram.jpg" });
    expect(store.deletedIds).toEqual(["att_bmp"]);
    expect(bitmap.close).toHaveBeenCalled();
  });

  it("does not collect an attachment persisted while garbage collection is starting", async () => {
    let releaseSave: () => void = () => undefined;
    let reportSaveStarted: () => void = () => undefined;
    const saveStarted = new Promise<void>((resolve) => {
      reportSaveStarted = resolve;
    });
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const garbageCollections: string[][] = [];
    const store: AttachmentStore = {
      ...createRecordingStore(),
      async save(input) {
        reportSaveStarted();
        await saveGate;
        return createAttachment({ id: input.id });
      },
      async garbageCollect({ referencedIds }) {
        garbageCollections.push([...referencedIds]);
      },
    };
    __setAttachmentStoreForTests(store);

    const persist = persistAttachmentFromBytes({
      id: "assistant-preview",
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
    });
    await saveStarted;
    const collect = garbageCollectAttachments({ referencedIds: new Set() });

    try {
      await Promise.resolve();
      expect(garbageCollections).toEqual([]);
    } finally {
      releaseSave();
      await Promise.all([persist, collect]);
    }

    expect(garbageCollections).toEqual([["assistant-preview"]]);
  });
});

describe("clean-up and freshly imported attachments", () => {
  afterEach(() => {
    forgetFreshAttachments();
    __setAttachmentStoreForTests(null);
  });

  /** Holds real files and collects them; `slowId` finishes saving when `finishSlow` is called. */
  function createCollectingStore(slowId?: string) {
    const store = createBytesStore();
    const files = new Set<string>();
    const slow = Promise.withResolvers<void>();
    __setAttachmentStoreForTests({
      ...store,
      async save(input) {
        const saved = await store.save(input);
        if (input.id === slowId) await slow.promise;
        files.add(saved.id);
        return saved;
      },
      async delete({ attachment }) {
        files.delete(attachment.id);
      },
      async garbageCollect({ referencedIds }) {
        for (const id of files) if (!referencedIds.has(id)) files.delete(id);
      },
    });
    return { files, finishSlow: () => slow.resolve() };
  }

  const importImage = (id: string) =>
    persistAttachmentFromBytes({ id, bytes: new Uint8Array([1]), mimeType: "image/png" });
  const cleanUp = (...referenced: string[]) =>
    garbageCollectAttachments({ referencedIds: new Set(referenced) });

  it("keeps the first image of a batch while the second is still importing", async () => {
    const { files, finishSlow } = createCollectingStore("batch-2");
    const first = importImage("batch-1");
    const second = importImage("batch-2");
    await first;
    // A keystroke during the import: no draft names either image yet.
    const collected = cleanUp();
    finishSlow();
    const batch = [await first, await second];
    await collected;
    await cleanUp();
    expect([...files]).toEqual(["batch-1", "batch-2"]);
    await expect(encodeAttachmentsForSend(batch)).resolves.toHaveLength(2);

    await cleanUp("batch-1", "batch-2");
    // The second one is removed from the draft.
    await cleanUp("batch-1");
    expect([...files]).toEqual(["batch-1"]);
  });

  it("keeps an image a clean-up started before it was added knows nothing of", async () => {
    const { files, finishSlow } = createCollectingStore("stale-2");
    const image = await importImage("stale-1");
    const slow = importImage("stale-2");
    const stale = [cleanUp(), cleanUp()];
    // Meanwhile it is added, sent, and named by the outbox.
    retainAttachmentForGarbageCollection(image.id)();
    const current = cleanUp("stale-1");
    finishSlow();
    await Promise.all([slow, ...stale, current]);
    expect(files.has("stale-1")).toBe(true);
    await cleanUp();
    expect(files.has("stale-1")).toBe(false);
  });

  it("collects a preview once whatever showed it let go of it", async () => {
    const { files } = createCollectingStore();
    await importImage("preview");
    retainAttachmentForGarbageCollection("preview")();
    await cleanUp();
    await cleanUp();
    expect([...files]).toEqual([]);
  });

  it("forgets an attachment that is deleted", async () => {
    createCollectingStore();
    const image = await importImage("deleted");
    await deleteAttachments([image]);
    expect(collectFreshAttachmentIds()).not.toContain("deleted");
  });
});

describe("an image attached on another device (delta 139)", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
  });

  const hostImage: AttachmentMetadata = {
    ...createAttachment({ id: "remote", storageType: "host-upload", storageKey: "upload_x" }),
    hostUpload: {
      uploadId: "upload_x",
      mimeType: "image/jpeg",
      thumbnail: { mimeType: "image/jpeg", width: 4, height: 3 },
      serverId: "srv-preview",
    },
  };

  it("previews as its thumbnail, fetched from its host, without touching this device's store", async () => {
    const store = createRecordingStore();
    const resolve = vi.spyOn(store, "resolvePreviewUrl");
    __setAttachmentStoreForTests(store);
    const fetched: string[] = [];
    const unregister = hostUploadThumbnails.register("srv-preview", async (uploadId) => {
      fetched.push(uploadId);
      return { data: "AAAA", mimeType: "image/jpeg", width: 4, height: 3 };
    });
    try {
      await expect(resolveAttachmentPreviewUrl(hostImage)).resolves.toBe(
        "data:image/jpeg;base64,AAAA",
      );
      expect(fetched).toEqual(["upload_x"]);
      expect(resolve).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("is never deleted from or encoded out of this device's store", async () => {
    const store = createRecordingStore();
    const remove = vi.spyOn(store, "delete");
    __setAttachmentStoreForTests(store);
    await deleteAttachments([hostImage]);
    expect(remove).not.toHaveBeenCalled();
    await expect(encodeAttachmentsForSend([hostImage])).rejects.toThrow("stored on the host");
  });
});
