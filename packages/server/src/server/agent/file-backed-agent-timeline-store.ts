import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { promises as fs } from "node:fs";
import path from "node:path";
import { AgentTimelineItemPayloadSchema } from "@getpaseo/protocol/messages";
import { lastAssistantRun } from "@getpaseo/protocol/wait-noted";
import { z } from "zod";
import { writeJsonFileAtomic } from "../atomic-file.js";
import { ensurePrivateDirectory, ensurePrivateFile } from "../private-files.js";
import { InMemoryAgentTimelineStore } from "./agent-timeline-store.js";
import {
  allocatedBytes,
  looseRowFileName,
  readBundleLines,
  listTimelineDirectory,
  readLooseRowText,
  readTimelineRows,
  type RawTimelineRow,
  streamTimelineRows,
  sumAllocatedBytes,
  type TimelineDirectoryListing,
  type TimelineRead,
  TIMELINE_BUNDLE_FILE,
  TIMELINE_BUNDLE_TEMP_FILE,
  TIMELINE_STATE_FILE,
} from "./timeline-row-files.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
  TimelineCacheStats,
} from "./agent-timeline-store-types.js";
import type { AgentTimelineItem } from "./agent-sdk-types.js";

const STORE_VERSION = 1;
const SAFE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** Bundle bytes buffered before each write while compacting. */
const COMPACTION_WRITE_CHUNK_CHARS = 1 << 20;
/** Loose files unlinked concurrently per batch; the event loop gets a turn between batches. */
const COMPACTION_UNLINK_BATCH = 32;
/** Rows read back between two event-loop turns while compacting. */
const COMPACTION_VERIFY_BATCH = 256;

const PersistedTimelineStateSchema = z.object({
  version: z.literal(STORE_VERSION),
  epoch: z.string().min(1),
  nextSeq: z.number().int().positive(),
});

const PersistedTimelineRowSchema: z.ZodType<AgentTimelineRow, unknown> = z.object({
  seq: z.number().int().positive(),
  timestamp: z.string(),
  item: AgentTimelineItemPayloadSchema,
  turnId: z.string().optional(),
  providerMessageId: z.string().optional(),
});

interface CachedTimelineState {
  epoch: string;
  nextSeq: number;
  rows: AgentTimelineRow[];
  /** Daseo delta 161: characters of the rows' JSON, the cache's size estimate. */
  textLength: number;
}

interface PendingTimelineRead {
  promise: Promise<CachedTimelineState>;
  /** False while every reader that joined is transient. */
  keep: boolean;
}

interface CachedTimelineEntry {
  state: CachedTimelineState;
  lastUsedAt: number;
}

export interface FileBackedAgentTimelineStoreOptions {
  /** Daseo delta 161: estimated size of cached rows kept for agents that are not loaded. */
  maxCachedChars?: number;
  /** How long a timeline larger than the whole budget stays cached after its last use. */
  oversizedIdleMs?: number;
  now?: () => number;
}

/** About 256 MB of mostly ASCII JSON. */
const DEFAULT_MAX_CACHED_CHARS = 256 * 1024 * 1024;
const DEFAULT_OVERSIZED_IDLE_MS = 60_000;

function rowTextLength(row: AgentTimelineRow): number {
  return JSON.stringify(row).length;
}

function cloneRow(row: AgentTimelineRow): AgentTimelineRow {
  return { ...row, item: { ...row.item } } as AgentTimelineRow;
}

function assertSafeAgentId(agentId: string): void {
  if (!SAFE_AGENT_ID.test(agentId)) {
    throw new Error(`Unsafe agent timeline id '${agentId}'`);
  }
}

export type TimelineCompactionResult =
  | {
      status: "compacted";
      rows: number;
      looseFilesRemoved: number;
      /** Disk blocks held by the loose files and old bundle before, and by the new bundle after. */
      allocatedBytesBefore: number;
      allocatedBytesAfter: number;
    }
  | { status: "skipped"; reason: "no-timeline" | "no-loose-rows" | "in-use" };

export type TimelineExpansionResult =
  | { status: "expanded"; rows: number; looseFilesWritten: number }
  | { status: "skipped"; reason: "no-timeline" | "no-bundle" };

export class TimelineExpansionVerifyError extends Error {
  constructor(agentId: string, detail: string) {
    super(`Loose rows for '${agentId}' did not read back as the bundle held them: ${detail}`);
    this.name = "TimelineExpansionVerifyError";
  }
}

export class TimelineCompactionVerifyError extends Error {
  constructor(agentId: string, detail: string) {
    super(`Timeline bundle for '${agentId}' did not read back as written: ${detail}`);
    this.name = "TimelineCompactionVerifyError";
  }
}

interface WrittenBundle {
  seqs: number[];
  /** SHA-256 of the file's bytes as they were handed to the disk. */
  digest: string;
}

/** The agent was loaded while its bundle was being written; nothing was moved yet. */
class TimelineInUseError extends Error {
  constructor(agentId: string) {
    super(`Timeline of '${agentId}' came into use during compaction`);
    this.name = "TimelineInUseError";
  }
}

async function syncDirectory(directory: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(directory, "r");
    await handle.sync();
  } catch (error) {
    // Windows cannot open or fsync a directory; the rename is still atomic there.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EISDIR" && code !== "EPERM" && code !== "EINVAL" && code !== "EBADF") {
      throw error;
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** `writeFileAtomic` plus an fsync before the rename: the bundle is removed after these land. */
async function writeDurableFile(filePath: string, text: string): Promise<void> {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`,
  );
  try {
    const handle = await fs.open(tempPath, "w", 0o600);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
  ensurePrivateFile(filePath);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class FileBackedAgentTimelineStore implements AgentTimelineStore {
  /**
   * Daseo delta 161: least recently used first. Agents the manager has loaded are retained and
   * never evicted; the rest share `maxCachedChars`. A single timeline larger than the whole
   * budget (a long browser-automation agent reached 884 MB) stays while it is being paged and
   * goes `oversizedIdleMs` after its last use.
   */
  private readonly cache = new Map<string, CachedTimelineEntry>();
  private readonly retained = new Set<string>();
  private readonly mutationTails = new Map<string, Promise<void>>();
  /** One disk read per agent: a page, the prompt outline, and a resume ask at the same moment. */
  private readonly reads = new Map<string, PendingTimelineRead>();
  /** Timelines being removed; a read that starts meanwhile waits instead of seeing half of one. */
  private readonly removals = new Map<string, Promise<void>>();
  private readonly committedChangeListeners = new Set<(agentId: string) => void>();
  private readonly maxCachedChars: number;
  private readonly oversizedIdleMs: number;
  private readonly now: () => number;
  private idleSweep: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly baseDir: string,
    options: FileBackedAgentTimelineStoreOptions = {},
  ) {
    ensurePrivateDirectory(baseDir);
    this.maxCachedChars = options.maxCachedChars ?? DEFAULT_MAX_CACHED_CHARS;
    this.oversizedIdleMs = options.oversizedIdleMs ?? DEFAULT_OVERSIZED_IDLE_MS;
    this.now = options.now ?? Date.now;
  }

  async appendCommitted(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string },
  ): Promise<AgentTimelineRow> {
    let result: AgentTimelineRow | null = null;
    await this.queueMutation(agentId, async (state) => {
      const row: AgentTimelineRow = {
        seq: state.nextSeq,
        timestamp: options?.timestamp ?? new Date().toISOString(),
        item,
      };
      state.nextSeq += 1;
      state.rows.push(row);
      state.textLength += rowTextLength(row);
      await this.writeRow(agentId, row);
      await this.writeState(agentId, state);
      result = cloneRow(row);
    });
    if (!result) throw new Error(`Failed to append timeline row for '${agentId}'`);
    this.notifyCommittedChange(agentId);
    return result;
  }

  async fetchCommitted(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineFetchResult> {
    const state = await this.load(agentId, { transient: options?.transient === true });
    const memory = new InMemoryAgentTimelineStore();
    memory.initialize(agentId, {
      rows: state.rows,
      epoch: state.epoch,
      nextSeq: state.nextSeq,
    });
    return memory.fetch(agentId, options);
  }

  async getLatestCommittedSeq(agentId: string): Promise<number> {
    const state = await this.load(agentId);
    return state.rows.at(-1)?.seq ?? 0;
  }

  async getCommittedRows(agentId: string): Promise<AgentTimelineRow[]> {
    const state = await this.load(agentId);
    return state.rows.map(cloneRow);
  }

  async getLastItem(agentId: string): Promise<AgentTimelineItem | null> {
    const state = await this.load(agentId);
    return state.rows.at(-1)?.item ?? null;
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const state = await this.load(agentId);
    return (
      lastAssistantRun(
        state.rows.length,
        (index) => state.rows[index]?.item,
        (item) => (item.type === "assistant_message" ? item.text : null),
      )?.text ?? null
    );
  }

  async deleteAgent(agentId: string): Promise<void> {
    // On the agent's queue, so a compaction never reads a half-removed directory
    // and writes a bundle back into it. Removes rows.jsonl and any leftover temp.
    await this.runExclusive(agentId, async () => {
      const removal = this.removeTimeline(agentId).finally(() => this.removals.delete(agentId));
      this.removals.set(agentId, removal);
      await removal;
    });
    this.notifyCommittedChange(agentId);
  }

  private async removeTimeline(agentId: string): Promise<void> {
    // A read already in flight would cache the rows, and could write state.json back, afterwards.
    await this.reads.get(agentId)?.promise.catch(() => undefined);
    this.retained.delete(agentId);
    this.cache.delete(agentId);
    await fs.rm(this.agentDirectory(agentId), { recursive: true, force: true });
  }

  /**
   * Daseo delta 161: the cache holds every committed row of an agent, tool outputs included
   * (one browser-automation agent reached 884 MB on disk), so it must not outlive the agent's
   * time in memory. Runs on the agent's queue, after its pending writes, which are already on
   * disk when they settle; a read that races the release just loads from disk again.
   */
  async releaseAgent(agentId: string): Promise<void> {
    this.retained.delete(agentId);
    await this.runExclusive(agentId, async () => {
      if (this.retained.has(agentId)) return;
      this.cache.delete(agentId);
    });
  }

  /**
   * Daseo delta 161: the agent is loaded and appends to its timeline, so its cached rows are
   * kept whatever their size until `releaseAgent`.
   */
  retainAgent(agentId: string): void {
    assertSafeAgentId(agentId);
    this.retained.add(agentId);
  }

  /** Number of agents whose committed rows are held in memory. */
  getCachedAgentCount(): number {
    return this.cache.size;
  }

  getCacheStats(): TimelineCacheStats {
    let cachedChars = 0;
    for (const entry of this.cache.values()) cachedChars += entry.state.textLength;
    return { cachedAgents: this.cache.size, retainedAgents: this.retained.size, cachedChars };
  }

  /**
   * Daseo delta 146: moves every committed row of one agent into `rows.jsonl`
   * and removes the loose files it read. Rows, epoch, and nextSeq do not change,
   * so the cache stays valid and no committed-change listener fires. The bundle
   * is written to a temp file, fsynced, read back and compared line by line, and
   * only then renamed over the old bundle; loose files are unlinked last. A crash
   * at any point leaves a directory every loader reads the same rows from.
   * Throws when the timeline does not load cleanly; nothing is deleted then.
   * An agent that is loaded meanwhile (`retainAgent`) has writes waiting on this queue, so the
   * compaction gives way: before the rename it leaves everything as it was, after it the
   * remaining loose files stay as identical overlays for the next compaction.
   * It also pauses while any timeline is being read from disk: somebody is opening a chat.
   */
  async compactTimeline(agentId: string): Promise<TimelineCompactionResult> {
    return this.runExclusive(agentId, () => this.compactTimelineNow(agentId));
  }

  /**
   * Daseo delta 146 rollback: the inverse of `compactTimeline`, for going back to
   * a daemon that reads loose row files only. Writes a loose file for every
   * bundled row that has none, byte for byte the format `writeRow` uses, each
   * one fsynced; re-reads the loose files alone and compares them with what was
   * loaded; removes `rows.jsonl` last. Loose overlays are kept as they are. A
   * crash leaves the bundle plus identical loose files, which load the same rows,
   * and running it again finishes. Throws when the timeline does not load
   * cleanly; nothing is removed then.
   */
  async expandTimeline(agentId: string): Promise<TimelineExpansionResult> {
    return this.runExclusive(agentId, () => this.expandTimelineNow(agentId));
  }

  async bulkInsert(agentId: string, rows: readonly AgentTimelineRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.queueMutation(agentId, async (state) => {
      const bySeq = new Map(state.rows.map((row) => [row.seq, row]));
      for (const candidate of [...rows].sort((left, right) => left.seq - right.seq)) {
        const row = PersistedTimelineRowSchema.parse(candidate);
        const replaced = bySeq.get(row.seq);
        if (replaced) state.textLength -= rowTextLength(replaced);
        state.textLength += rowTextLength(row);
        bySeq.set(row.seq, cloneRow(row));
        await this.writeRow(agentId, row);
      }
      state.rows = [...bySeq.values()].sort((left, right) => left.seq - right.seq);
      state.nextSeq = Math.max(state.nextSeq, (state.rows.at(-1)?.seq ?? 0) + 1);
      await this.writeState(agentId, state);
    });
    this.notifyCommittedChange(agentId);
  }

  async updateCommittedRow(agentId: string, row: AgentTimelineRow): Promise<void> {
    await this.queueMutation(agentId, async (state) => {
      const parsed = PersistedTimelineRowSchema.parse(row);
      const index = state.rows.findIndex((candidate) => candidate.seq === parsed.seq);
      if (index < 0) {
        throw new Error(`Cannot update missing timeline row ${parsed.seq} for '${agentId}'`);
      }
      state.textLength += rowTextLength(parsed) - rowTextLength(state.rows[index]!);
      state.rows[index] = cloneRow(parsed);
      await this.writeRow(agentId, parsed);
    });
  }

  /**
   * Daseo delta 79: called after committed rows reach disk or the timeline is
   * deleted, so derived indexes (History search) can catch up on that agent
   * alone. Row enrichment (`updateCommittedRow`) does not notify; it never
   * changes message text.
   */
  onCommittedChange(listener: (agentId: string) => void): () => void {
    this.committedChangeListeners.add(listener);
    return () => {
      this.committedChangeListeners.delete(listener);
    };
  }

  private notifyCommittedChange(agentId: string): void {
    for (const listener of this.committedChangeListeners) {
      try {
        listener(agentId);
      } catch {
        // A derived index must never fail a timeline write.
      }
    }
  }

  private async queueMutation(
    agentId: string,
    mutation: (state: CachedTimelineState) => Promise<void>,
  ): Promise<void> {
    await this.runExclusive(agentId, async () => {
      const state = await this.load(agentId);
      await mutation(state);
      this.evictOverBudget();
    });
  }

  /** Runs `task` after every earlier task of this agent settles. Enqueues synchronously. */
  private runExclusive<T>(agentId: string, task: () => Promise<T>): Promise<T> {
    assertSafeAgentId(agentId);
    const previous = this.mutationTails.get(agentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const tracked: Promise<void> = next.then(
      () => undefined,
      () => undefined,
    );
    const cleanup = tracked.finally(() => {
      if (this.mutationTails.get(agentId) === cleanup) {
        this.mutationTails.delete(agentId);
      }
    });
    this.mutationTails.set(agentId, cleanup);
    return next;
  }

  private async compactTimelineNow(agentId: string): Promise<TimelineCompactionResult> {
    const directory = this.agentDirectory(agentId);
    const bundlePath = path.join(directory, TIMELINE_BUNDLE_FILE);
    const tempPath = path.join(directory, TIMELINE_BUNDLE_TEMP_FILE);
    if (this.retained.has(agentId)) return { status: "skipped", reason: "in-use" };
    let listing: TimelineDirectoryListing;
    try {
      listing = await listTimelineDirectory(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { status: "skipped", reason: "no-timeline" };
      }
      throw error;
    }
    await fs.rm(tempPath, { force: true });
    if (listing.looseSeqs.length === 0) return { status: "skipped", reason: "no-loose-rows" };

    const loosePaths = listing.looseSeqs.map((seq) => path.join(directory, looseRowFileName(seq)));
    const allocatedBytesBefore = await sumAllocatedBytes(
      listing.hasBundle ? [...loosePaths, bundlePath] : loosePaths,
    );
    let written: WrittenBundle;
    try {
      written = await this.writeBundleTemp(agentId, directory, listing);
      await this.verifyBundleTemp(agentId, directory, written);
      this.assertNotInUse(agentId);
      await fs.rename(tempPath, bundlePath);
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      if (error instanceof TimelineInUseError) return { status: "skipped", reason: "in-use" };
      throw error;
    }
    await syncDirectory(directory);
    ensurePrivateFile(bundlePath);

    let looseFilesRemoved = 0;
    while (looseFilesRemoved < loosePaths.length && !this.retained.has(agentId)) {
      const batch = loosePaths.slice(
        looseFilesRemoved,
        looseFilesRemoved + COMPACTION_UNLINK_BATCH,
      );
      await Promise.all(
        batch.map(async (filePath) => {
          try {
            await fs.unlink(filePath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }),
      );
      looseFilesRemoved += batch.length;
      await this.giveWay();
    }
    return {
      status: "compacted",
      rows: written.seqs.length,
      looseFilesRemoved,
      allocatedBytesBefore,
      allocatedBytesAfter: allocatedBytes(await fs.stat(bundlePath)),
    };
  }

  private async expandTimelineNow(agentId: string): Promise<TimelineExpansionResult> {
    const directory = this.agentDirectory(agentId);
    const bundlePath = path.join(directory, TIMELINE_BUNDLE_FILE);
    let read: TimelineRead<RawTimelineRow>;
    try {
      read = await readTimelineRows(directory, (row) => row);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { status: "skipped", reason: "no-timeline" };
      }
      throw error;
    }
    await fs.rm(path.join(directory, TIMELINE_BUNDLE_TEMP_FILE), { force: true });
    if (!read.hadBundle) return { status: "skipped", reason: "no-bundle" };
    for (const entry of read.rows) this.parseStoredRow(agentId, entry);

    const missing = read.rows.filter((entry) => entry.source === "bundle");
    for (let start = 0; start < missing.length; start += COMPACTION_UNLINK_BATCH) {
      await Promise.all(
        missing
          .slice(start, start + COMPACTION_UNLINK_BATCH)
          .map((entry) =>
            writeDurableFile(
              path.join(directory, looseRowFileName(entry.seq)),
              JSON.stringify(entry.raw, null, 2),
            ),
          ),
      );
      await yieldToEventLoop();
    }
    await syncDirectory(directory);
    await this.verifyLooseRows(agentId, directory, read.rows);

    await fs.unlink(bundlePath);
    await syncDirectory(directory);
    return { status: "expanded", rows: read.rows.length, looseFilesWritten: missing.length };
  }

  /** Reads the loose files alone, as a loader without bundle support would. */
  private async verifyLooseRows(
    agentId: string,
    directory: string,
    rows: readonly RawTimelineRow[],
  ): Promise<void> {
    const { looseSeqs } = await listTimelineDirectory(directory);
    const expected = rows.map((entry) => entry.seq);
    if (!isDeepStrictEqual(looseSeqs, expected)) {
      throw new TimelineExpansionVerifyError(
        agentId,
        `${looseSeqs.length} loose files for ${expected.length} rows`,
      );
    }
    for (const entry of rows) {
      const raw: unknown = JSON.parse(await readLooseRowText(directory, entry.seq));
      if (!isDeepStrictEqual(raw, entry.raw)) {
        throw new TimelineExpansionVerifyError(agentId, `row ${entry.seq} differs`);
      }
    }
  }

  /** An event-loop turn, and as long as some timeline is being read from disk, that read's time. */
  private async giveWay(): Promise<void> {
    await yieldToEventLoop();
    await this.waitForReads();
  }

  /** Reads never wait for a compaction, so this cannot deadlock. */
  private async waitForReads(): Promise<void> {
    while (this.reads.size > 0) {
      await Promise.allSettled([...this.reads.values()].map((read) => read.promise));
    }
  }

  private assertNotInUse(agentId: string): void {
    if (this.retained.has(agentId)) throw new TimelineInUseError(agentId);
  }

  /**
   * Streams bundle and loose rows into the temp bundle. Every row must load exactly as the store
   * would load it before anything moves; one that does not fails the whole compaction.
   */
  private async writeBundleTemp(
    agentId: string,
    directory: string,
    listing: TimelineDirectoryListing,
  ): Promise<WrittenBundle> {
    const digest = createHash("sha256");
    const seqs: number[] = [];
    const handle = await fs.open(path.join(directory, TIMELINE_BUNDLE_TEMP_FILE), "w", 0o600);
    try {
      let chunk: string[] = [];
      let chunkChars = 0;
      const flush = async () => {
        const text = chunk.join("");
        chunk = [];
        chunkChars = 0;
        digest.update(text, "utf8");
        await handle.appendFile(text, "utf8");
      };
      for await (const row of streamTimelineRows(directory, listing, () => this.giveWay())) {
        this.assertNotInUse(agentId);
        this.parseStoredRow(agentId, row);
        const line = `${JSON.stringify(row.raw)}\n`;
        chunk.push(line);
        chunkChars += line.length;
        seqs.push(row.seq);
        if (chunkChars >= COMPACTION_WRITE_CHUNK_CHARS) await flush();
      }
      await flush();
      await handle.sync();
    } finally {
      await handle.close();
    }
    return { seqs, digest: digest.digest("hex") };
  }

  /** Reads the temp bundle back from disk: same seqs, same order, byte-identical rows. */
  private async verifyBundleTemp(
    agentId: string,
    directory: string,
    written: WrittenBundle,
  ): Promise<void> {
    const digest = createHash("sha256");
    let index = 0;
    for await (const line of readBundleLines(directory, TIMELINE_BUNDLE_TEMP_FILE)) {
      if (index % COMPACTION_VERIFY_BATCH === 0) await this.giveWay();
      this.assertNotInUse(agentId);
      if (written.seqs[index] !== line.seq) {
        throw new TimelineCompactionVerifyError(agentId, `unexpected seq ${line.seq}`);
      }
      JSON.parse(line.text);
      digest.update(line.text, "utf8").update("\n");
      index += 1;
    }
    if (index !== written.seqs.length) {
      throw new TimelineCompactionVerifyError(
        agentId,
        `${index} of ${written.seqs.length} rows read back`,
      );
    }
    if (digest.digest("hex") !== written.digest) {
      throw new TimelineCompactionVerifyError(agentId, "its bytes differ from what was written");
    }
  }

  private parseStoredRow(agentId: string, entry: RawTimelineRow): AgentTimelineRow {
    const row = PersistedTimelineRowSchema.parse(entry.raw);
    if (row.seq !== entry.seq) {
      throw new Error(
        entry.source === "loose"
          ? `Timeline row filename does not match seq for '${agentId}'`
          : `Timeline bundle line seq does not match row seq for '${agentId}'`,
      );
    }
    return row;
  }

  private async load(
    agentId: string,
    options: { transient: boolean } = { transient: false },
  ): Promise<CachedTimelineState> {
    assertSafeAgentId(agentId);
    const cached = this.cache.get(agentId);
    if (cached) {
      this.touch(agentId, cached);
      return cached.state;
    }

    const pending = this.reads.get(agentId);
    if (pending) {
      pending.keep ||= !options.transient;
      return pending.promise;
    }
    const promise = this.readFromDisk(agentId).then(
      (state) => {
        // In one step with the end of the read: a write that joined it asked to keep the state and
        // finds it cached; one that comes later must not get a state nobody else can see.
        const keep = this.reads.get(agentId)?.keep === true || this.retained.has(agentId);
        this.reads.delete(agentId);
        if (keep) {
          this.cache.set(agentId, { state, lastUsedAt: this.now() });
          this.evictOverBudget();
        }
        return state;
      },
      (error: unknown) => {
        this.reads.delete(agentId);
        throw error;
      },
    );
    this.reads.set(agentId, { promise, keep: !options.transient });
    return promise;
  }

  /**
   * Every write of this agent loads first, so it joins this read and starts after it: the rows
   * cannot change underneath, except by a compaction, which `readTimelineRows` allows for.
   */
  private async readFromDisk(agentId: string): Promise<CachedTimelineState> {
    await this.removals.get(agentId);
    const directory = this.agentDirectory(agentId);
    ensurePrivateDirectory(directory);
    // Bundle plus loose overlay, one row per seq by construction.
    const { rows, textLength } = await readTimelineRows(directory, (row) =>
      this.parseStoredRow(agentId, row),
    );

    const persisted = await this.readState(agentId);
    const minimumNextSeq = (rows.at(-1)?.seq ?? 0) + 1;
    const state: CachedTimelineState = {
      epoch: persisted?.epoch ?? randomUUID(),
      nextSeq: Math.max(persisted?.nextSeq ?? 1, minimumNextSeq),
      rows,
      textLength,
    };
    // Before the read ends: a mutation that found the state cached could write state.json first.
    if (!persisted || persisted.nextSeq !== state.nextSeq) {
      await this.writeState(agentId, state);
    }
    return state;
  }

  private touch(agentId: string, entry: CachedTimelineEntry): void {
    entry.lastUsedAt = this.now();
    // Map order is the recency order: least recently used first.
    this.cache.delete(agentId);
    this.cache.set(agentId, entry);
  }

  /**
   * Evicts the least recently used timelines of agents that are not retained until the rest fit
   * the budget. The most recently used one stays for `oversizedIdleMs` even when it alone is over
   * the budget, so paging a large archived timeline does not reload it for every page; the idle
   * sweep drops it after that. Evicting is safe at any time: every committed row is on disk
   * before its write settles.
   */
  private evictOverBudget(): void {
    let total = this.getCacheStats().cachedChars;
    if (total <= this.maxCachedChars) return;
    const now = this.now();
    const mostRecent = [...this.cache.keys()].at(-1);
    for (const [agentId, entry] of this.cache) {
      if (total <= this.maxCachedChars) break;
      if (this.retained.has(agentId)) continue;
      if (agentId === mostRecent && now - entry.lastUsedAt < this.oversizedIdleMs) continue;
      this.cache.delete(agentId);
      total -= entry.state.textLength;
    }
    if (total > this.maxCachedChars) this.scheduleIdleSweep();
  }

  /** Runs eviction again when the timeline kept for being in use has been idle long enough. */
  private scheduleIdleSweep(): void {
    if (this.idleSweep) return;
    let lastUsedAt: number | null = null;
    for (const [agentId, entry] of this.cache) {
      if (!this.retained.has(agentId)) lastUsedAt = entry.lastUsedAt;
    }
    if (lastUsedAt === null) return;
    const delay = Math.max(0, lastUsedAt + this.oversizedIdleMs - this.now());
    this.idleSweep = setTimeout(() => {
      this.idleSweep = null;
      this.evictOverBudget();
    }, delay);
    this.idleSweep.unref?.();
  }

  private async readState(
    agentId: string,
  ): Promise<z.infer<typeof PersistedTimelineStateSchema> | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.statePath(agentId), "utf8"));
      return PersistedTimelineStateSchema.parse(raw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  private async writeState(agentId: string, state: CachedTimelineState): Promise<void> {
    const statePath = this.statePath(agentId);
    await writeJsonFileAtomic(statePath, {
      version: STORE_VERSION,
      epoch: state.epoch,
      nextSeq: state.nextSeq,
    });
    ensurePrivateFile(statePath);
  }

  private async writeRow(agentId: string, row: AgentTimelineRow): Promise<void> {
    const rowPath = path.join(this.agentDirectory(agentId), looseRowFileName(row.seq));
    await writeJsonFileAtomic(rowPath, row);
    ensurePrivateFile(rowPath);
  }

  private agentDirectory(agentId: string): string {
    return path.join(this.baseDir, agentId);
  }

  private statePath(agentId: string): string {
    return path.join(this.agentDirectory(agentId), TIMELINE_STATE_FILE);
  }
}
