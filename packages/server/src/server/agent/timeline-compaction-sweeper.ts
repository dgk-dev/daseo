import path from "node:path";
import type pino from "pino";
import type { TimelineCompactionResult } from "./file-backed-agent-timeline-store.js";
import {
  listTimelineDirectory,
  looseRowFileName,
  readTimelineNextSeq,
  sumAllocatedBytes,
} from "./timeline-row-files.js";

/**
 * Daseo delta 146: compacts the timelines of agents that are not loaded in the
 * background, one agent at a time with a pause between agents, so millions of
 * unlinks never hold the daemon. Off unless PASEO_TIMELINE_COMPACTION turns it on.
 *
 * Two ways in, one queue: `requestCompaction` right after an agent leaves memory,
 * so its next open reads one file instead of thousands, and a periodic run that
 * picks up what a daemon restart left loose. A run stops after `maxAgentsPerRun`
 * agents: unarchived agents first, latest activity first, because they are the
 * ones somebody opens; then archived ones, oldest archive first.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * An agent archived more recently than this is left as it is. Seven days until 2027-01-03, when
 * the waiting week held 900,000 loose files and 10 GB, most of it 4 KB blocks hardly filled.
 */
export const TIMELINE_COMPACTION_MIN_ARCHIVED_AGE_MS = DAY_MS;
/** Fewer loose rows than this is not worth a bundle rewrite (an archived agent writes no more). */
export const TIMELINE_COMPACTION_MIN_LOOSE_FILES = 2;
/**
 * An unarchived agent keeps writing, and each compaction rewrites its whole bundle, so it waits
 * until the loose rows are worth it: this many, and this share of the timeline.
 */
export const TIMELINE_COMPACTION_MIN_LIVE_LOOSE_ROWS = 64;
export const TIMELINE_COMPACTION_MIN_LIVE_LOOSE_SHARE = 0.05;
/** Startup (providers, relay, History search's first pass) settles before the first run. */
export const TIMELINE_COMPACTION_START_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_PAUSE_BETWEEN_AGENTS_MS = 250;

export type TimelineCompactionMode = "compact" | "dry-run";

export interface TimelineCompactionSettings {
  mode: TimelineCompactionMode;
  maxAgentsPerRun: number;
  /** Null runs once per daemon start. */
  intervalMs: number | null;
}

export interface CompactionAgentRecord {
  id: string;
  archivedAt?: string | null;
  updatedAt?: string;
}

export interface TimelineCompactionRunSummary {
  mode: TimelineCompactionMode;
  /** Agents that met every rule and were compacted, or would have been in a dry run. */
  agents: number;
  failed: number;
  looseFiles: number;
  rows: number;
  allocatedBytesBefore: number;
  /** Zero in a dry run: nothing was written. */
  allocatedBytesAfter: number;
  durationMs: number;
  stopped: boolean;
}

export interface TimelineCompactionSweeperOptions {
  store: { compactTimeline(agentId: string): Promise<TimelineCompactionResult> };
  timelinesDir: string;
  listAgentRecords: () => Promise<readonly CompactionAgentRecord[]>;
  getAgentRecord: (agentId: string) => Promise<CompactionAgentRecord | null>;
  /** True while the agent manager holds the agent. */
  isAgentLoaded: (agentId: string) => boolean;
  settings: TimelineCompactionSettings;
  logger: pino.Logger;
  now?: () => number;
  pauseBetweenAgentsMs?: number;
}

function archivedAtMs(record: CompactionAgentRecord): number | null {
  if (!record.archivedAt) return null;
  const parsed = Date.parse(record.archivedAt);
  return Number.isFinite(parsed) ? parsed : null;
}

export class TimelineCompactionSweeper {
  private readonly logger: pino.Logger;
  private readonly now: () => number;
  private readonly pauseMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<TimelineCompactionRunSummary> | null = null;
  private stopped = false;
  /** Agents that left memory and wait for their turn, in that order. */
  private readonly requested = new Set<string>();
  private draining: Promise<void> | null = null;
  /** One agent at a time across the periodic run and the requests, pause included. */
  private turnTail: Promise<void> = Promise.resolve();

  constructor(private readonly options: TimelineCompactionSweeperOptions) {
    this.logger = options.logger.child({ module: "timeline-compaction" });
    this.now = options.now ?? Date.now;
    this.pauseMs = options.pauseBetweenAgentsMs ?? DEFAULT_PAUSE_BETWEEN_AGENTS_MS;
  }

  start(options: { delayMs?: number } = {}): void {
    if (this.stopped || this.timer) return;
    this.schedule(options.delayMs ?? TIMELINE_COMPACTION_START_DELAY_MS);
  }

  /** No further agent starts from the call on; resolves when the one in progress is done. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.requested.clear();
    await Promise.all([this.running?.catch(() => undefined), this.draining]);
  }

  /** The agent left memory. Compacts it when its turn comes, if it still qualifies then. */
  requestCompaction(agentId: string): void {
    if (this.stopped || this.options.settings.mode !== "compact") return;
    this.requested.add(agentId);
    this.draining ??= this.drainRequests().finally(() => {
      this.draining = null;
    });
  }

  private async drainRequests(): Promise<void> {
    for (;;) {
      const [agentId] = this.requested;
      if (agentId === undefined) return;
      this.requested.delete(agentId);
      await this.takeTurn(async () => {
        try {
          if (!(await this.isEligible(agentId))) return false;
          const result = await this.options.store.compactTimeline(agentId);
          if (result.status === "compacted") {
            this.logger.info({ agentId, ...result }, "Timeline compacted after unload");
          }
        } catch (error) {
          // The store deletes nothing when a timeline does not load cleanly.
          this.logger.warn({ err: error, agentId }, "Timeline compaction left an agent unchanged");
        }
        return true;
      });
    }
  }

  /** `task` returns whether it did disk work worth pausing after. */
  private takeTurn(task: () => Promise<boolean>): Promise<void> {
    const previous = this.turnTail;
    const turn = (async () => {
      await previous;
      if (this.stopped || !(await task()) || this.stopped) return;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.pauseMs);
      });
    })();
    this.turnTail = turn.catch(() => undefined);
    return turn;
  }

  /** One pass. Exposed for tests and the real-data check. */
  runOnce(): Promise<TimelineCompactionRunSummary> {
    if (this.running) return this.running;
    const run = this.sweep().finally(() => {
      this.running = null;
    });
    this.running = run;
    return run;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runOnce()
        .catch((error) => this.logger.warn({ err: error }, "Timeline compaction run failed"))
        .finally(() => {
          const intervalMs = this.options.settings.intervalMs;
          if (!this.stopped && intervalMs !== null) this.schedule(intervalMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }

  /** Unarchived agents by latest activity, then archives old enough, oldest first. */
  private async candidates(): Promise<string[]> {
    const cutoff = this.now() - TIMELINE_COMPACTION_MIN_ARCHIVED_AGE_MS;
    const records = await this.options.listAgentRecords();
    const live = records
      .filter((record) => !record.archivedAt)
      .sort(
        (left, right) =>
          (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") ||
          left.id.localeCompare(right.id),
      )
      .map((record) => record.id);
    const archived = records
      .flatMap((record) => {
        const at = archivedAtMs(record);
        return at !== null && at <= cutoff ? [{ id: record.id, at }] : [];
      })
      .sort((left, right) => left.at - right.at || left.id.localeCompare(right.id))
      .map((candidate) => candidate.id);
    return [...live, ...archived];
  }

  /** Re-checked right before each agent: the record and the manager may have changed. */
  private async isEligible(agentId: string): Promise<{ looseFiles: string[] } | null> {
    if (this.options.isAgentLoaded(agentId)) return null;
    const record = await this.options.getAgentRecord(agentId);
    if (!record) return null;
    if (record.archivedAt) {
      const archived = archivedAtMs(record);
      if (archived === null || archived > this.now() - TIMELINE_COMPACTION_MIN_ARCHIVED_AGE_MS) {
        return null;
      }
    }
    const directory = path.join(this.options.timelinesDir, agentId);
    let looseSeqs: number[];
    let minimum = TIMELINE_COMPACTION_MIN_LOOSE_FILES;
    try {
      ({ looseSeqs } = await listTimelineDirectory(directory));
      if (!record.archivedAt) {
        // Rows are numbered from 1 without gaps, so the next seq counts them.
        const rowCount = (await readTimelineNextSeq(directory)) - 1;
        minimum = Math.max(
          TIMELINE_COMPACTION_MIN_LIVE_LOOSE_ROWS,
          rowCount * TIMELINE_COMPACTION_MIN_LIVE_LOOSE_SHARE,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (looseSeqs.length < minimum) return null;
    return { looseFiles: looseSeqs.map(looseRowFileName) };
  }

  private async sweep(): Promise<TimelineCompactionRunSummary> {
    const { mode, maxAgentsPerRun } = this.options.settings;
    const startedAt = this.now();
    const summary: TimelineCompactionRunSummary = {
      mode,
      agents: 0,
      failed: 0,
      looseFiles: 0,
      rows: 0,
      allocatedBytesBefore: 0,
      allocatedBytesAfter: 0,
      durationMs: 0,
      stopped: false,
    };
    for (const agentId of await this.candidates()) {
      if (summary.agents + summary.failed >= maxAgentsPerRun) break;
      if (this.stopped) {
        summary.stopped = true;
        break;
      }
      let eligible: { looseFiles: string[] } | null;
      try {
        eligible = await this.isEligible(agentId);
      } catch (error) {
        summary.failed += 1;
        this.logger.warn(
          { err: error, agentId },
          "Timeline compaction skipped an unreadable agent",
        );
        continue;
      }
      if (!eligible) continue;

      if (mode === "dry-run") {
        const directory = path.join(this.options.timelinesDir, agentId);
        summary.agents += 1;
        summary.looseFiles += eligible.looseFiles.length;
        summary.allocatedBytesBefore += await sumAllocatedBytes(
          eligible.looseFiles.map((name) => path.join(directory, name)),
        );
        continue;
      }

      await this.takeTurn(async () => {
        try {
          const result = await this.options.store.compactTimeline(agentId);
          if (result.status === "compacted") {
            summary.agents += 1;
            summary.looseFiles += result.looseFilesRemoved;
            summary.rows += result.rows;
            summary.allocatedBytesBefore += result.allocatedBytesBefore;
            summary.allocatedBytesAfter += result.allocatedBytesAfter;
          }
        } catch (error) {
          // The store deletes nothing when a timeline does not load cleanly.
          summary.failed += 1;
          this.logger.warn({ err: error, agentId }, "Timeline compaction left an agent unchanged");
        }
        return true;
      });
    }
    summary.durationMs = this.now() - startedAt;
    this.logger.info(
      {
        ...summary,
        reclaimedBytes:
          mode === "dry-run" ? 0 : summary.allocatedBytesBefore - summary.allocatedBytesAfter,
      },
      mode === "dry-run" ? "Timeline compaction dry run" : "Timeline compaction run",
    );
    return summary;
  }
}

export interface TimelineCompactionHandle {
  requestCompaction(agentId: string): void;
  stop(): Promise<void>;
}

/** Starts the sweeper when settings turn it on; otherwise a handle that does nothing. */
export function startTimelineCompactionSweeper(
  options: Omit<TimelineCompactionSweeperOptions, "settings"> & {
    settings: TimelineCompactionSettings | null | undefined;
  },
): TimelineCompactionHandle {
  const { settings } = options;
  if (!settings) return { requestCompaction: () => undefined, stop: async () => undefined };
  const sweeper = new TimelineCompactionSweeper({ ...options, settings });
  sweeper.start();
  return sweeper;
}
