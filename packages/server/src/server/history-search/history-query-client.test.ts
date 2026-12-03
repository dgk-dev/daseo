import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { tokenizeQuery } from "@getpaseo/protocol/search/text-match";
import { buildContentSnippet, rankSessionsByContent } from "./history-content-ranking.js";
import { HistoryIndexStore } from "./history-index-store.js";
import { HistoryQueryClient, HistoryQueryWorkerError } from "./history-query-client.js";
import {
  HISTORY_FIXTURE_QUERIES,
  HISTORY_FIXTURE_SESSIONS,
} from "./test-utils/history-search-fixture.js";

const logger = pino({ level: "silent" });
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function tempIndexPath(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-history-query-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, "history-index.sqlite");
}

function startClient(indexPath: string): HistoryQueryClient {
  const client = new HistoryQueryClient({ indexPath, logger });
  cleanups.push(() => client.stop());
  return client;
}

describe("HistoryQueryClient", () => {
  test("answers exactly what the daemon's own connection computes", async () => {
    const indexPath = await tempIndexPath();
    const store = await HistoryIndexStore.open(indexPath);
    cleanups.push(() => store.close());
    for (const session of HISTORY_FIXTURE_SESSIONS) {
      store.replaceSession({
        session: {
          agentId: session.id,
          source: "timeline",
          sourceMark: "1",
          indexedSeq: 0,
          lastAnchorSeq: null,
          tailAssistantSeq: null,
        },
        messages: session.messages.map((message, index) => ({
          role: message.role,
          text: message.text,
          seq: index + 1,
          anchorSeq: 1,
        })),
      });
    }
    const client = startClient(indexPath);
    const candidateIds = new Set(HISTORY_FIXTURE_SESSIONS.map((session) => session.id));
    const queries = HISTORY_FIXTURE_QUERIES.flatMap((query) => [query.short, query.long]);
    expect(queries.length).toBeGreaterThan(0);

    for (const query of queries) {
      const tokens = tokenizeQuery(query);
      const expected = rankSessionsByContent({ store, tokens, candidateIds });
      const actual = await client.rankContent({ tokens, candidateIds });
      expect(actual.matches).toEqual(expected.matches);
      expect([...actual.idfByToken]).toEqual([...expected.idfByToken]);

      const rows = expected.matches.map((match) => ({
        agentId: match.agentId,
        contentMatched: true,
        semanticMessageId: null,
      }));
      const snippets = await client.describe({ tokens, idfByToken: actual.idfByToken, rows });
      expect(snippets).toEqual(
        rows.map((row) =>
          buildContentSnippet({
            store,
            agentId: row.agentId,
            tokens,
            idfByToken: expected.idfByToken,
          }),
        ),
      );
    }

    // A message written after the worker opened its connection is visible to it.
    const [first] = HISTORY_FIXTURE_SESSIONS;
    if (!first) throw new Error("fixture has no sessions");
    store.replaceSession({
      session: {
        agentId: first.id,
        source: "timeline",
        sourceMark: "2",
        indexedSeq: 0,
        lastAnchorSeq: null,
        tailAssistantSeq: null,
      },
      messages: [{ role: "user", text: "늦게 들어온 고유단어문장", seq: 1, anchorSeq: 1 }],
    });
    const late = await client.rankContent({ tokens: ["고유단어문장"], candidateIds });
    expect(late.matches.map((match) => match.agentId)).toEqual([first.id]);
  });

  test("rejects a query when the index cannot be opened, then recovers once it exists", async () => {
    const indexPath = await tempIndexPath();
    const client = startClient(indexPath);
    const candidateIds = new Set(["a"]);
    await expect(client.rankContent({ tokens: ["abc"], candidateIds })).rejects.toBeInstanceOf(
      HistoryQueryWorkerError,
    );
    const store = await HistoryIndexStore.open(indexPath);
    cleanups.push(() => store.close());
    await expect(client.rankContent({ tokens: ["abc"], candidateIds })).resolves.toEqual({
      matches: [],
      idfByToken: new Map(),
    });
  });

  test("rejects waiting queries when stopped", async () => {
    const indexPath = await tempIndexPath();
    const store = await HistoryIndexStore.open(indexPath);
    cleanups.push(() => store.close());
    const client = startClient(indexPath);
    const pending = expect(
      client.rankContent({ tokens: ["abc"], candidateIds: new Set(["a"]) }),
    ).rejects.toBeInstanceOf(HistoryQueryWorkerError);
    await client.stop();
    await pending;
    await expect(
      client.rankContent({ tokens: ["abc"], candidateIds: new Set(["a"]) }),
    ).rejects.toBeInstanceOf(HistoryQueryWorkerError);
  });
});
