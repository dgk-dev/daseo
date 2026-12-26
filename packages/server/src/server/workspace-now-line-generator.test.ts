import { expect, test, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import type { StructuredAgentGenerationWithFallbackOptions } from "./agent/agent-response-loop.js";
import {
  buildNowLinePrompt,
  cleanNowLine,
  excerptReport,
  generateWorkspaceNowLine,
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
