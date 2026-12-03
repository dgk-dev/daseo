import { parentPort, workerData } from "node:worker_threads";
import type { AgentSearchSnippet } from "@getpaseo/protocol/messages";
import {
  buildContentSnippet,
  buildMessageSnippet,
  rankSessionsByContent,
} from "./history-content-ranking.js";
import { HistoryIndexStore } from "./history-index-store.js";
import type {
  HistoryAiCard,
  HistoryDescribeRow,
  HistoryQueryRequest,
  HistoryQueryResponse,
  HistoryQueryResult,
  HistoryQueryWorkerData,
} from "./history-query-protocol.js";

/**
 * Runs History search's index reads on a worker thread (DASEO.md delta 154).
 * node:sqlite is synchronous: on the daemon's event loop a search read the
 * whole message table for short tokens and, with the Mac swapping, held the
 * loop for 9 s, close to the desktop app's 12 s kill. Here the same queries
 * block only this thread. The connection is read-only; the daemon's own
 * connection keeps doing every write.
 */

const port = parentPort;
if (!port) throw new Error("history-query-worker must run as a worker thread");
const { indexPath } = workerData as HistoryQueryWorkerData;
let storeReady: Promise<HistoryIndexStore> | null = null;

/** Opens the connection on first use; a failed open is retried by the next query. */
function openStore(): Promise<HistoryIndexStore> {
  storeReady ??= HistoryIndexStore.openReader(indexPath).catch((error: unknown) => {
    storeReady = null;
    throw error;
  });
  return storeReady;
}

function describeRow(
  store: HistoryIndexStore,
  tokens: readonly string[],
  idfByToken: ReadonlyMap<string, number>,
  row: HistoryDescribeRow,
): AgentSearchSnippet | null {
  if (row.contentMatched) {
    const snippet = buildContentSnippet({ store, agentId: row.agentId, tokens, idfByToken });
    if (snippet) return snippet;
  }
  if (row.semanticMessageId !== null) {
    const message = store.getMessage(row.semanticMessageId);
    if (message && message.agentId === row.agentId) return buildMessageSnippet(message);
  }
  return null;
}

function handle(store: HistoryIndexStore, request: HistoryQueryRequest): HistoryQueryResult {
  switch (request.type) {
    case "rank_content": {
      const ranking = rankSessionsByContent({
        store,
        tokens: request.tokens,
        candidateIds: new Set(request.candidateIds),
      });
      return {
        type: "rank_content",
        matches: ranking.matches,
        idfByToken: [...ranking.idfByToken],
      };
    }
    case "describe": {
      const idfByToken = new Map(request.idfByToken);
      return {
        type: "describe",
        snippets: request.rows.map((row) => describeRow(store, request.tokens, idfByToken, row)),
      };
    }
    case "ai_cards": {
      const { tokens } = request;
      const { idfByToken } = rankSessionsByContent({
        store,
        tokens,
        candidateIds: new Set(request.candidateIds),
      });
      const cards: HistoryAiCard[] = request.candidateIds.map((agentId) => ({
        firstUserMessage: store.getFirstMessage(agentId, "user")?.text ?? null,
        lastAnswer: store.getLastMessage(agentId, "assistant")?.text ?? null,
        snippet: buildContentSnippet({ store, agentId, tokens, idfByToken })?.text ?? null,
      }));
      return { type: "ai_cards", cards };
    }
  }
}

port.on("message", (request: HistoryQueryRequest) => {
  void openStore()
    .then(
      (store): HistoryQueryResponse => ({
        id: request.id,
        ok: true,
        result: handle(store, request),
      }),
    )
    .catch(
      (error: unknown): HistoryQueryResponse => ({
        id: request.id,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }),
    )
    .then((response) => port.postMessage(response));
});
