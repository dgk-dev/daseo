import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import type { AgentHistorySearchCandidate } from "../src/server/agent-history-search.js";
import { HistoryIndexStore } from "../src/server/history-search/history-index-store.js";
import { HistorySearchService } from "../src/server/history-search/history-search-service.js";

/**
 * Measures how long History search blocks the daemon's event loop on an index
 * the size of a real one (DASEO.md delta 154: 1,725 sessions, 53,390 messages,
 * about 24 million characters; a search held the loop for 9 s while the Mac
 * was swapping).
 *
 *   PASEO_HISTORY_BENCH_INDEX  index file to build or reuse
 *                              (default $TMPDIR/paseo-history-bench/history-index.sqlite)
 *                              (an existing file, such as a copy of a real index, is searched as is)
 *   PASEO_HISTORY_BENCH_ROUNDS searches per query (default 3)
 *
 * Run `sudo purge` first to measure a cold page cache.
 */

const SESSIONS = 1_725;
const MESSAGES = 53_390;
const TARGET_CHARS = 23_770_000;
const ROUNDS = Number(process.env.PASEO_HISTORY_BENCH_ROUNDS ?? 3);
const QUERIES = ["railway 키 교체", "규칙을 지켜", "a b", "배포 확인", "브라우저 스트리밍 깜빡임"];
const TICK_MS = 10;

const KOREAN = [
  "키",
  "교체",
  "규칙",
  "규칙을",
  "지켜",
  "배포",
  "확인",
  "브라우저",
  "스트리밍",
  "깜빡임",
  "세션",
  "작업",
  "결정",
  "보고",
  "완료",
  "대기",
  "예약",
  "메모리",
  "서버",
  "데몬",
  "사용자",
  "화면",
  "버튼",
  "입력창",
  "검색",
  "기록",
  "운영",
  "재고",
  "광고",
  "매출",
];
const ENGLISH = [
  "railway",
  "deploy",
  "a",
  "b",
  "the",
  "daemon",
  "session",
  "agent",
  "worker",
  "index",
  "sqlite",
  "query",
  "build",
  "test",
  "commit",
  "push",
  "review",
  "plan",
  "error",
  "fix",
];

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

function buildIndex(store: HistoryIndexStore): void {
  const random = seededRandom(154);
  const word = () => {
    // Zipf-like: early words are common, later ones rare.
    const list = random() < 0.6 ? KOREAN : ENGLISH;
    return list[Math.floor(list.length * random() ** 2)] ?? "x";
  };
  const averageChars = TARGET_CHARS / MESSAGES;
  for (let session = 0; session < SESSIONS; session += 1) {
    const count = Math.floor(MESSAGES / SESSIONS) + (session < MESSAGES % SESSIONS ? 1 : 0);
    const messages = Array.from({ length: count }, (_, index) => {
      const target = Math.max(8, Math.round(averageChars * -Math.log(1 - random() * 0.999)));
      let text = "";
      while (text.length < Math.min(target, 20_000)) text += `${word()} `;
      return {
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: text.trim(),
        seq: index + 1,
        anchorSeq: index + 1 - (index % 2),
      };
    });
    store.replaceSession({
      session: {
        agentId: `agent-${session}`,
        source: "timeline",
        sourceMark: "1",
        indexedSeq: count,
        lastAnchorSeq: null,
        tailAssistantSeq: null,
      },
      messages,
    });
  }
}

function candidate(agentId: string, index: number): AgentHistorySearchCandidate {
  const updatedAt = new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
  return {
    agent: { id: agentId, title: `작업 ${index}`, updatedAt, createdAt: updatedAt },
    project: {
      projectKey: "/tmp/bench",
      projectName: "bench",
      workspaceName: "bench",
      checkout: { cwd: "/tmp/bench", isGit: false, currentBranch: null },
    },
  } as unknown as AgentHistorySearchCandidate;
}

async function main(): Promise<void> {
  const indexPath =
    process.env.PASEO_HISTORY_BENCH_INDEX ??
    path.join(tmpdir(), "paseo-history-bench", "history-index.sqlite");
  await mkdir(path.dirname(indexPath), { recursive: true });
  if (!existsSync(indexPath)) {
    const startedAt = performance.now();
    const store = await HistoryIndexStore.open(indexPath);
    buildIndex(store);
    store.close();
    process.stderr.write(`built ${indexPath} in ${Math.round(performance.now() - startedAt)} ms\n`);
  }

  const service = await HistorySearchService.create({
    paseoHome: path.dirname(indexPath),
    indexPath,
    logger: pino({ level: "silent" }),
    listRootAgents: async () => [],
    resolveRootAgent: async () => null,
    semanticEnabled: false,
    createEmbedder: () => {
      throw new Error("semantic search is off");
    },
    aiRanker: null,
  });
  const reader = await HistoryIndexStore.openReader(indexPath);
  const candidates = reader
    .listSessions()
    .map((session, index) => candidate(session.agentId, index));
  reader.close();

  let last = performance.now();
  let maxLoopBlockMs = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    maxLoopBlockMs = Math.max(maxLoopBlockMs, now - last - TICK_MS);
    last = now;
  }, TICK_MS);

  const results: Record<string, unknown>[] = [];
  for (const query of QUERIES) {
    for (let round = 1; round <= ROUNDS; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      last = performance.now();
      maxLoopBlockMs = 0;
      const startedAt = performance.now();
      const rows = await service.search({
        query,
        candidates,
        compareTies: () => 0,
        describeLimit: 200,
      });
      const durationMs = performance.now() - startedAt;
      await new Promise((resolve) => setTimeout(resolve, 2 * TICK_MS));
      results.push({
        query,
        round,
        rows: rows.length,
        snippets: rows.filter((row) => row.searchSnippet).length,
        searchMs: Math.round(durationMs),
        maxLoopBlockMs: Math.round(maxLoopBlockMs),
      });
    }
  }
  clearInterval(ticker);
  await service.stop();
  process.stdout.write(`${results.map((row) => JSON.stringify(row)).join("\n")}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : error}\n`);
  process.exitCode = 1;
});
