import { expect, test, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import type { StructuredAgentGenerationWithFallbackOptions } from "./agent/agent-response-loop.js";
import {
  buildNowLinePrompt,
  cleanNowLine,
  decisionsLabel,
  excerptReport,
  generateWorkspaceNowLine,
  keepNowLine,
  type NowLineSource,
} from "./workspace-now-line-generator.js";

const FAKE_KEY = `sk-${"a1b2c3d4".repeat(4)}`;

function source(overrides: Partial<NowLineSource> = {}): NowLineSource {
  return {
    stage: "finished",
    recentPrompts: ["안내문 써줘", "권장대로"],
    lastReport: "안내문 초안을 썼습니다.",
    scheduled: false,
    ...overrides,
  };
}

function generate(result: () => { now: string }, overrides: Partial<NowLineSource> = {}) {
  const calls: StructuredAgentGenerationWithFallbackOptions<unknown>[] = [];
  const logger = { info: vi.fn(), warn: vi.fn() };
  const line = generateWorkspaceNowLine({
    agentManager: {} as AgentManager,
    cwd: "/repo",
    providerSnapshotManager: { listProviders: async () => [] },
    name: "매장 안내",
    source: source(overrides),
    logger,
    deps: {
      generateStructuredAgentResponseWithFallback: async <T>(
        options: StructuredAgentGenerationWithFallbackOptions<T>,
      ) => {
        calls.push(options as StructuredAgentGenerationWithFallbackOptions<unknown>);
        return result() as T;
      },
    },
  });
  return { line, calls, logger };
}

test("the report excerpt keeps the start and what waits for a decision", () => {
  const excerpt = excerptReport(`${"가".repeat(900)}\n\n## 결정사항\n\n1. ${"나".repeat(900)}`);
  expect(excerpt.match(/가/g)).toHaveLength(700);
  expect(excerpt).toContain("## 결정사항");
  expect(excerpt.length).toBeLessThan(1_210);
  expect(excerptReport("Done.\n\n## Decisions\n1. Send it?")).toBe(
    "Done.\n\n## Decisions\n1. Send it?",
  );
  expect(excerptReport("가".repeat(900))).toHaveLength(701);
});

test("the prompt carries the task behind an approval, the report, and the fixed name", () => {
  const prompt = buildNowLinePrompt({ name: "매장 안내", source: source() });
  expect(prompt).toContain("<message>안내문 써줘</message>\n<message>권장대로</message>");
  expect(prompt).toContain("<report>안내문 초안을 썼습니다.</report>");
  expect(prompt).toContain("Fixed name: 매장 안내");
  expect(prompt).toContain("the language of the owner's own sentences");
  expect(buildNowLinePrompt({ name: "점검", source: source({ scheduled: true }) })).toContain(
    "Language: Korean, whatever the language",
  );
});

test("a finished turn is described by its report, a started one by the latest message", () => {
  const rule = "The line is about what the report at the end is about.";
  expect(buildNowLinePrompt({ name: "매장 안내", source: source() })).toContain(rule);
  expect(
    buildNowLinePrompt({ name: "매장 안내", source: source({ stage: "started" }) }),
  ).not.toContain(rule);
});

test("secrets reach neither the generator nor the line", () => {
  const prompt = buildNowLinePrompt({
    name: "키 등록",
    source: source({
      // Cut first, half of the key would pass.
      recentPrompts: [`${"x".repeat(480)} ${FAKE_KEY}`],
      lastReport: `등록했습니다: ${FAKE_KEY}`,
    }),
  });
  expect(prompt).not.toContain("sk-a1b2");
  expect(prompt).toContain("[redacted]");
  expect(cleanNowLine(`키 ${FAKE_KEY} 등록`, "키")).toBe("키 [redacted] 등록");
});

test("the line is one short line, and never the name again", () => {
  expect(cleanNowLine('"초안 승인 대기."\n둘째 줄', "매장 안내")).toBe("초안 승인 대기");
  expect(cleanNowLine("가".repeat(80), "매장 안내")).toHaveLength(40);
  expect(cleanNowLine("매장, 안내.", "매장 안내")).toBeNull();
  expect(cleanNowLine("  ", "매장 안내")).toBeNull();
});

test("a failed generation gives no line and is tried like a title", async () => {
  const ok = generate(() => ({ now: "초안 승인 대기" }));
  expect(await ok.line).toBe("초안 승인 대기");
  expect(ok.calls[0]).toMatchObject({
    maxRetries: 1,
    persistSession: false,
    agentConfigOverrides: { internal: true },
  });
  const failed = generate(() => {
    throw new Error("no model");
  });
  expect(await failed.line).toBeNull();
  expect(failed.logger.warn).toHaveBeenCalledTimes(1);
});

test("what waits for the owner is counted over the whole section, not over the excerpt", () => {
  const five = [1, 2, 3, 4, 5].map((n) => `${n}. ${"나".repeat(300)}`).join("\n\n");
  expect(decisionsLabel(`끝났습니다.\n\n## 결정사항\n\n${five}`)).toBe("결정 5건 대기");
  // A draft inside a code block, sub-items and the next section are not decisions.
  expect(
    decisionsLabel(
      "## 결정사항\n\n1. 보낼까요?\n   1. 받는 사람\n\n```\n## 안내\n1. 하나\n2. 둘\n```\n\n2. 닫을까요?\n\n## 참고\n\n1. 끝",
    ),
  ).toBe("결정 2건 대기");
  expect(decisionsLabel("Done.\n\n## Decisions\n\nSend it?")).toBe("1 decision waits");
  expect(decisionsLabel("## Decisions\n1. A\n2. B")).toBe("2 decisions wait");
  expect(decisionsLabel("끝났습니다. 결정사항은 없습니다.")).toBeNull();
  expect(decisionsLabel("끝났습니다.\n\n## 결정사항\n")).toBeNull();
});

test("the line leads with the owner's decisions", async () => {
  const lastReport =
    "수정 4건을 배포했습니다.\n\n## 결정사항\n\n1. 쇼피 증빙을 물어볼까요?\n2. 예약할까요?";
  const ok = generate(() => ({ now: "쇼피 반품 증빙" }), { lastReport });
  expect(await ok.line).toBe("결정 2건 대기: 쇼피 반품 증빙");
  expect(ok.calls[0]?.prompt).toContain('The row already starts with "결정 2건 대기: "');
  // Nothing new to say, or no answer: `keepNowLine` decides what stays.
  expect(await generate(() => ({ now: "매장 안내" }), { lastReport }).line).toBeNull();
  expect(await generate(() => ({ now: "가".repeat(80) }), { lastReport }).line).toHaveLength(40);
  const failed = generate(
    () => {
      throw new Error("no model");
    },
    { lastReport },
  );
  expect(await failed.line).toBeNull();
  // His next message answers them: the line is about the work again.
  const started = generate(() => ({ now: "증빙 문의 발송 중" }), { lastReport, stage: "started" });
  expect(await started.line).toBe("증빙 문의 발송 중");
});

const TWO = "끝났습니다.\n\n## 결정사항\n1. 보낼까요?\n2. 닫을까요?";

test.each([
  // The newest report leaves nothing open: the last known line stays, without the claim.
  ["안내문 발송 중", { lastReport: "끝났습니다." }, "안내문 발송 중"],
  ["결정 2건 대기: 쇼피 증빙", { lastReport: "끝났습니다." }, "쇼피 증빙"],
  ["결정 2건 대기", { lastReport: "끝났습니다." }, null],
  ["1 decision waits: refund mail", { lastReport: "Done." }, "refund mail"],
  ["3 decisions wait: refund mail", { stage: "started", lastReport: "Done." }, "refund mail"],
  [null, { lastReport: "끝났습니다." }, null],
  // It leaves decisions open: their count shows.
  ["안내문 발송 중", { lastReport: TWO }, "결정 2건 대기"],
  ["결정 5건 대기: 쇼피 증빙", { lastReport: TWO }, "결정 2건 대기"],
  // The owner has just written and nothing newer was reported: only a wrong count is corrected.
  ["결정 2건 대기: 보내기", { stage: "started", lastReport: TWO }, "결정 2건 대기: 보내기"],
  ["결정 5건 대기: 보내기", { stage: "started", lastReport: TWO }, "결정 2건 대기"],
  ["안내문 발송 중", { stage: "started", lastReport: TWO }, "안내문 발송 중"],
  // A second agent in the workspace that has not reported yet says nothing about the first one's.
  ["결정 2건 대기: 보내기", { stage: "started", lastReport: null }, "결정 2건 대기: 보내기"],
] satisfies Array<[string | null, Partial<NowLineSource>, string | null]>)(
  "without a new line, %j after %j stays as %j",
  (previous, overrides, kept) => {
    expect(keepNowLine(previous, source(overrides))).toBe(kept);
  },
);
