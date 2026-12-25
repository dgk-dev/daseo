import {
  ComposerDraftRequestError,
  type DaemonClient,
} from "@getpaseo/client/internal/daemon-client";
import type { ComposerDraft } from "@getpaseo/protocol/messages";
import type { HostThumbnailFetcher } from "@/attachments/host-upload-thumbnails";
import type { AttachmentMetadata, HostUploadReference } from "@/attachments/types";
import type { ComposerActivitySource } from "@/composer/draft-sync/composer-activity";
import { getAttachmentKeys, isSameSequence } from "@/composer/draft-sync/attachment-sequence";
import {
  getBaseRevision,
  includeDraft,
  type IncludedDraft,
} from "@/composer/draft-sync/included-drafts";
import { mergeStoredDrafts, readableDraft, type DraftSide } from "@/composer/draft-sync/merge";
import {
  fromWireDraft,
  isEmptyWireDraft,
  toWireDraft,
  wireDraftKey,
  type WireDraft,
} from "@/composer/draft-sync/wire";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import type { DraftInput } from "@/stores/draft-store/state";

/**
 * Daseo delta 139: keeps the unsent draft of every existing agent chat (`agent:<serverId>:<id>`
 * keys) the same on every device through the daemon of each host that advertises
 * `composerDraftSync`. The local draft store stays what the composer renders and edits; it keeps
 * working offline, and this module moves drafts between it and the daemon.
 *
 * - Local edits go to the daemon 400 ms after the last change (last writer wins). An emptied draft
 *   is a conditional clear of the revision this device last saw, so a send never erases text
 *   written meanwhile on another device; that text comes back here instead.
 * - Images are uploaded once, when attached; the thumbnail is stored once next to the upload and
 *   the draft carries only the upload id and the thumbnail's size, so a text change moves no image
 *   bytes. Other devices fetch a thumbnail by upload id when they show it.
 * - A draft from another device is applied at once unless the owner is writing in that chat's
 *   composer here (`ComposerActivitySource.isBusy`); it then waits until he stops, or until this
 *   device sends its next change. A device ignores its own echo.
 * - Changes made on both devices are combined (`mergeStoredDrafts`): here before this device writes
 *   over a held draft, after it wrote over one it had not seen, and on reconnect. Every write names
 *   the latest revision it includes, and each device keeps the content of the last ones it
 *   included, so what the other device removed is told from what it had not seen. While the owner
 *   is writing here, only the attachments change; his text stays.
 * - On (re)connect the daemon's drafts and the local ones are reconciled: the same content adopts
 *   the daemon revision, and changes on both sides are combined. After an app restart what this
 *   device had included is unknown: the later draft wins, and a local one that wins takes the
 *   other's attachments along. The listing names the revisions this process already holds, so the
 *   daemon sends only drafts that changed.
 * - A chat the host refuses as deleted (`agent_not_found`) is not synced again in this process,
 *   and images are uploaded only for chats the host has accepted.
 */
export type ComposerDraftSyncClient = Pick<
  DaemonClient,
  | "listComposerDrafts"
  | "setComposerDraft"
  | "clearComposerDraft"
  | "setComposerDraftThumbnail"
  | "getComposerDraftThumbnail"
  | "on"
  | "uploadFile"
>;

export interface LocalDraftState {
  /** The active draft, or undefined when there is none (never written, cleared, or sent). */
  draft: DraftInput | undefined;
  /** When the local record last changed (this device's clock); 0 without a record. */
  updatedAt: number;
}

export interface ComposerDraftSyncDeps {
  /** This app instance; the daemon echoes it back on this instance's own writes. */
  clientId: string;
  readLocal: (draftKey: string) => LocalDraftState;
  /** Draft keys that have a local record. */
  listLocalKeys: () => string[];
  /** Replaces the local draft with one from another device and refreshes the editor. */
  applyRemote: (draftKey: string, draft: DraftInput) => void;
  /** Adds the host upload to a local image once its attach-time upload finished. */
  attachHostUpload: (draftKey: string, attachmentId: string, upload: HostUploadReference) => void;
  /** Calls back with the keys whose local record changed. */
  subscribeLocal: (listener: (draftKeys: string[]) => void) => () => void;
  /** Resolves once the persisted local drafts have been read from storage. */
  whenLocalReady: () => Promise<void>;
  activity: ComposerActivitySource;
  /** Makes thumbnails of `serverId`'s uploads fetchable while it is attached. */
  registerThumbnailSource: (serverId: string, fetcher: HostThumbnailFetcher) => () => void;
  /** Encodes and uploads one local image, and stores its thumbnail on the host. */
  uploadImage: (
    client: ComposerDraftSyncClient,
    attachment: AttachmentMetadata,
  ) => Promise<HostUploadReference>;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  warn: (message: string, error: unknown) => void;
}

export const DRAFT_PUSH_DEBOUNCE_MS = 400;

interface Host {
  client: ComposerDraftSyncClient;
  ready: boolean;
  unsubscribe: () => void;
}

const AGENT_NOT_FOUND = "agent_not_found";

function isAgentNotFound(error: unknown): boolean {
  return error instanceof ComposerDraftRequestError && error.code === AGENT_NOT_FOUND;
}

interface KeyState {
  serverId: string;
  agentId: string;
  /** Stored drafts the local one includes, by revision; empty before the first contact. */
  included: IncludedDraft[];
  pushTimer: unknown;
  pushing: boolean;
  pushAgain: boolean;
  /** Other devices' drafts not taken in yet, by revision. */
  pending: ComposerDraft[];
  idleTimer: unknown;
  /** The host accepted this chat (it has the draft, or took a write); images may upload. */
  confirmed: boolean;
  /** The host refused this chat as deleted; nothing is sent for it again in this process. */
  refused: boolean;
}

const EMPTY_DRAFT: DraftInput = { text: "", attachments: [] };
const EMPTY_WIRE_DRAFT: WireDraft = { text: "", attachments: [] };
/** A chat the daemon holds no draft for. */
const NO_DRAFT: IncludedDraft = { revision: 0, draft: EMPTY_WIRE_DRAFT, kind: "whole" };

function wireOf(draft: Pick<ComposerDraft, "text" | "attachments">): WireDraft {
  return { text: draft.text, attachments: draft.attachments };
}

/** The daemon revision this device knows, or null before the first contact. */
function latestRevision(state: KeyState): number | null {
  return state.included.at(-1)?.revision ?? null;
}

function isSynced(state: KeyState, draft: DraftInput): boolean {
  const latest = state.included.at(-1);
  return latest !== undefined && wireDraftKey(toWireDraft(draft)) === wireDraftKey(latest.draft);
}

function isSameDraft(a: DraftInput, b: DraftInput): boolean {
  return (
    wireDraftKey(toWireDraft(a)) === wireDraftKey(toWireDraft(b)) &&
    isSameSequence(getAttachmentKeys(a.attachments), getAttachmentKeys(b.attachments))
  );
}

export class ComposerDraftSync {
  private readonly deps: ComposerDraftSyncDeps;
  private readonly hosts = new Map<string, Host>();
  private readonly keys = new Map<string, KeyState>();
  /** Hosts whose drafts were listed in this process; a chat unknown since had none there then. */
  private readonly listedServers = new Set<string>();
  private readonly uploading = new Set<string>();
  private readonly failedUploads = new Set<string>();
  private unsubscribeLocal: (() => void) | null = null;
  private unsubscribeActivity: (() => void) | null = null;

  constructor(deps: ComposerDraftSyncDeps) {
    this.deps = deps;
  }

  async attach(serverId: string, client: ComposerDraftSyncClient): Promise<void> {
    this.detach(serverId);
    this.listen();
    const unregisterThumbnails = this.deps.registerThumbnailSource(serverId, (uploadId) =>
      client.getComposerDraftThumbnail(uploadId),
    );
    const unsubscribeUpdates = client.on("composer.draft.update", (message) => {
      if (this.hosts.get(serverId) !== host) return;
      this.receiveRemote(serverId, message.payload.draft);
    });
    const host: Host = {
      client,
      ready: false,
      unsubscribe: () => {
        unsubscribeUpdates();
        unregisterThumbnails();
      },
    };
    this.hosts.set(serverId, host);
    this.failedUploads.clear();
    try {
      await this.deps.whenLocalReady();
      const knownRevisions = this.knownRevisions(serverId);
      const drafts = await client.listComposerDrafts({ knownRevisions });
      if (this.hosts.get(serverId) !== host) return;
      host.ready = true;
      const byAgent = new Map(drafts.map((draft) => [draft.agentId, draft] as const));
      const prefix = buildDraftStoreKey({ serverId, agentId: "" });
      const agentIds = new Set(byAgent.keys());
      for (const draftKey of this.deps.listLocalKeys()) {
        if (draftKey.startsWith(prefix) && draftKey.length > prefix.length) {
          agentIds.add(draftKey.slice(prefix.length));
        }
      }
      for (const agentId of agentIds) {
        const remote = byAgent.get(agentId);
        if (remote) this.reconcile(serverId, agentId, remote);
        else if (agentId in knownRevisions) this.reconcileUnchanged(serverId, agentId);
        else this.reconcile(serverId, agentId, null);
      }
      this.listedServers.add(serverId);
    } catch (error) {
      this.deps.warn("[ComposerDraftSync] first contact failed", error);
    }
  }

  detach(serverId: string): void {
    const host = this.hosts.get(serverId);
    if (!host) return;
    host.unsubscribe();
    this.hosts.delete(serverId);
    for (const state of this.keys.values()) {
      if (state.serverId !== serverId) continue;
      this.clearPushTimer(state);
      this.clearIdleTimer(state);
    }
  }

  /** Revisions this process holds for `serverId`'s chats; the daemon leaves those out. */
  private knownRevisions(serverId: string): Record<string, number> {
    const known: Record<string, number> = {};
    for (const state of this.keys.values()) {
      const revision = latestRevision(state);
      if (state.serverId === serverId && revision !== null && !state.refused) {
        known[state.agentId] = revision;
      }
    }
    return known;
  }

  private listen(): void {
    this.unsubscribeLocal ??= this.deps.subscribeLocal((draftKeys) => {
      for (const draftKey of draftKeys) this.localChanged(draftKey);
    });
    this.unsubscribeActivity ??= this.deps.activity.onMaybeIdle((draftKey) => {
      if (draftKey !== null) {
        this.tryApplyPending(draftKey);
        return;
      }
      for (const [key, state] of this.keys) {
        if (state.pending.length > 0) this.tryApplyPending(key);
      }
    });
  }

  /** The ready host and agent of a synced draft key, or null for keys this module leaves alone. */
  private resolve(draftKey: string): { serverId: string; agentId: string; host: Host } | null {
    for (const [serverId, host] of this.hosts) {
      if (!host.ready) continue;
      const prefix = buildDraftStoreKey({ serverId, agentId: "" });
      if (draftKey.startsWith(prefix) && draftKey.length > prefix.length) {
        return { serverId, agentId: draftKey.slice(prefix.length), host };
      }
    }
    return null;
  }

  private state(serverId: string, agentId: string): { draftKey: string; state: KeyState } {
    const draftKey = buildDraftStoreKey({ serverId, agentId });
    let state = this.keys.get(draftKey);
    if (!state) {
      state = {
        serverId,
        agentId,
        included: this.listedServers.has(serverId) ? [NO_DRAFT] : [],
        pushTimer: null,
        pushing: false,
        pushAgain: false,
        pending: [],
        idleTimer: null,
        confirmed: false,
        refused: false,
      };
      this.keys.set(draftKey, state);
    }
    return { draftKey, state };
  }

  private localChanged(draftKey: string): void {
    const target = this.resolve(draftKey);
    if (!target) return;
    const { state } = this.state(target.serverId, target.agentId);
    if (state.refused) return;
    this.uploadPendingImages(draftKey, state, target.host);
    this.schedulePush(draftKey, state, DRAFT_PUSH_DEBOUNCE_MS);
  }

  /** The daemon still holds the revision this process saw; only a local change goes up. */
  private reconcileUnchanged(serverId: string, agentId: string): void {
    const host = this.hosts.get(serverId);
    if (!host) return;
    const { draftKey, state } = this.state(serverId, agentId);
    if (state.refused) return;
    this.uploadPendingImages(draftKey, state, host);
    if (this.needsPush(state, this.deps.readLocal(draftKey).draft)) {
      this.schedulePush(draftKey, state, 0);
    } else {
      this.tryApplyPending(draftKey);
    }
  }

  /**
   * An unconfirmed chat is written to even when only an image still uploading is new: the host
   * must accept the chat before its images upload.
   */
  private needsPush(state: KeyState, draft: DraftInput | undefined): boolean {
    return (!state.confirmed && draft !== undefined) || !isSynced(state, draft ?? EMPTY_DRAFT);
  }

  private reconcile(serverId: string, agentId: string, remote: ComposerDraft | null): void {
    const host = this.hosts.get(serverId);
    if (!host) return;
    const { draftKey, state } = this.state(serverId, agentId);
    if (state.refused) return;
    if (remote) state.confirmed = true;
    this.uploadPendingImages(draftKey, state, host);
    const local = this.deps.readLocal(draftKey);
    const localDraft = local.draft ?? EMPTY_DRAFT;
    if (!remote) {
      if (state.included.length === 0) state.included = [NO_DRAFT];
      if (local.draft && this.needsPush(state, local.draft)) this.schedulePush(draftKey, state, 0);
      return;
    }
    // A live update newer than this listing already arrived.
    if (remote.revision < (latestRevision(state) ?? 0)) return;
    const readable = readableDraft(remote, localDraft, serverId);
    if (wireDraftKey(readable) === wireDraftKey(toWireDraft(localDraft))) {
      this.include(state, { revision: remote.revision, draft: readable, kind: "whole" });
      return;
    }
    if (remote.clientId === this.deps.clientId) {
      // This device's own write whose answer was lost with the connection.
      this.include(state, { revision: remote.revision, draft: readable, kind: "own" });
      this.schedulePush(draftKey, state, 0);
      return;
    }
    this.hold(state, remote);
    const later: DraftSide = remote.updatedAt < local.updatedAt ? "local" : "remote";
    if (state.included.length === 0) {
      this.settleFirstContact(draftKey, state, { local: localDraft, remote, later });
      return;
    }
    const isBusy = state.pushing || this.deps.activity.isBusy(draftKey);
    // A push takes the held draft in first.
    if (isBusy && !isSynced(state, localDraft)) this.schedulePush(draftKey, state, 0);
    else this.tryApplyPending(draftKey, later);
  }

  /** What the local draft had included is unknown, for example after an app restart. */
  private settleFirstContact(
    draftKey: string,
    state: KeyState,
    input: { local: DraftInput; remote: ComposerDraft; later: DraftSide },
  ): void {
    const { local, remote, later } = input;
    if (later === "remote") {
      this.tryApplyPending(draftKey);
      return;
    }
    if (local.text.length === 0 && local.attachments.length === 0) {
      // Emptied here since, for example by a send: the host's is cleared, not taken in.
      state.pending = [];
      const draft = readableDraft(remote, local, state.serverId);
      this.include(state, { revision: remote.revision, draft, kind: "whole" });
    }
    this.schedulePush(draftKey, state, 0);
  }

  private include(state: KeyState, entry: IncludedDraft): void {
    state.included = includeDraft(state.included, entry);
  }

  private hold(state: KeyState, remote: ComposerDraft): void {
    state.pending = [
      ...state.pending.filter(({ revision }) => revision !== remote.revision),
      remote,
    ].sort((a, b) => a.revision - b.revision);
  }

  private receiveRemote(serverId: string, remote: ComposerDraft): void {
    const { draftKey, state } = this.state(serverId, remote.agentId);
    state.confirmed = true;
    state.refused = false;
    if (remote.clientId === this.deps.clientId) {
      // Our own write coming back: it is what the daemon holds, nothing to apply.
      if (!state.pushing && remote.revision > (latestRevision(state) ?? -1)) {
        this.include(state, { revision: remote.revision, draft: wireOf(remote), kind: "own" });
      }
      return;
    }
    if (state.included.some(({ revision }) => revision === remote.revision)) return;
    this.hold(state, remote);
    this.tryApplyPending(draftKey);
  }

  /** `laterText`: whose text is the later one when both changed it. */
  private tryApplyPending(draftKey: string, laterText: DraftSide = "remote"): void {
    const state = this.keys.get(draftKey);
    if (!state || state.pending.length === 0) return;
    // This device's own write goes first; it takes the held drafts along.
    if (state.pushing || state.pushTimer !== null) return;
    this.mergeOverwritten(draftKey, state);
    if (state.pending.length === 0 || state.pushTimer !== null) return;
    if (this.deps.activity.isBusy(draftKey)) {
      this.clearIdleTimer(state);
      const waitMs = this.deps.activity.msUntilEditIdle(draftKey);
      if (waitMs !== null) {
        state.idleTimer = this.deps.setTimer(() => {
          state.idleTimer = null;
          this.tryApplyPending(draftKey);
        }, waitMs + 1);
      }
      return;
    }
    const local = this.deps.readLocal(draftKey).draft ?? EMPTY_DRAFT;
    if (state.included.length === 0) {
      // First contact: what the local draft included is unknown and the host's is the later one.
      const latest = state.pending[state.pending.length - 1];
      this.showMerged(draftKey, state, local, {
        draft: fromWireDraft(wireOf(latest), local, state.serverId),
        included: [
          {
            revision: latest.revision,
            draft: readableDraft(latest, local, state.serverId),
            kind: "whole",
          },
        ],
      });
      return;
    }
    const merged = mergeStoredDrafts({
      included: state.included,
      local,
      stored: state.pending,
      serverId: state.serverId,
      keepText: false,
      laterText,
    });
    this.showMerged(draftKey, state, local, merged);
  }

  /** Takes in drafts this device wrote over before it heard of them, and stores the result. */
  private mergeOverwritten(draftKey: string, state: KeyState): void {
    const latest = latestRevision(state);
    const overwritten = state.pending.filter(
      ({ revision }) => latest !== null && revision < latest,
    );
    if (overwritten.length === 0) return;
    const later = state.pending.filter((draft) => !overwritten.includes(draft));
    const local = this.deps.readLocal(draftKey).draft ?? EMPTY_DRAFT;
    const merged = mergeStoredDrafts({
      included: state.included,
      local,
      stored: overwritten,
      serverId: state.serverId,
      keepText: this.deps.activity.isBusy(draftKey),
    });
    this.showMerged(draftKey, state, local, merged);
    state.pending = later;
  }

  /** Shows a merged draft here, and stores it when it is not what the daemon holds. */
  private showMerged(
    draftKey: string,
    state: KeyState,
    local: DraftInput,
    merged: { draft: DraftInput; included: IncludedDraft[] },
  ): void {
    this.clearIdleTimer(state);
    state.included = merged.included;
    state.pending = [];
    if (!isSameDraft(local, merged.draft)) this.deps.applyRemote(draftKey, merged.draft);
    if (!isSynced(state, merged.draft)) this.schedulePush(draftKey, state, 0);
  }

  /**
   * This device is about to write over held drafts of another device: their changes are taken into
   * the local draft first. Returns the draft to store, or null when only a text is held that has
   * to wait until the owner stops writing here.
   */
  private takePending(draftKey: string, state: KeyState, local: DraftInput): DraftInput | null {
    if (state.pending.length === 0) return local;
    const merged = mergeStoredDrafts({
      included: state.included,
      local,
      stored: state.pending,
      serverId: state.serverId,
      keepText: this.deps.activity.isBusy(draftKey),
    });
    if (merged.isTextHeld) {
      // Text written elsewhere during a send: the conditional clear is refused, and it is shown
      // once the owner stops writing here.
      if (isEmptyWireDraft(toWireDraft(local))) return local;
      const held = merged.included.at(-1)?.draft;
      if (
        held &&
        wireDraftKey(toWireDraft({ ...merged.draft, text: held.text })) === wireDraftKey(held)
      ) {
        return null;
      }
    }
    this.clearIdleTimer(state);
    state.included = merged.included;
    state.pending = [];
    if (!isSameDraft(local, merged.draft)) this.deps.applyRemote(draftKey, merged.draft);
    return merged.draft;
  }

  private schedulePush(draftKey: string, state: KeyState, delayMs: number): void {
    this.clearPushTimer(state);
    state.pushTimer = this.deps.setTimer(() => {
      state.pushTimer = null;
      void this.push(draftKey, state);
    }, delayMs);
  }

  private async push(draftKey: string, state: KeyState): Promise<void> {
    const host = this.hosts.get(state.serverId);
    if (!host?.ready || state.refused) return;
    if (state.pushing) {
      state.pushAgain = true;
      return;
    }
    const local = this.deps.readLocal(draftKey).draft;
    if (!this.needsPush(state, local)) {
      this.tryApplyPending(draftKey);
      return;
    }
    const draft = this.takePending(draftKey, state, local ?? EMPTY_DRAFT);
    if (draft === null) {
      this.tryApplyPending(draftKey);
      return;
    }
    if (!this.needsPush(state, draft)) return;
    state.pushing = true;
    try {
      await this.store(host, state, toWireDraft(draft));
      state.confirmed = true;
    } catch (error) {
      if (isAgentNotFound(error)) this.refuse(state);
      else this.deps.warn("[ComposerDraftSync] storing the draft failed", error);
    } finally {
      state.pushing = false;
    }
    if (state.refused) return;
    this.uploadPendingImages(draftKey, state, host);
    this.mergeOverwritten(draftKey, state);
    if (state.pushAgain) {
      state.pushAgain = false;
      await this.push(draftKey, state);
      return;
    }
    this.tryApplyPending(draftKey);
  }

  /** Stores the local draft on the host, or conditionally clears it there when it is empty. */
  private async store(host: Host, state: KeyState, wire: WireDraft): Promise<void> {
    if (!isEmptyWireDraft(wire)) {
      const baseRevision = getBaseRevision(state.included);
      const stored = await host.client.setComposerDraft({
        agentId: state.agentId,
        text: wire.text,
        attachments: wire.attachments,
        clientId: this.deps.clientId,
        ...(baseRevision !== undefined ? { baseRevision } : {}),
      });
      this.include(state, { revision: stored.revision, draft: wire, kind: "own" });
      return;
    }
    const result = await host.client.clearComposerDraft({
      agentId: state.agentId,
      clientId: this.deps.clientId,
      revision: latestRevision(state) ?? 0,
    });
    if (result.cleared) {
      if (!result.draft) state.included = [NO_DRAFT];
      // Accepted only when nothing was stored since what this device had included.
      else this.include(state, { revision: result.draft.revision, draft: wire, kind: "whole" });
      return;
    }
    // Text written on another device since the revision this device emptied survives.
    if (result.draft) this.hold(state, result.draft);
  }

  /** The chat was deleted on the host: stop syncing it for the rest of this process. */
  private refuse(state: KeyState): void {
    state.refused = true;
    state.pushAgain = false;
    state.pending = [];
    this.clearPushTimer(state);
    this.clearIdleTimer(state);
  }

  private uploadPendingImages(draftKey: string, state: KeyState, host: Host): void {
    if (!state.confirmed || state.refused) return;
    const draft = this.deps.readLocal(draftKey).draft;
    for (const attachment of draft?.attachments ?? []) {
      if (attachment.kind !== "image") continue;
      const { metadata } = attachment;
      if (metadata.hostUpload || metadata.storageType === "host-upload") continue;
      if (this.uploading.has(metadata.id) || this.failedUploads.has(metadata.id)) continue;
      this.uploading.add(metadata.id);
      void this.deps
        .uploadImage(host.client, metadata)
        .then((upload) => {
          this.deps.attachHostUpload(draftKey, metadata.id, upload);
          return undefined;
        })
        .catch((error: unknown) => {
          // Kept on this device only; sending uploads it then, as without sync.
          this.failedUploads.add(metadata.id);
          this.deps.warn("[ComposerDraftSync] attach-time image upload failed", error);
        })
        .finally(() => {
          this.uploading.delete(metadata.id);
        });
    }
  }

  private clearPushTimer(state: KeyState): void {
    if (state.pushTimer === null) return;
    this.deps.clearTimer(state.pushTimer);
    state.pushTimer = null;
  }

  private clearIdleTimer(state: KeyState): void {
    if (state.idleTimer === null) return;
    this.deps.clearTimer(state.idleTimer);
    state.idleTimer = null;
  }
}
