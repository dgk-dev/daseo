import type { AgentTimelineItem } from "./agent-sdk-types.js";

export interface AgentTimelineRow {
  seq: number;
  timestamp: string;
  item: AgentTimelineItem;
  /** Internal correlation used to attach a terminal outcome to the correct canonical row. */
  readonly turnId?: string;
  readonly providerMessageId?: string;
}

export interface AgentTimelineCursor {
  epoch: string;
  seq: number;
}

export type AgentTimelineFetchDirection = "tail" | "before" | "after";

export interface AgentTimelineFetchOptions {
  direction?: AgentTimelineFetchDirection;
  cursor?: AgentTimelineCursor;
  /**
   * Number of canonical rows to return.
   * - undefined: store default
   * - 0: all rows in the selected window
   */
  limit?: number;
  /**
   * The caller needs the rows once. A durable store that has to read them from disk for this does
   * not keep them in memory; rows it already holds, or that another reader wants kept, stay.
   */
  transient?: boolean;
}

export interface AgentTimelineWindow {
  minSeq: number;
  maxSeq: number;
  nextSeq: number;
}

export interface AgentTimelineFetchResult {
  epoch: string;
  direction: AgentTimelineFetchDirection;
  reset: boolean;
  staleCursor: boolean;
  gap: boolean;
  window: AgentTimelineWindow;
  hasOlder: boolean;
  hasNewer: boolean;
  rows: AgentTimelineRow[];
}

/** Daseo delta 161: what the durable store holds in memory, for the runtime metrics. */
export interface TimelineCacheStats {
  cachedAgents: number;
  retainedAgents: number;
  /** Characters of the cached rows' JSON; about one byte each for ASCII text. */
  cachedChars: number;
}

export interface AgentTimelineStore {
  appendCommitted(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string },
  ): Promise<AgentTimelineRow>;
  fetchCommitted(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineFetchResult>;
  getLatestCommittedSeq(agentId: string): Promise<number>;
  getCommittedRows(agentId: string): Promise<AgentTimelineRow[]>;
  getLastItem(agentId: string): Promise<AgentTimelineItem | null>;
  getLastAssistantMessage(agentId: string): Promise<string | null>;
  deleteAgent(agentId: string): Promise<void>;
  /**
   * Daseo delta 161: drop the agent's in-memory copy of its committed rows once its queued
   * writes settle. The rows stay on disk; the next read or write loads them again.
   */
  releaseAgent(agentId: string): Promise<void>;
  /** Daseo delta 161: the agent is loaded; keep its rows cached until `releaseAgent`. */
  retainAgent(agentId: string): void;
  getCacheStats(): TimelineCacheStats;
  bulkInsert(agentId: string, rows: readonly AgentTimelineRow[]): Promise<void>;
  updateCommittedRow(agentId: string, row: AgentTimelineRow): Promise<void>;
}
