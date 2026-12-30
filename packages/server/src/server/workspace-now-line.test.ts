import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PARENT_AGENT_ID_LABEL, SCHEDULE_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { AgentManager, type AgentSubscriber } from "./agent/agent-manager.js";
import type { AgentStreamEvent, AgentTimelineItem } from "./agent/agent-sdk-types.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { WorkspaceNowLine } from "./workspace-now-line.js";
import type { GenerateWorkspaceNowLineOptions } from "./workspace-now-line-generator.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "./workspace-registry.js";

const logger = pino({ level: "silent" });
const WORKSPACE_ID = "workspace-1";
const CREATED_AT = "2026-12-26T00:00:00.000Z";
let directory: string;
let registry: FileBackedWorkspaceRegistry;
let stop: (() => void) | null = null;

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "now-line-"));
  registry = new FileBackedWorkspaceRegistry(path.join(directory, "workspaces.json"), logger);
  await registry.upsert(
    createPersistedWorkspaceRecord({
      workspaceId: WORKSPACE_ID,
      projectId: "project-1",
      cwd: directory,
      kind: "directory",
      displayName: "ddgk",
      title: "매장 안내",
      titleSource: "auto",
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }),
  );
});
afterEach(() => {
  stop?.();
  stop = null;
  rmSync(directory, { recursive: true, force: true });
});

interface Generation {
  options: GenerateWorkspaceNowLineOptions;
  answer(line: string | null): void;
  fail(): void;
}

/** One top-level agent whose stream the test writes, and generations the test answers. */
function createHarness(options: { labels?: Record<string, string>; internal?: boolean } = {}) {
  const generations: Generation[] = [];
  const timeline: AgentTimelineItem[] = [];
  let subscriber: AgentSubscriber = () => {};
  const agentManager = {
    subscribe: (callback: AgentSubscriber) => {
      subscriber = callback;
      return () => {};
    },
    getAgent: (id: string) => ({
      id,
      workspaceId: WORKSPACE_ID,
      labels: options.labels ?? {},
      internal: options.internal ?? false,
    }),
    getTimeline: () => [...timeline],
  } as unknown as AgentManager;
  stop = new WorkspaceNowLine({
    agentManager,
    workspaceRegistry: registry,
    providerSnapshotManager: {} as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    logger,
    generationTimeoutMs: 200,
    generateNowLine: (generationOptions) =>
      new Promise((resolve, reject) => {
        generations.push({
          options: generationOptions,
          answer: resolve,
          fail: () => reject(new Error("no model")),
        });
      }),
  }).start();
  const emit = (event: AgentStreamEvent) =>
    subscriber({ type: "agent_stream", agentId: "agent-1", event });
  const add = (item: AgentTimelineItem) => {
    timeline.push(item);
    emit({ type: "timeline", provider: "pi", item });
  };
  return {
    generations,
    prompt: (text: string, origin?: "system") =>
      add({ type: "user_message", text, ...(origin ? { origin } : {}) }),
    say: (text: string) => add({ type: "assistant_message", text }),
    finish: () => emit({ type: "turn_completed", provider: "pi" }),
    generation: async (index: number) => {
      await vi.waitFor(() => expect(generations.length).toBeGreaterThan(index));
      return generations[index]!;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const record = async () => (await registry.get(WORKSPACE_ID))!;
const expectLine = (line: string | null) =>
  vi.waitFor(async () => expect((await record()).nowLine).toBe(line));

test("a finished turn and a later prompt each write the line; the name stays", async () => {
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  await settle();
  // The name was made from this prompt; a line would say it twice.
  expect(harness.generations).toHaveLength(0);

  harness.say("초안을 썼습니다.\n\n## 결정사항\n1. 보낼까요?");
  harness.finish();
  const finished = await harness.generation(0);
  expect(finished.options).toMatchObject({
    name: "매장 안내",
    source: { stage: "finished", recentPrompts: ["안내문 써줘"], scheduled: false },
  });
  expect(finished.options.source.lastReport).toContain("보낼까요?");
  finished.answer("초안 승인 대기");
  await expectLine("초안 승인 대기");

  harness.prompt("권장대로");
  const started = await harness.generation(1);
  expect(started.options.source).toMatchObject({
    stage: "started",
    recentPrompts: ["안내문 써줘", "권장대로"],
  });
  expect(started.options.source.lastReport).toContain("보낼까요?");
  // While the new line is written the old one may stay.
  expect((await record()).nowLine).toBe("초안 승인 대기");
  started.answer("안내문 발송 중");
  await expectLine("안내문 발송 중");
  expect((await record()).title).toBe("매장 안내");
});

test("an older answer that comes late is dropped, and only the newest trigger waits", async () => {
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  harness.say("썼습니다.");
  harness.prompt("이제 배포해줘");
  const older = await harness.generation(0);
  harness.prompt("아니 잠깐");
  harness.prompt("보류하고 로그부터 봐줘");
  await settle();
  expect(harness.generations).toHaveLength(1);
  older.answer("배포 중");
  const newest = await harness.generation(1);
  expect((await record()).nowLine).toBeNull();
  expect(newest.options.source.recentPrompts.at(-1)).toBe("보류하고 로그부터 봐줘");
  newest.answer("로그 확인 중");
  await expectLine("로그 확인 중");
  expect(harness.generations).toHaveLength(2);
});

describe.each(["fail", "empty", "hang"] as const)("a generation that %ss", (how) => {
  const settleGeneration = async (generation: Generation) => {
    if (how === "fail") generation.fail();
    if (how === "empty") generation.answer(null);
    // Past the harness's generation timeout.
    if (how === "hang") await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
  };
  const startFrom = async (nowLine: string) => {
    await registry.update(WORKSPACE_ID, (workspace) => ({ ...workspace, nowLine }));
    return createHarness();
  };

  test("keeps the line that is there", async () => {
    const harness = await startFrom("초안 승인 대기");
    harness.prompt("이제 배포해줘");
    const generation = await harness.generation(0);
    await settleGeneration(generation);
    expect((await record()).nowLine).toBe("초안 승인 대기");
    // A hung one that answers after all changes nothing, and the next trigger is served.
    generation.answer("배포 중");
    await settle();
    expect((await record()).nowLine).toBe("초안 승인 대기");
    harness.say("배포했습니다.");
    harness.finish();
    (await harness.generation(1)).answer("배포 완료");
    await expectLine("배포 완료");
  });

  test("drops decisions the newest report no longer has", async () => {
    const harness = await startFrom("결정 2건 대기: 안내문 발송");
    harness.say("보냈습니다.");
    harness.finish();
    await settleGeneration(await harness.generation(0));
    expect((await record()).nowLine).toBe("안내문 발송");
  });

  test("shows how many decisions the newest report has", async () => {
    const harness = await startFrom("초안 작성 중");
    harness.say("썼습니다.\n\n## 결정사항\n1. 보낼까요?\n2. 닫을까요?");
    harness.finish();
    await settleGeneration(await harness.generation(0));
    expect((await record()).nowLine).toBe("결정 2건 대기");
  });
});

test("wakes, commands, wait-noted replies and silent turns write nothing", async () => {
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  harness.say("썼습니다.");
  harness.prompt(
    "<paseo-system>\nwait_for: command w1 exited pending=0\n</paseo-system>",
    "system",
  );
  harness.prompt("wait_for: command w1 exited pending=0");
  harness.prompt("/compact 최근 것 위주로");
  harness.prompt("/model");
  harness.say("[wait noted]");
  harness.finish();
  harness.prompt("<paseo-system>\nwake\n</paseo-system>", "system");
  harness.finish();
  await settle();
  expect(harness.generations).toHaveLength(0);
});

test("a report after a background wake counts, from the owner's own prompts", async () => {
  const harness = createHarness();
  harness.prompt("배포해줘");
  harness.prompt(
    "<paseo-system>\nwait_for: command w1 exited pending=0\n</paseo-system>",
    "system",
  );
  harness.say("배포가 끝났습니다.");
  harness.finish();
  const generation = await harness.generation(0);
  expect(generation.options.source).toMatchObject({
    recentPrompts: ["배포해줘"],
    lastReport: "배포가 끝났습니다.",
  });
});

test.each([
  ["a subagent", { labels: { [PARENT_AGENT_ID_LABEL]: "agent-0" } }],
  ["an internal agent", { internal: true }],
])("%s writes nothing", async (_who, options) => {
  const harness = createHarness(options);
  harness.prompt("조사해줘");
  harness.say("끝났습니다.");
  harness.finish();
  await settle();
  expect(harness.generations).toHaveLength(0);
});

test("a scheduled run is marked, so its line is Korean", async () => {
  const harness = createHarness({ labels: { [SCHEDULE_ID_LABEL]: "schedule-1" } });
  harness.prompt("Check the deploy.");
  harness.say("Checked.");
  harness.finish();
  expect((await harness.generation(0)).options.source.scheduled).toBe(true);
});

test("an untitled workspace has no line", async () => {
  await registry.update(WORKSPACE_ID, (workspace) => ({ ...workspace, title: null }));
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  harness.say("썼습니다.");
  harness.finish();
  await settle();
  expect(harness.generations).toHaveLength(0);
  expect((await record()).nowLine).toBeNull();
});

test("an archived workspace gets no generation, and one in flight is dropped", async () => {
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  harness.say("썼습니다.");
  harness.finish();
  const generation = await harness.generation(0);
  await registry.archive(WORKSPACE_ID, "2026-12-26T01:00:00.000Z");
  generation.answer("초안 완료");
  harness.finish();
  await settle();
  expect(harness.generations).toHaveLength(1);
  expect(await record()).toMatchObject({ nowLine: null, archivedAt: "2026-12-26T01:00:00.000Z" });
});

test("stopping keeps the line that is there", async () => {
  await registry.update(WORKSPACE_ID, (workspace) => ({ ...workspace, nowLine: "초안 승인 대기" }));
  const harness = createHarness();
  harness.prompt("이제 배포해줘");
  const generation = await harness.generation(0);
  stop?.();
  generation.fail();
  await settle();
  expect((await record()).nowLine).toBe("초안 승인 대기");
});

test("only the line changes in the record, once per change, and it is on disk", async () => {
  const before = await record();
  const mutations: string[] = [];
  registry.subscribeToMutations((mutation) => void mutations.push(mutation.kind));
  const harness = createHarness();
  harness.prompt("안내문 써줘");
  harness.say("썼습니다.");
  harness.finish();
  (await harness.generation(0)).answer("초안 완료");
  await expectLine("초안 완료");
  harness.finish();
  (await harness.generation(1)).answer("초안 완료");
  await settle();
  // `updatedAt` is what a new line must not touch: it is not activity.
  expect(await record()).toEqual({ ...before, nowLine: "초안 완료" });
  expect(mutations).toEqual(["upsert"]);
  const [stored] = JSON.parse(readFileSync(path.join(directory, "workspaces.json"), "utf8"));
  expect(stored.nowLine).toBe("초안 완료");
});

test("a real agent's prompts and turns reach it", async () => {
  const manager = new AgentManager({ clients: createTestAgentClients(), logger });
  const sources: GenerateWorkspaceNowLineOptions["source"][] = [];
  stop = new WorkspaceNowLine({
    agentManager: manager,
    workspaceRegistry: registry,
    providerSnapshotManager: {} as ProviderSnapshotManager,
    readDaemonConfig: () => ({}),
    logger,
    generateNowLine: async ({ source }) => {
      sources.push(source);
      return `${source.stage} ${sources.length}`;
    },
  }).start();
  const agent = await manager.createAgent({ provider: "codex", cwd: directory }, undefined, {
    workspaceId: WORKSPACE_ID,
  });
  const run = async (text: string, clientMessageId: string) => {
    for await (const _event of manager.streamAgent(agent.id, text, { clientMessageId })) {
      // Drain the turn.
    }
  };
  await run("Say hello", "m1");
  await vi.waitFor(() => expect(sources).toHaveLength(1));
  expect(sources[0]).toMatchObject({ stage: "finished", recentPrompts: ["Say hello"] });
  await expectLine("finished 1");
  await run("Say it again", "m2");
  await vi.waitFor(() =>
    expect(sources.at(-1)?.recentPrompts).toEqual(["Say hello", "Say it again"]),
  );
  await vi.waitFor(() => expect(sources.at(-1)?.stage).toBe("finished"));
  await manager.closeAgent(agent.id);
});
