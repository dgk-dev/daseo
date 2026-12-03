import type { AgentSearchSnippet } from "@getpaseo/protocol/messages";
import type { ContentMatch } from "./history-content-ranking.js";

/**
 * Messages between HistoryQueryClient and the query worker thread. Maps travel
 * as entry arrays so their order survives the structured clone unchanged.
 */

export interface HistoryDescribeRow {
  agentId: string;
  contentMatched: boolean;
  semanticMessageId: number | null;
}

export interface HistoryAiCard {
  firstUserMessage: string | null;
  lastAnswer: string | null;
  snippet: string | null;
}

export type HistoryQueryRequest =
  | { id: number; type: "rank_content"; tokens: string[]; candidateIds: string[] }
  | {
      id: number;
      type: "describe";
      tokens: string[];
      idfByToken: [string, number][];
      rows: HistoryDescribeRow[];
    }
  | { id: number; type: "ai_cards"; tokens: string[]; candidateIds: string[] };

export type HistoryQueryResult =
  | { type: "rank_content"; matches: ContentMatch[]; idfByToken: [string, number][] }
  | { type: "describe"; snippets: (AgentSearchSnippet | null)[] }
  | { type: "ai_cards"; cards: HistoryAiCard[] };

export type HistoryQueryResponse =
  | { id: number; ok: true; result: HistoryQueryResult }
  | { id: number; ok: false; message: string };

export interface HistoryQueryWorkerData {
  indexPath: string;
}
