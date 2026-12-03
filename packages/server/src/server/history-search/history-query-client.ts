import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type pino from "pino";
import type { AgentSearchSnippet } from "@getpaseo/protocol/messages";
import type { ContentRanking } from "./history-content-ranking.js";
import type {
  HistoryAiCard,
  HistoryDescribeRow,
  HistoryQueryRequest,
  HistoryQueryResponse,
  HistoryQueryResult,
  HistoryQueryWorkerData,
} from "./history-query-protocol.js";

/**
 * Owns the History query worker thread (history-query-worker.ts): started on
 * the first query, ended after `idleTtlMs` without one, restarted after a
 * crash. A thread rather than a process: it starts in tens of milliseconds and
 * only needs its own SQLite connection, not its own heap limits.
 */

const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000;

interface PendingQuery {
  resolve: (result: HistoryQueryResult) => void;
  reject: (error: Error) => void;
}

type HistoryQueryPayload = HistoryQueryRequest extends infer R
  ? R extends HistoryQueryRequest
    ? Omit<R, "id">
    : never
  : never;

export class HistoryQueryWorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HistoryQueryWorkerError";
  }
}

function resolveWorkerUrl(): URL {
  const currentUrl = import.meta.url;
  return new URL(
    currentUrl.endsWith(".ts") ? "./history-query-worker.ts" : "./history-query-worker.js",
    currentUrl,
  );
}

function resolveWorkerExecArgv(): string[] {
  if (!import.meta.url.endsWith(".ts")) return [];
  const loaderUrl = new URL("../../terminal/terminal-ts-loader.mjs", import.meta.url).href;
  const importSource = [
    'import { register } from "node:module";',
    'import { pathToFileURL } from "node:url";',
    `register(${JSON.stringify(loaderUrl)}, pathToFileURL("./"));`,
  ].join(" ");
  return [
    "--experimental-strip-types",
    "--import",
    `data:text/javascript,${encodeURIComponent(importSource)}`,
  ];
}

export interface HistoryQueryClientOptions {
  indexPath: string;
  logger: pino.Logger;
  idleTtlMs?: number;
}

export class HistoryQueryClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<number, PendingQuery>();
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly idleTtlMs: number;

  constructor(private readonly options: HistoryQueryClientOptions) {
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  }

  async rankContent(input: {
    tokens: readonly string[];
    candidateIds: ReadonlySet<string>;
  }): Promise<ContentRanking> {
    const result = await this.request({
      type: "rank_content",
      tokens: [...input.tokens],
      candidateIds: [...input.candidateIds],
    });
    if (result.type !== "rank_content") throw this.unexpected(result);
    return { matches: result.matches, idfByToken: new Map(result.idfByToken) };
  }

  async describe(input: {
    tokens: readonly string[];
    idfByToken: ReadonlyMap<string, number>;
    rows: HistoryDescribeRow[];
  }): Promise<(AgentSearchSnippet | null)[]> {
    if (input.rows.length === 0) return [];
    const result = await this.request({
      type: "describe",
      tokens: [...input.tokens],
      idfByToken: [...input.idfByToken],
      rows: input.rows,
    });
    if (result.type !== "describe") throw this.unexpected(result);
    return result.snippets;
  }

  async aiCards(input: {
    tokens: readonly string[];
    candidateIds: readonly string[];
  }): Promise<HistoryAiCard[]> {
    const result = await this.request({
      type: "ai_cards",
      tokens: [...input.tokens],
      candidateIds: [...input.candidateIds],
    });
    if (result.type !== "ai_cards") throw this.unexpected(result);
    return result.cards;
  }

  /** Ends the thread; queries still waiting reject. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearIdleTimer();
    const worker = this.worker;
    this.worker = null;
    this.rejectAll(new HistoryQueryWorkerError("History query worker stopped"));
    await worker?.terminate();
  }

  private request(payload: HistoryQueryPayload): Promise<HistoryQueryResult> {
    if (this.stopped) {
      return Promise.reject(new HistoryQueryWorkerError("History query worker stopped"));
    }
    const worker = this.ensureWorker();
    this.clearIdleTimer();
    // Referenced only while a query waits, so an idle thread never keeps a
    // process alive.
    worker.ref();
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<HistoryQueryResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // A worker_threads Worker takes no target origin; the rule is for windows.
      // eslint-disable-next-line unicorn/require-post-message-target-origin
      worker.postMessage({ ...payload, id } as HistoryQueryRequest);
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const workerData: HistoryQueryWorkerData = { indexPath: this.options.indexPath };
    const worker = new Worker(fileURLToPath(resolveWorkerUrl()), {
      workerData,
      execArgv: resolveWorkerExecArgv(),
    });
    worker.on("message", (response: HistoryQueryResponse) => this.settle(response));
    worker.on("error", (error) => {
      this.options.logger.warn({ err: error }, "History query worker failed");
      this.retire(
        worker,
        new HistoryQueryWorkerError(`History query worker failed: ${error.message}`),
      );
    });
    worker.on("exit", (code) => {
      this.retire(worker, new HistoryQueryWorkerError(`History query worker exited with ${code}`));
    });
    this.worker = worker;
    return worker;
  }

  private settle(response: HistoryQueryResponse): void {
    const query = this.pending.get(response.id);
    if (!query) return;
    this.pending.delete(response.id);
    if (response.ok) query.resolve(response.result);
    else query.reject(new HistoryQueryWorkerError(response.message));
    if (this.pending.size === 0) {
      this.worker?.unref();
      this.armIdleTimer();
    }
  }

  private retire(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    this.clearIdleTimer();
    this.rejectAll(error);
  }

  private rejectAll(error: Error): void {
    const queries = [...this.pending.values()];
    this.pending.clear();
    for (const query of queries) query.reject(error);
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size > 0 || !this.worker) return;
      const worker = this.worker;
      this.worker = null;
      void worker.terminate();
    }, this.idleTtlMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private unexpected(result: HistoryQueryResult): Error {
    return new HistoryQueryWorkerError(`Unexpected history query result ${result.type}`);
  }
}
