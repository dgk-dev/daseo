import { expect, test } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import {
  buildWorkspaceTitlePrompt,
  cleanGeneratedWorkspaceTitle,
  generateWorkspaceTitle,
  MAX_GENERATED_WORKSPACE_TITLE_CHARS,
} from "./workspace-title-generator.js";

test("cleans quotes, trailing periods, and extra lines from generated titles", () => {
  expect(cleanGeneratedWorkspaceTitle('"Daseo 세션 자동 이름."\nextra')).toBe(
    "Daseo 세션 자동 이름",
  );
  expect(cleanGeneratedWorkspaceTitle("   ")).toBeNull();
  expect(cleanGeneratedWorkspaceTitle("가".repeat(60))).toHaveLength(
    MAX_GENERATED_WORKSPACE_TITLE_CHARS,
  );
  expect(cleanGeneratedWorkspaceTitle("Prompt-Language Session Titles and Replies")).toBe(
    "Prompt-Language Session Titles and",
  );
});

test("the language follows the latest message, not quoted Korean terms", () => {
  const prompt = buildWorkspaceTitlePrompt({
    currentTitle: null,
    recentPrompts: ["Pi update proceed"],
  });
  expect(prompt).toContain("An English message gets an English title");
  expect(prompt).not.toContain("Korean messages get a Korean title");
});

test("the prompt asks for a fresh title without a current one and a keep decision with one", () => {
  const fresh = buildWorkspaceTitlePrompt({
    currentTitle: null,
    recentPrompts: ["세션 이름 고쳐줘"],
  });
  expect(fresh).toContain("There is no title yet");
  expect(fresh).toContain("<message>세션 이름 고쳐줘</message>");

  const retitle = buildWorkspaceTitlePrompt({
    currentTitle: "Daseo 세션 자동 이름",
    recentPrompts: ["세션 이름 고쳐줘", "이제 결제 페이지 버그"],
  });
  expect(retitle).toContain("Current title: Daseo 세션 자동 이름");
  expect(retitle).toContain("When unsure, keep the current title.");
  expect(retitle).toContain("Earlier user messages");
});

test("a project word is asked for only when there are words, and goes in front", async () => {
  const words = [{ word: "월마감", covers: "회계, 급여 확정" }];
  const prompts: string[] = [];
  const generate = (projectWords: typeof words) =>
    generateWorkspaceTitle({
      agentManager: {} as AgentManager,
      cwd: "/repo",
      providerSnapshotManager: { listProviders: async () => [] },
      currentTitle: null,
      recentPrompts: ["급여 확정 화면 고쳐줘"],
      projectWords,
      logger: { info: () => {}, warn: () => {} },
      deps: {
        generateStructuredAgentResponseWithFallback: async <T>(options: { prompt: string }) => {
          prompts.push(options.prompt);
          return { keep: false, title: "급여 확정 화면 수정", projectWord: "월마감" } as T;
        },
      },
    });

  expect(await generate(words)).toEqual({ keep: false, title: "월마감 급여 확정 화면 수정" });
  expect(await generate([])).toEqual({ keep: false, title: "급여 확정 화면 수정" });
  expect(prompts[0]).toContain("월마감: 회계, 급여 확정");
  expect(prompts[1]).not.toContain("projectWord");
});
