import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentStorage } from "./agent-storage.js";
import { FileBackedAgentTimelineStore } from "./file-backed-agent-timeline-store.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";

// Daseo delta 161: the durable timeline store kept every committed row of an agent in memory
// until the agent was deleted, so a browser-automation agent's 884 MB of tool output stayed in
// the daemon heap for hours after the agent closed or was unloaded.

const logger = createTestLogger();
const workdirs: string[] = [];

afterEach(() => {
  for (const dir of workdirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createHarness() {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-timeline-release-"));
  workdirs.push(workdir);
  const storage = new AgentStorage(join(workdir, "agents"), logger);
  const durableTimelineStore = new FileBackedAgentTimelineStore(join(workdir, "timelines"));
  const manager = new AgentManager({
    clients: createTestAgentClients(),
    registry: storage,
    durableTimelineStore,
    logger,
  });
  return { workdir, storage, durableTimelineStore, manager };
}

async function createAgentWithRows(harness: ReturnType<typeof createHarness>): Promise<string> {
  const agent = await harness.manager.createAgent(
    { provider: "codex", cwd: harness.workdir },
    undefined,
    { workspaceId: undefined },
  );
  await harness.manager.appendTimelineItem(agent.id, { type: "user_message", text: "hello" });
  await harness.manager.appendTimelineItem(agent.id, {
    type: "assistant_message",
    text: "x".repeat(64 * 1024),
  });
  await harness.manager.flush();
  return agent.id;
}

test("releaseAgent drops the cached rows and the next read loads them from disk", async () => {
  const { durableTimelineStore } = createHarness();
  const agentId = "00000000-0000-4000-8000-000000000161";
  await durableTimelineStore.appendCommitted(agentId, { type: "user_message", text: "one" });
  expect(durableTimelineStore.getCachedAgentCount()).toBe(1);

  const pendingWrite = durableTimelineStore.appendCommitted(agentId, {
    type: "assistant_message",
    text: "two",
  });
  await durableTimelineStore.releaseAgent(agentId);
  await pendingWrite;
  expect(durableTimelineStore.getCachedAgentCount()).toBe(0);

  const rows = await durableTimelineStore.getCommittedRows(agentId);
  expect(rows.map((row) => row.seq)).toEqual([1, 2]);
  const next = await durableTimelineStore.appendCommitted(agentId, {
    type: "user_message",
    text: "three",
  });
  expect(next.seq).toBe(3);
});

test("closing an agent releases its durable timeline rows from memory", async () => {
  const harness = createHarness();
  try {
    const agentId = await createAgentWithRows(harness);
    expect(harness.durableTimelineStore.getCachedAgentCount()).toBe(1);

    await harness.manager.closeAgent(agentId);

    expect(harness.durableTimelineStore.getCachedAgentCount()).toBe(0);
    const rows = await harness.durableTimelineStore.getCommittedRows(agentId);
    expect(rows.map((row) => row.item.type)).toEqual(["user_message", "assistant_message"]);
  } finally {
    await harness.manager.flush().catch(() => undefined);
    await harness.storage.flush().catch(() => undefined);
  }
});

test("unloading an idle agent releases its durable timeline rows from memory", async () => {
  const harness = createHarness();
  try {
    const agentId = await createAgentWithRows(harness);
    expect(harness.durableTimelineStore.getCachedAgentCount()).toBe(1);

    await expect(harness.manager.unloadIdleAgent(agentId, async () => true)).resolves.toBe(true);

    expect(harness.durableTimelineStore.getCachedAgentCount()).toBe(0);
  } finally {
    await harness.manager.flush().catch(() => undefined);
    await harness.storage.flush().catch(() => undefined);
  }
});

test("an unloaded and a closed agent are announced once their rows are released", async () => {
  const harness = createHarness();
  try {
    const unloaded = await createAgentWithRows(harness);
    const closed = await createAgentWithRows(harness);
    const released: Array<{ agentId: string; loaded: boolean; cached: number }> = [];
    harness.manager.onTimelineReleased((agentId) =>
      released.push({
        agentId,
        loaded: harness.manager.getAgent(agentId) !== null,
        cached: harness.durableTimelineStore.getCachedAgentCount(),
      }),
    );

    await harness.manager.unloadIdleAgent(unloaded, async () => true);
    await harness.manager.closeAgent(closed);

    expect(released).toEqual([
      { agentId: unloaded, loaded: false, cached: 1 },
      { agentId: closed, loaded: false, cached: 0 },
    ]);
  } finally {
    await harness.manager.flush().catch(() => undefined);
    await harness.storage.flush().catch(() => undefined);
  }
});

test("a closed agent reopens with its whole timeline seeded from disk", async () => {
  const harness = createHarness();
  try {
    const agentId = await createAgentWithRows(harness);
    const before = harness.manager.fetchTimeline(agentId, { direction: "tail", limit: 0 });
    await harness.manager.closeAgent(agentId);
    await harness.storage.flush();

    await ensureAgentLoaded(agentId, {
      agentManager: harness.manager,
      agentStorage: harness.storage,
      logger,
    });
    const after = harness.manager.fetchTimeline(agentId, { direction: "tail", limit: 0 });

    expect(after.epoch).toBe(before.epoch);
    expect(after.rows.map((row) => [row.seq, row.item.type])).toEqual(
      before.rows.map((row) => [row.seq, row.item.type]),
    );
  } finally {
    await harness.manager.flush().catch(() => undefined);
    await harness.storage.flush().catch(() => undefined);
  }
});

const AGENT_A = "00000000-0000-4000-8000-0000000001a1";
const AGENT_B = "00000000-0000-4000-8000-0000000001b1";

async function writeTimeline(root: string, agentId: string, chars: number): Promise<void> {
  const writer = new FileBackedAgentTimelineStore(root);
  await writer.appendCommitted(agentId, { type: "assistant_message", text: "z".repeat(chars) });
}

function createBoundedStore(options: { maxCachedChars: number; oversizedIdleMs?: number }) {
  const root = mkdtempSync(join(tmpdir(), "timeline-cache-bound-"));
  workdirs.push(root);
  let now = 1_000;
  const store = new FileBackedAgentTimelineStore(root, {
    maxCachedChars: options.maxCachedChars,
    oversizedIdleMs: options.oversizedIdleMs ?? 60_000,
    now: () => now,
  });
  return {
    root,
    store,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("reads of agents that are not loaded share a size budget, least recently used out first", async () => {
  const { root, store } = createBoundedStore({ maxCachedChars: 15_000 });
  await writeTimeline(root, AGENT_A, 10_000);
  await writeTimeline(root, AGENT_B, 10_000);

  await store.getCommittedRows(AGENT_A);
  expect(store.getCacheStats()).toMatchObject({ cachedAgents: 1 });
  await store.getCommittedRows(AGENT_B);

  const stats = store.getCacheStats();
  expect(stats.cachedAgents).toBe(1);
  expect(stats.cachedChars).toBeGreaterThan(10_000);
  expect(stats.cachedChars).toBeLessThanOrEqual(15_000);
  expect((await store.getCommittedRows(AGENT_A)).map((row) => row.seq)).toEqual([1]);
});

test("a retained agent is never evicted, whatever its size", async () => {
  const { root, store } = createBoundedStore({ maxCachedChars: 5_000 });
  const agentC = "00000000-0000-4000-8000-0000000001c1";
  await writeTimeline(root, AGENT_A, 10_000);
  await writeTimeline(root, AGENT_B, 1_000);
  await writeTimeline(root, agentC, 1_000);
  store.retainAgent(AGENT_A);

  await store.getCommittedRows(AGENT_A);
  await store.getCommittedRows(AGENT_B);
  await store.getCommittedRows(agentC);

  // B went to make room; A is over the budget alone but loaded, C was just read.
  expect(store.getCacheStats()).toMatchObject({ cachedAgents: 2, retainedAgents: 1 });
  await store.releaseAgent(AGENT_A);
  expect(store.getCacheStats()).toMatchObject({ cachedAgents: 1, retainedAgents: 0 });
});

test("one timeline over the whole budget stays while paged and goes after it is idle", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { root, store, advance } = createBoundedStore({
      maxCachedChars: 5_000,
      oversizedIdleMs: 60_000,
    });
    await writeTimeline(root, AGENT_A, 10_000);

    await store.fetchCommitted(AGENT_A, { direction: "tail", limit: 1 });
    advance(30_000);
    await store.fetchCommitted(AGENT_A, { direction: "tail", limit: 1 });
    expect(store.getCachedAgentCount()).toBe(1);

    advance(60_000);
    vi.advanceTimersByTime(60_000);
    expect(store.getCachedAgentCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
