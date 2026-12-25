import { describe, expect, it } from "vitest";
import { ComposerDraftRequestError } from "@getpaseo/client/internal/daemon-client";
import type { ComposerDraft, ComposerDraftAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata, HostUploadReference } from "@/attachments/types";
import type { DraftInput } from "@/stores/draft-store/state";
import type { ComposerActivitySource } from "./composer-activity";
import {
  ComposerDraftSync,
  DRAFT_PUSH_DEBOUNCE_MS,
  type ComposerDraftSyncClient,
} from "./draft-sync";

// Daseo delta 139. A fake daemon with the real store semantics (rising revision, conditional
// clear, push to every subscriber), a manual clock for timers, and a scripted composer activity.

const KEY = "agent:srv:a1";

/** One device's connection: what it sends or is sent can be held back, as on a slow network. */
class Link {
  private requests: Array<() => void> | null = null;
  private updates: Array<() => void> | null = null;

  holdRequests(): void {
    this.requests ??= [];
  }

  holdUpdates(): void {
    this.updates ??= [];
  }

  async release(): Promise<void> {
    const held = [...(this.requests ?? []), ...(this.updates ?? [])];
    this.requests = null;
    this.updates = null;
    for (const resume of held) resume();
    await flush();
  }

  async request(): Promise<void> {
    const held = this.requests;
    if (held) await new Promise<void>((resolve) => held.push(resolve));
  }

  deliver(update: () => void): void {
    if (this.updates) this.updates.push(update);
    else update();
  }
}

class FakeDaemon {
  draft: ComposerDraft | null = null;
  now = 1_000;
  /** Set where the time between two writes matters; without it the daemon's clock stands still. */
  timers: Timers | null = null;
  readonly listeners = new Set<(draft: ComposerDraft) => void>();
  readonly writes: Array<{ text: string; clientId: string }> = [];
  readonly uploads: string[] = [];
  readonly lists: Array<Record<string, number> | undefined> = [];
  agentExists = true;
  /** False for a daemon from before drafts carried their base revision. */
  passesBase = true;

  store(input: {
    text: string;
    attachments: ComposerDraftAttachment[];
    clientId: string;
    baseRevision?: number;
  }) {
    this.draft = {
      agentId: "a1",
      text: input.text,
      attachments: input.attachments,
      revision: (this.draft?.revision ?? 0) + 1,
      updatedAt: this.now + (this.timers?.now ?? 0),
      clientId: input.clientId,
      ...(this.passesBase && input.baseRevision !== undefined
        ? { baseRevision: input.baseRevision }
        : {}),
    };
    for (const listener of this.listeners) listener(this.draft);
    return this.draft;
  }

  get images(): string {
    return (this.draft?.attachments ?? []).map((entry) => entry.id).join("");
  }

  client(link = new Link()): ComposerDraftSyncClient {
    const client = {
      listComposerDrafts: async (options: { knownRevisions?: Record<string, number> } = {}) => {
        this.lists.push(options.knownRevisions);
        const known = options.knownRevisions ?? {};
        return this.draft && known[this.draft.agentId] !== this.draft.revision ? [this.draft] : [];
      },
      setComposerDraft: async (input: {
        text: string;
        attachments: ComposerDraftAttachment[];
        clientId: string;
        baseRevision?: number;
      }) => {
        await link.request();
        this.writes.push({ text: input.text, clientId: input.clientId });
        if (!this.agentExists) {
          throw new ComposerDraftRequestError("Agent a1 does not exist.", "agent_not_found");
        }
        return this.store(input);
      },
      clearComposerDraft: async (input: { clientId: string; revision: number }) => {
        await link.request();
        this.writes.push({ text: "<clear>", clientId: input.clientId });
        if (!this.agentExists) {
          throw new ComposerDraftRequestError("Agent a1 does not exist.", "agent_not_found");
        }
        if (!this.draft) return { draft: null, cleared: true };
        if (this.draft.revision > input.revision) return { draft: this.draft, cleared: false };
        const cleared = this.store({
          text: "",
          attachments: [],
          clientId: input.clientId,
          baseRevision: input.revision,
        });
        return { draft: cleared, cleared: true };
      },
      on: (_type: string, handler: (message: { payload: { draft: ComposerDraft } }) => void) => {
        const listener = (draft: ComposerDraft) =>
          link.deliver(() => handler({ payload: { draft } }));
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      uploadFile: async () => {
        throw new Error("not used");
      },
    };
    return client as unknown as ComposerDraftSyncClient;
  }
}

class Timers {
  now = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; callback: () => void }>();

  set = (callback: () => void, ms: number): unknown => {
    const id = this.next++;
    this.pending.set(id, { at: this.now + ms, callback });
    return id;
  };

  clear = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, timer]) => timer.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.now = due[1].at;
      due[1].callback();
      await flush();
    }
    this.now = until;
    await flush();
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

class FakeActivity implements ComposerActivitySource {
  busy = false;
  editIdleInMs: number | null = null;
  private readonly listeners = new Set<(draftKey: string | null) => void>();

  isBusy(): boolean {
    return this.busy;
  }

  msUntilEditIdle(): number | null {
    return this.editIdleInMs;
  }

  onMaybeIdle(listener: (draftKey: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  release(draftKey: string | null): void {
    this.busy = false;
    this.editIdleInMs = null;
    for (const listener of this.listeners) listener(draftKey);
  }
}

function image(id: string, hostUpload?: HostUploadReference): DraftInput["attachments"][number] {
  const metadata: AttachmentMetadata = {
    id,
    mimeType: "image/png",
    storageType: "native-file",
    storageKey: `/cache/${id}.png`,
    fileName: `${id}.png`,
    byteSize: 10,
    createdAt: 1,
    ...(hostUpload ? { hostUpload } : {}),
  };
  return { kind: "image", metadata };
}

function uploaded(id: string): DraftInput["attachments"][number] {
  return image(id, { uploadId: `upload_${id}`, mimeType: "image/png", thumbnail: null });
}

/** The draft with these images in this order, its own copies kept. */
function withImages(draft: DraftInput | undefined, ids: string): DraftInput {
  const own = new Map(draft?.attachments.map((entry) => [imageIds([entry]), entry] as const));
  return {
    text: draft?.text ?? "",
    attachments: Array.from(ids, (id) => own.get(id) ?? uploaded(id)),
  };
}

function sorted(ids: string): string {
  return Array.from(ids).sort().join("");
}

function imageIds(attachments: DraftInput["attachments"]): string {
  return attachments
    .map((attachment) => (attachment.kind === "image" ? attachment.metadata.id : "?"))
    .join("");
}

function createDevice(options: {
  daemon: FakeDaemon;
  clientId: string;
  timers: Timers;
  activity?: FakeActivity;
  uploadImage?: (attachment: AttachmentMetadata) => Promise<HostUploadReference>;
  local?: { draft: DraftInput | undefined; updatedAt: number };
}) {
  let local = options.local ?? { draft: undefined as DraftInput | undefined, updatedAt: 0 };
  const listeners = new Set<(keys: string[]) => void>();
  const applied: DraftInput[] = [];
  /** Texts put into the editor while the owner was writing in it; must stay empty. */
  const refedWhileBusy: string[] = [];
  const link = new Link();
  const activity = options.activity ?? new FakeActivity();
  const setLocal = (draft: DraftInput | undefined) => {
    local = { draft, updatedAt: options.timers.now + options.daemon.now };
    for (const listener of listeners) listener([KEY]);
  };
  const sync = new ComposerDraftSync({
    clientId: options.clientId,
    readLocal: () => local,
    listLocalKeys: () => (local.draft || local.updatedAt > 0 ? [KEY] : []),
    applyRemote: (_key, draft) => {
      applied.push(draft);
      if (activity.busy && draft.text !== (local.draft?.text ?? ""))
        refedWhileBusy.push(draft.text);
      setLocal(draft.text || draft.attachments.length > 0 ? draft : undefined);
    },
    attachHostUpload: (_key, attachmentId, upload) => {
      if (!local.draft) return;
      setLocal({
        ...local.draft,
        attachments: local.draft.attachments.map((attachment) =>
          attachment.kind === "image" && attachment.metadata.id === attachmentId
            ? { kind: "image", metadata: { ...attachment.metadata, hostUpload: upload } }
            : attachment,
        ),
      });
    },
    subscribeLocal: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    whenLocalReady: async () => undefined,
    activity,
    registerThumbnailSource: () => () => undefined,
    uploadImage: async (_client, attachment) =>
      options.uploadImage ? options.uploadImage(attachment) : Promise.reject(new Error("offline")),
    setTimer: options.timers.set,
    clearTimer: options.timers.clear,
    warn: () => undefined,
  });
  return {
    sync,
    activity,
    applied,
    refedWhileBusy,
    link,
    type: (text: string) =>
      setLocal(text ? { text, attachments: local.draft?.attachments ?? [] } : undefined),
    setLocal,
    get local() {
      return local.draft;
    },
    get images() {
      return imageIds(local.draft?.attachments ?? []);
    },
    attach: () => sync.attach("srv", options.daemon.client(link)),
  };
}

/** Repeatable pseudo-random numbers below 1 (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** One connection with a delay. Order is kept each way; closing it loses what is under way. */
class SlowLink {
  private isOpen = true;
  private readonly freeAt = { up: 0, down: 0 };
  private readonly unanswered = new Set<(error: Error) => void>();

  constructor(
    private readonly timers: Timers,
    private readonly delayMs: () => number,
  ) {}

  send(way: "up" | "down", arrive: () => void): void {
    const at = Math.max(this.freeAt[way], this.timers.now + this.delayMs());
    this.freeAt[way] = at;
    this.timers.set(() => {
      if (this.isOpen) arrive();
    }, at - this.timers.now);
  }

  async call<T>(request: () => Promise<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.unanswered.add(reject);
    this.send("up", () => {
      const answer = (value: T) => this.send("down", () => resolve(value));
      void request().then(answer);
    });
    return promise;
  }

  close(): void {
    this.isOpen = false;
    for (const reject of this.unanswered) reject(new Error("closed"));
  }

  client(daemon: FakeDaemon): ComposerDraftSyncClient {
    const direct = daemon.client();
    const listen = direct.on as (type: string, handler: (message: unknown) => void) => () => void;
    const client = {
      listComposerDrafts: (input: never) => this.call(() => direct.listComposerDrafts(input)),
      setComposerDraft: (input: never) => this.call(() => direct.setComposerDraft(input)),
      clearComposerDraft: (input: never) => this.call(() => direct.clearComposerDraft(input)),
      on: (type: string, handler: (message: unknown) => void) =>
        listen(type, (message) => this.send("down", () => handler(message))),
    };
    return client as unknown as ComposerDraftSyncClient;
  }
}

/** Random photo changes, typing, and disconnects on two devices, then everything settles. */
async function runTwoDevices(seed: number) {
  const random = createRandom(seed);
  const below = (limit: number) => Math.floor(random() * limit);
  const daemon = new FakeDaemon();
  const timers = new Timers();
  daemon.timers = timers;
  const maxDelayMs = [30, 150, 600, 1500][seed % 4];
  const connections = ["mac", "phone"].map((clientId) => {
    const device = createDevice({ daemon, clientId, timers });
    const connect = () => {
      const link = new SlowLink(timers, () => 20 + below(maxDelayMs - 19));
      void device.sync.attach("srv", link.client(daemon));
      return link;
    };
    return { device, connect, link: connect() };
  });
  await flush();
  await timers.advance(5000);

  const log: string[] = [`delay up to ${maxDelayMs} ms:`];
  const added: string[] = [];
  const removed = new Set<string>();
  for (let step = 0; step < 14; step += 1) {
    const side = below(2);
    const connection = connections[side];
    const { device } = connection;
    const { images } = device;
    const at = below(images.length + 1);
    const note = (what: string) => log.push(`${side === 0 ? "mac" : "phone"} ${what}`);
    const show = (ids: string) => device.setLocal(withImages(device.local, ids));
    const action = below(8);
    if (action <= 2) {
      const id = String.fromCharCode(97 + added.length);
      added.push(id);
      note(`+${id}`);
      show(images + id);
    } else if (action === 3 && at < images.length) {
      removed.add(images[at]);
      note(`-${images[at]}`);
      show(images.replace(images[at], ""));
    } else if (action === 4 && at < images.length) {
      const moved = images[at] + images.replace(images[at], "");
      note(`order ${moved}`);
      show(moved);
    } else if (action === 5) {
      note("types");
      device.activity.busy = true;
      device.activity.editIdleInMs = 2000;
      device.type(`${device.local?.text ?? ""}${side}`);
    } else if (action === 6) {
      note("stops typing");
      device.activity.release(KEY);
    } else if (action === 7) {
      note("reconnects");
      connection.link.close();
      device.sync.detach("srv");
      await timers.advance(below(1500));
      connection.link = connection.connect();
    }
    const waitMs = below(1000);
    log.push(`${waitMs}`);
    await timers.advance(waitMs);
  }
  for (const { device } of connections) device.activity.release(KEY);
  await timers.advance(60_000);

  const shown = (text: string | undefined, images: string) => ({ text: text ?? "", images });
  const [mac, phone] = connections.map(({ device }) => device);
  return {
    log: log.join(" "),
    host: shown(daemon.draft?.text, daemon.images),
    mac: shown(mac.local?.text, mac.images),
    phone: shown(phone.local?.text, phone.images),
    neverRemoved: added.filter((id) => !removed.has(id)),
    refedWhileBusy: [...mac.refedWhileBusy, ...phone.refedWhileBusy],
  };
}

describe("ComposerDraftSync", () => {
  it("sends local edits after the debounce and the other device applies them", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    const phone = createDevice({ daemon, clientId: "phone", timers });
    await mac.attach();
    await phone.attach();

    phone.type("안");
    phone.type("안녕");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS - 1);
    expect(daemon.writes).toEqual([]);
    await timers.advance(1);

    expect(daemon.writes).toEqual([{ text: "안녕", clientId: "phone" }]);
    expect(mac.local?.text).toBe("안녕");
    // The writer ignores its own echo.
    expect(phone.applied).toEqual([]);
  });

  it.each([
    ["IME composition", (activity: FakeActivity) => activity.release(null)],
    ["dictation", (activity: FakeActivity) => activity.release(KEY)],
  ])("holds a remote draft during %s and applies it when that ends", async (_label, end) => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await mac.attach();
    mac.activity.busy = true;

    daemon.store({ text: "from phone", attachments: [], clientId: "phone" });
    await flush();
    expect(mac.applied).toEqual([]);

    end(mac.activity);
    await flush();
    expect(mac.local?.text).toBe("from phone");
  });

  it("holds a remote draft for 2 s after local typing, then applies it if still newer", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await mac.attach();
    mac.activity.busy = true;
    mac.activity.editIdleInMs = 2000;

    daemon.store({ text: "from phone", attachments: [], clientId: "phone" });
    await flush();
    await timers.advance(1999);
    expect(mac.applied).toEqual([]);

    mac.activity.busy = false;
    await timers.advance(10);
    expect(mac.local?.text).toBe("from phone");
  });

  it("drops a held remote draft when the local text typed meanwhile was stored after it", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await mac.attach();
    mac.activity.busy = true;

    daemon.store({ text: "from phone", attachments: [], clientId: "phone" });
    mac.type("typed on the mac");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    mac.activity.release(KEY);
    await flush();

    expect(mac.applied).toEqual([]);
    expect(mac.local?.text).toBe("typed on the mac");
    expect(daemon.draft?.text).toBe("typed on the mac");
  });

  it("applies a remote draft at once when the composer is not in use", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await mac.attach();

    daemon.store({ text: "now", attachments: [], clientId: "phone" });
    await flush();

    expect(mac.applied).toEqual([{ text: "now", attachments: [] }]);
  });

  it("an emptied draft clears only what this device saw; text written since comes back", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await mac.attach();
    mac.type("send me");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    expect(daemon.draft).toMatchObject({ text: "send me", revision: 1 });

    // The Mac sends (the composer empties); the phone writes before the clear reaches the host.
    mac.type("");
    daemon.store({ text: "phone, during the send", attachments: [], clientId: "phone" });
    mac.activity.busy = true; // the Mac's echo of the phone write is held, as while typing
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    expect(daemon.draft?.text).toBe("phone, during the send");
    mac.activity.release(KEY);
    await flush();
    expect(mac.local?.text).toBe("phone, during the send");

    // A plain send clears for both.
    mac.type("");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    expect(daemon.draft).toMatchObject({ text: "", clientId: "mac" });
  });

  it("uploads an attached image once, then syncs its reference", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const uploads: string[] = [];
    const phone = createDevice({
      daemon,
      clientId: "phone",
      timers,
      uploadImage: async (attachment) => {
        uploads.push(attachment.id);
        return {
          uploadId: `upload_${attachment.id}`,
          mimeType: "image/jpeg",
          thumbnail: { mimeType: "image/jpeg", width: 4, height: 3 },
        };
      },
    });
    const mac = createDevice({ daemon, clientId: "mac", timers });
    await phone.attach();
    await mac.attach();

    phone.setLocal({ text: "look", attachments: [image("img1")] });
    await flush();
    phone.type("look!");
    // The text goes first; the image uploads once the host has accepted this chat.
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    expect(uploads).toEqual(["img1"]);
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);

    expect(uploads).toEqual(["img1"]);
    expect(daemon.draft?.attachments).toEqual([
      {
        id: "img1",
        kind: "image",
        uploadId: "upload_img1",
        fileName: "img1.png",
        mimeType: "image/jpeg",
        size: 10,
        thumbnail: { mimeType: "image/jpeg", width: 4, height: 3 },
      },
    ]);
    const macImage = mac.local?.attachments[0];
    expect(macImage?.kind === "image" && macImage.metadata).toMatchObject({
      storageType: "host-upload",
      storageKey: "upload_img1",
      hostUpload: { uploadId: "upload_img1", serverId: "srv" },
    });
    // A text-only change afterwards carries the same image reference and no image bytes.
    phone.type("look!!");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    expect(uploads).toEqual(["img1"]);
    expect(JSON.stringify(daemon.draft)).not.toContain("AAAA");
  });

  it("stops syncing a chat the host refused as deleted, and uploads none of its images", async () => {
    const daemon = new FakeDaemon();
    daemon.agentExists = false;
    const timers = new Timers();
    const uploads: string[] = [];
    const phone = createDevice({
      daemon,
      clientId: "phone",
      timers,
      local: { draft: { text: "old draft", attachments: [image("img1")] }, updatedAt: 1 },
      uploadImage: async (attachment) => {
        uploads.push(attachment.id);
        return { uploadId: `upload_${attachment.id}`, mimeType: "image/jpeg", thumbnail: null };
      },
    });
    await phone.attach();
    await timers.advance(0);
    expect(daemon.writes).toEqual([{ text: "old draft", clientId: "phone" }]);

    phone.type("more");
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
    await phone.attach(); // app foreground
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);

    expect(daemon.writes).toHaveLength(1);
    expect(uploads).toEqual([]);
  });

  it("keeps an image whose upload failed on this device when another device's draft arrives", async () => {
    const daemon = new FakeDaemon();
    const timers = new Timers();
    const phone = createDevice({ daemon, clientId: "phone", timers });
    await phone.attach();
    phone.setLocal({ text: "", attachments: [image("local")] });
    await flush();

    daemon.store({ text: "from mac", attachments: [], clientId: "mac" });
    await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);

    expect(phone.local?.text).toBe("from mac");
    expect(phone.local?.attachments.map((a) => a.kind === "image" && a.metadata.id)).toEqual([
      "local",
    ]);
  });

  describe("reconnect", () => {
    it("names the revisions it holds, so a reconnect with nothing changed moves no draft", async () => {
      const daemon = new FakeDaemon();
      const timers = new Timers();
      const mac = createDevice({ daemon, clientId: "mac", timers });
      await mac.attach();
      daemon.store({ text: "from phone", attachments: [], clientId: "phone" });
      await flush();
      expect(mac.local?.text).toBe("from phone");

      await mac.attach();
      await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);

      expect(daemon.lists).toEqual([{}, { a1: 1 }]);
      expect(daemon.writes).toEqual([]);
      expect(mac.applied).toHaveLength(1);
    });

    it("sends a change made while the host still held this device's revision", async () => {
      const daemon = new FakeDaemon();
      const timers = new Timers();
      const mac = createDevice({ daemon, clientId: "mac", timers });
      await mac.attach();
      mac.type("before");
      await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
      mac.sync.detach("srv");
      mac.type("typed offline");
      await mac.attach();
      await timers.advance(0);
      expect(daemon.draft?.text).toBe("typed offline");
    });

    it("uploads a local draft written while offline after the host's", async () => {
      const daemon = new FakeDaemon();
      daemon.store({ text: "old", attachments: [], clientId: "phone" });
      const timers = new Timers();
      const mac = createDevice({
        daemon,
        clientId: "mac",
        timers,
        local: { draft: { text: "written offline", attachments: [] }, updatedAt: daemon.now + 5 },
      });
      await mac.attach();
      await timers.advance(0);
      expect(daemon.draft?.text).toBe("written offline");
      expect(mac.applied).toEqual([]);
    });

    it("applies the host's draft when it is newer than the local one", async () => {
      const daemon = new FakeDaemon();
      daemon.now = 5_000;
      daemon.store({ text: "newer on the host", attachments: [], clientId: "phone" });
      const timers = new Timers();
      const mac = createDevice({
        daemon,
        clientId: "mac",
        timers,
        local: { draft: { text: "stale", attachments: [] }, updatedAt: 4_000 },
      });
      await mac.attach();
      expect(mac.local?.text).toBe("newer on the host");
      expect(daemon.writes).toEqual([]);
    });

    it("adopts the host revision when the content is the same", async () => {
      const daemon = new FakeDaemon();
      daemon.store({ text: "same", attachments: [], clientId: "mac" });
      const timers = new Timers();
      const mac = createDevice({
        daemon,
        clientId: "mac",
        timers,
        local: { draft: { text: "same", attachments: [] }, updatedAt: 1 },
      });
      await mac.attach();
      await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
      expect(daemon.writes).toEqual([]);
      expect(mac.applied).toEqual([]);
    });
  });

  describe("attachments changed on both devices", () => {
    const SETTLE_MS = 5 * DRAFT_PUSH_DEBOUNCE_MS;

    /** Both devices open on the same stored draft; the owner is typing on the Mac. */
    async function openOnBoth(images: string) {
      const daemon = new FakeDaemon();
      const timers = new Timers();
      daemon.timers = timers;
      const mac = createDevice({ daemon, clientId: "mac", timers });
      const phone = createDevice({ daemon, clientId: "phone", timers });
      await mac.attach();
      await phone.attach();
      mac.setLocal({ text: "a", attachments: [...images].map(uploaded) });
      await timers.advance(SETTLE_MS);
      expect([mac.images, phone.images]).toEqual([images, images]);
      const typeOnMac = (text: string) => {
        mac.activity.busy = true;
        mac.activity.editIdleInMs = 2000;
        mac.type(text);
      };
      const setImages = (device: typeof mac, ids: string) =>
        device.setLocal(withImages(device.local, ids));
      /** The owner stops; both devices and the host must agree. */
      const settle = async () => {
        await timers.advance(SETTLE_MS);
        mac.activity.release(KEY);
        await timers.advance(SETTLE_MS);
        expect(mac.refedWhileBusy).toEqual([]);
        const host = daemon.images;
        expect(mac.images).toBe(host);
        expect(phone.images).toBe(host);
        expect(mac.local?.text ?? "").toBe(daemon.draft?.text);
        expect(phone.local?.text ?? "").toBe(daemon.draft?.text);
      };
      return { daemon, timers, mac, phone, typeOnMac, setImages, settle };
    }

    it("keeps a photo added on the phone while the Mac is being typed in", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("1");
      typeOnMac("ab");
      await timers.advance(300);
      setImages(phone, "12");
      await timers.advance(200);
      typeOnMac("abc");
      await timers.advance(300);
      typeOnMac("abcd");
      await settle();
      expect(mac.images).toBe("12");
      expect(mac.local?.text).toBe("abcd");
    });

    it("keeps photos the phone adds one after the other during one spell of typing", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("");
      typeOnMac("ab");
      setImages(phone, "1");
      await timers.advance(450);
      typeOnMac("abc");
      await timers.advance(450);
      setImages(phone, `${phone.images}2`);
      await timers.advance(450);
      typeOnMac("abcd");
      await settle();
      expect(mac.images).toBe("12");
      expect(mac.local?.text).toBe("abcd");
    });

    it.each([
      ["before the answer", false],
      ["only after the answer", true],
    ])(
      "keeps a photo the phone adds while the Mac's write is on its way, heard of %s",
      async (_label, isLate) => {
        const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("1");
        mac.link.holdRequests();
        typeOnMac("ab");
        await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
        const late = new Link();
        if (isLate) {
          // The phone's update is still under way when the Mac's own write is answered.
          late.holdUpdates();
          mac.link.deliver = late.deliver.bind(late);
        }
        setImages(phone, "12");
        await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
        await mac.link.release();
        await late.release();
        await settle();
        expect(mac.images).toBe("12");
        expect(mac.local?.text).toBe("ab");
      },
    );

    it("keeps a photo removed on the phone removed", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("123");
      typeOnMac("ab");
      await timers.advance(1000);
      setImages(phone, "13");
      await timers.advance(450);
      typeOnMac("abc");
      await settle();
      expect(mac.images).toBe("13");
      expect(mac.local?.text).toBe("abc");
    });

    it("keeps the photos both devices add at once, and the Mac's own copy", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("1");
      mac.link.holdUpdates();
      phone.link.holdUpdates();
      setImages(mac, "1m");
      typeOnMac("ab");
      await timers.advance(100);
      setImages(phone, "1p");
      await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
      await mac.link.release();
      expect(mac.local?.attachments).toContainEqual(uploaded("m"));
      await phone.link.release();
      await settle();
      expect(sorted(mac.images)).toBe("1mp");
      expect(mac.images[0]).toBe("1");
      expect(mac.local?.attachments).toContainEqual(uploaded("m"));
      expect(mac.local?.text).toBe("ab");
    });

    it("never drops a photo of an idle device when the other writes over it unaware", async () => {
      const { timers, mac, phone, setImages, settle } = await openOnBoth("1");
      phone.link.holdUpdates();
      setImages(mac, "1m");
      await timers.advance(100);
      setImages(phone, "1p");
      for (let step = 0; step < 10; step += 1) {
        await timers.advance(50);
        expect(mac.images).toContain("m");
      }
      await phone.link.release();
      await settle();
      expect(sorted(mac.images)).toBe("1mp");
    });

    it("keeps the phone's order when the Mac then sends only text", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("123");
      typeOnMac("ab");
      await timers.advance(1000);
      setImages(phone, "312");
      await timers.advance(450);
      typeOnMac("abc");
      await settle();
      expect(mac.images).toBe("312");
      expect(mac.local?.text).toBe("abc");
    });

    it.each([
      ["phone", "231"],
      ["mac", "321"],
    ])("lets the later of two orders made at once win (%s last)", async (last, expected) => {
      const { timers, mac, phone, setImages, settle } = await openOnBoth("123");
      mac.link.holdUpdates();
      phone.link.holdUpdates();
      const orders = [() => setImages(phone, "231"), () => setImages(mac, "321")];
      if (last === "phone") orders.reverse();
      orders[0]();
      await timers.advance(50);
      orders[1]();
      await timers.advance(DRAFT_PUSH_DEBOUNCE_MS);
      await mac.link.release();
      await phone.link.release();
      await settle();
      expect(mac.images).toBe(expected);
    });

    it("keeps a photo added on the phone while the Mac was typed in offline", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("1");
      mac.sync.detach("srv");
      setImages(phone, "12");
      await timers.advance(1000);
      typeOnMac("typed offline");
      await timers.advance(1000);
      await mac.attach();
      await settle();
      expect(mac.images).toBe("12");
      expect(mac.local?.text).toBe("typed offline");
    });

    it("keeps text typed offline when the phone's photo is newer", async () => {
      const { timers, mac, phone, typeOnMac, setImages, settle } = await openOnBoth("1");
      mac.sync.detach("srv");
      typeOnMac("typed offline");
      await timers.advance(3000);
      mac.activity.busy = false;
      setImages(phone, "12");
      await timers.advance(1000);
      await mac.attach();
      await settle();
      expect(mac.images).toBe("12");
      expect(mac.local?.text).toBe("typed offline");
    });

    it("keeps a photo added while reconnecting to a host that had no draft before", async () => {
      const { timers, mac, phone, setImages, settle } = await openOnBoth("");
      phone.sync.detach("srv");
      setImages(phone, "p");
      setImages(mac, "m");
      await timers.advance(1000);
      await phone.attach();
      await settle();
      expect(sorted(mac.images)).toBe("mp");
    });

    it("keeps a photo removed when an older host does not pass the base on", async () => {
      const { daemon, mac, phone, setImages, settle } = await openOnBoth("12");
      daemon.passesBase = false;
      setImages(phone, "1");
      await settle();
      expect(mac.images).toBe("1");
    });

    it("does not bring sent photos back when the phone adds one during the send", async () => {
      const { timers, mac, phone, setImages, settle } = await openOnBoth("12");
      mac.setLocal(undefined);
      setImages(phone, "123");
      await settle();
      expect(mac.images).toBe("3");
      expect(mac.local?.text ?? "").toBe("");
      await timers.advance(SETTLE_MS);
      expect(phone.images).toBe("3");
    });
  });

  it.each(Array.from({ length: 300 }, (_, index) => index + 1))(
    "keeps every photo and ends the same on both devices over slow links (seed %i)",
    async (seed) => {
      const run = await runTwoDevices(seed);
      expect(run.refedWhileBusy, run.log).toEqual([]);
      expect(run.mac, run.log).toEqual(run.host);
      expect(run.phone, run.log).toEqual(run.host);
      expect(new Set(run.host.images).size, run.log).toBe(run.host.images.length);
      expect(
        run.neverRemoved.filter((id) => !run.host.images.includes(id)),
        run.log,
      ).toEqual([]);
    },
  );
});
