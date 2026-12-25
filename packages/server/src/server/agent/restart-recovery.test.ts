import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  formatRecoveryNotice,
  RECOVERY_COOLDOWN_MS,
  RESTART_RECOVERY_FILE,
  RestartRecoveryJournal,
} from "./restart-recovery.js";
import { deliverRecoveryNotice, runRestartRecovery } from "./restart-recovery-runner.js";
import { ARCHIVE_ON_FINISH_LABEL, setFinishWatcherJournal } from "./agent-prompt.js";

const logger = pino({ level: "silent" });

function home(): string {
  return mkdtempSync(path.join(tmpdir(), "restart-recovery-"));
}

function waitState(
  agentId: string,
  overrides: Partial<{ pending: number; running: boolean; closed: boolean }> = {},
) {
  return {
    agentId,
    pendingBackgroundWaits: overrides.pending ?? 0,
    backgroundWaitLabels: overrides.pending ? ["web build"] : [],
    running: overrides.running ?? false,
    closed: overrides.closed ?? false,
  };
}

describe("RestartRecoveryJournal", () => {
  test("freeze writes what a shutdown kills and ignores the closes that follow", async () => {
    const paseoHome = home();
    const journal = new RestartRecoveryJournal({ paseoHome, logger });
    journal.addWatcher("child", "parent", true);
    journal.freeze([
      waitState("a", { pending: 1 }),
      waitState("b", { running: true }),
      waitState("c"),
    ]);
    // closeAllAgents runs after freeze: these must not erase the entries.
    journal.noteAgentState(waitState("a", { closed: true }));
    journal.removeWatcher("child", "parent");

    const written = JSON.parse(readFileSync(path.join(paseoHome, RESTART_RECOVERY_FILE), "utf8"));
    expect(written.agents.a.waits).toEqual({ pending: 1, labels: ["web build"] });
    expect(written.agents.b.running).toBe(true);
    expect(written.agents.c).toBeUndefined();
    expect(written.watchers.child).toMatchObject({
      callerAgentId: "parent",
      requireParentOwnership: true,
    });
  });

  test("a settled or purposely closed agent leaves the live journal", async () => {
    const paseoHome = home();
    const journal = new RestartRecoveryJournal({ paseoHome, logger });
    journal.noteAgentState(waitState("a", { pending: 2 }));
    journal.noteAgentState(waitState("b", { running: true }));
    journal.noteAgentState(waitState("a"));
    journal.noteAgentState(waitState("b", { closed: true }));
    await journal.flush();
    const written = JSON.parse(readFileSync(path.join(paseoHome, RESTART_RECOVERY_FILE), "utf8"));
    expect(written.agents).toEqual({});
  });

  test("takePrevious keeps the cooldown stamps, and on disk what it still has to recover", async () => {
    const paseoHome = home();
    const now = new Date("2026-10-18T12:00:00Z");
    writeFileSync(
      path.join(paseoHome, RESTART_RECOVERY_FILE),
      JSON.stringify({
        version: 1,
        writtenAt: now.toISOString(),
        agents: { a: { waits: { pending: 1, labels: [] }, updatedAt: now.toISOString() } },
        watchers: {},
        recoveredAt: { a: new Date(now.getTime() - 60_000).toISOString() },
      }),
    );
    const journal = new RestartRecoveryJournal({ paseoHome, logger, now: () => now });
    const previous = await journal.takePrevious();
    expect(previous?.agents.a?.waits?.pending).toBe(1);
    const file = path.join(paseoHome, RESTART_RECOVERY_FILE);
    const onDisk = () => JSON.parse(readFileSync(file, "utf8"));
    expect(existsSync(`${file}.processed`)).toBe(true);
    expect(onDisk()).toMatchObject({ agents: {}, unhandled: { agents: { a: {} } } });
    journal.settlePrevious("agents", "a");
    await journal.flush();
    expect(onDisk().unhandled.agents).toEqual({});
    journal.settleAllPrevious();
    await journal.flush();
    expect(onDisk().unhandled).toBeUndefined();
    // Recovered one minute ago: still inside the cooldown.
    expect(journal.claimRecovery("a")).toBe(false);
    expect(journal.claimRecovery("b")).toBe(true);
    expect(journal.claimRecovery("b")).toBe(false);
  });

  test("a watcher's state is updated in place and keeps its first creation time (delta 106)", async () => {
    const paseoHome = home();
    let now = new Date("2026-11-14T01:00:00Z");
    const journal = new RestartRecoveryJournal({ paseoHome, logger, now: () => now });
    journal.addWatcher("child", "parent", true, { finishOwed: true, lastReportHash: null });
    now = new Date("2026-11-14T02:00:00Z");
    journal.addWatcher("child", "parent", true, { finishOwed: false, lastReportHash: "abc" });
    await journal.flush();
    const written = JSON.parse(readFileSync(path.join(paseoHome, RESTART_RECOVERY_FILE), "utf8"));
    expect(written.watchers.child).toEqual({
      callerAgentId: "parent",
      requireParentOwnership: true,
      createdAt: "2026-11-14T01:00:00.000Z",
      finishOwed: false,
      lastReportHash: "abc",
    });
  });

  test("the cooldown expires", () => {
    let clock = new Date("2026-10-18T12:00:00Z");
    const journal = new RestartRecoveryJournal({ paseoHome: home(), logger, now: () => clock });
    expect(journal.claimRecovery("a")).toBe(true);
    clock = new Date(clock.getTime() + RECOVERY_COOLDOWN_MS + 1);
    expect(journal.claimRecovery("a")).toBe(true);
  });
});

describe("formatRecoveryNotice", () => {
  test("names the cause, the lost waits, and asks to verify before re-running", () => {
    const text = formatRecoveryNotice({
      agentId: "a",
      cause: "daemon_restart",
      lostWaits: { pending: 2, labels: ["web build", ""] },
      turnInterrupted: true,
      at: new Date("2026-10-18T02:14:30Z"),
    });
    expect(text).toContain("Daseo restarted at 2026-10-18 11:14 KST");
    expect(text).toContain("Your turn was running and was cut off");
    expect(text).toContain(
      '2 background wait(s) you registered with wait_for were stopped and will never wake you: "web build"',
    );
    expect(text).toContain("before re-running anything");
    expect(text).toContain("[wait noted]");
  });
});

describe("runRestartRecovery", () => {
  function fakes(records: Record<string, Record<string, unknown>>) {
    const prompts: Array<{ agentId: string; prompt: string }> = [];
    const agents = new Map<string, Record<string, unknown>>();
    const agentStorage = {
      get: async (id: string) => (records[id] ? { id, labels: {}, ...records[id] } : null),
    };
    const agentManager = {
      waitForAgentClose: async () => undefined,
      getAgent: (id: string) => agents.get(id),
      getLastAssistantMessage: async () => "done",
      subscribe: () => () => undefined,
    };
    return { prompts, agentStorage, agentManager };
  }

  test("a stale journal wakes nobody", async () => {
    const { agentStorage, agentManager } = fakes({ a: {} });
    const now = new Date("2026-10-18T12:00:00Z");
    const result = await runRestartRecovery({
      journal: new RestartRecoveryJournal({ paseoHome: home(), logger }),
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      now: () => now,
      previous: {
        version: 1,
        writtenAt: new Date(now.getTime() - 13 * 60 * 60_000).toISOString(),
        agents: { a: { waits: { pending: 1, labels: [] }, updatedAt: now.toISOString() } },
        watchers: {},
        recoveredAt: {},
      },
    });
    expect(result).toMatchObject({ skippedStale: true, notified: [] });
  });

  test("archived agents and archived callers are skipped", async () => {
    const { agentStorage, agentManager } = fakes({
      gone: { archivedAt: "2026-10-18T00:00:00Z" },
      child: {},
      parent: { archivedAt: "2026-10-18T00:00:00Z" },
    });
    const now = new Date("2026-10-18T12:00:00Z");
    const result = await runRestartRecovery({
      journal: new RestartRecoveryJournal({ paseoHome: home(), logger }),
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      now: () => now,
      previous: {
        version: 1,
        writtenAt: now.toISOString(),
        agents: { gone: { waits: { pending: 1, labels: [] }, updatedAt: now.toISOString() } },
        watchers: {
          child: {
            callerAgentId: "parent",
            requireParentOwnership: true,
            createdAt: now.toISOString(),
          },
        },
        recoveredAt: {},
      },
    });
    expect(result).toMatchObject({ notified: [], rearmed: [], delivered: [] });
  });

  test("a continuing watch with nothing owed is re-armed without loading its child or prompting anyone (delta 106)", async () => {
    const { agentStorage, agentManager, prompts } = fakes({
      child: { labels: { "paseo.parent-agent-id": "parent" } },
      parent: {},
    });
    const now = new Date("2026-11-14T12:00:00Z");
    const result = await runRestartRecovery({
      journal: new RestartRecoveryJournal({ paseoHome: home(), logger }),
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      now: () => now,
      previous: {
        version: 1,
        writtenAt: now.toISOString(),
        agents: {},
        watchers: {
          child: {
            callerAgentId: "parent",
            requireParentOwnership: true,
            createdAt: now.toISOString(),
            finishOwed: false,
            lastReportHash: "abc",
          },
        },
        recoveredAt: {},
      },
    });
    // The fake manager cannot load an agent: a load attempt would have made this "skipped".
    expect(result).toMatchObject({ notified: [], rearmed: ["child"], delivered: [] });
    expect(prompts).toEqual([]);
  });
});

describe("held finish notices across a restart (delta 131)", () => {
  type Listener = (event: unknown) => void;

  /** A lead and research workers under a fake manager that records prompts and archives. */
  function fanOutFakes(workers: Record<string, { running: boolean; message: string }>) {
    const prompts: Array<{ agentId: string; prompt: string }> = [];
    const listeners = new Set<{ agentId: string | null; callback: Listener }>();
    const archiveLabel = { [ARCHIVE_ON_FINISH_LABEL]: "true" };
    const agents = new Map<string, Record<string, unknown>>();
    agents.set("lead", {
      id: "lead",
      lifecycle: "idle",
      labels: {},
      pendingPermissions: new Map(),
    });
    for (const [id, worker] of Object.entries(workers)) {
      agents.set(id, {
        id,
        lifecycle: worker.running ? "running" : "idle",
        labels: archiveLabel,
        pendingPermissions: new Map(),
        pendingBackgroundWaits: 0,
      });
    }
    const agentStorage = {
      get: async (id: string) => {
        if (id === "lead") return { id, title: "Lead", labels: {}, archivedAt: null };
        if (!workers[id]) return null;
        return {
          id,
          title: id,
          labels: { ...archiveLabel, "paseo.parent-agent-id": "lead" },
          archivedAt: null,
        };
      },
    };
    function startRun(agentId: string, prompt: string) {
      prompts.push({ agentId, prompt });
      return (async function* noop() {})();
    }
    const agentManager = {
      waitForAgentClose: async () => undefined,
      getAgent: (id: string) => agents.get(id),
      getLastAssistantMessage: async (id: string) => workers[id]?.message ?? null,
      subscribe: (callback: Listener, options?: { agentId?: string }) => {
        const listener = { agentId: options?.agentId ?? null, callback };
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      tryRunOutOfBand: () => false,
      trySteerAgentRun: async () => false,
      hasInFlightRun: () => false,
      streamAgent: startRun,
      replaceAgentRun: async (agentId: string, prompt: string) => startRun(agentId, prompt),
      clearAgentAttention: async () => undefined,
      archiveAgent: async () => ({ archivedAt: "2026-11-19T00:00:00.000Z" }),
    };
    const promptsTo = (agentId: string) => prompts.filter((prompt) => prompt.agentId === agentId);
    function finish(id: string): void {
      const agent = agents.get(id)!;
      agent.lifecycle = "idle";
      for (const listener of listeners) {
        if (listener.agentId === null || listener.agentId === id) {
          listener.callback({ type: "agent_state", agent });
        }
      }
    }
    return { prompts, promptsTo, agentStorage, agentManager, finish };
  }

  async function journalHolding(paseoHome: string, now: Date) {
    const journal = new RestartRecoveryJournal({ paseoHome, logger, now: () => now });
    journal.holdFinishNotice("lead", {
      childAgentId: "worker-1",
      title: "worker-1",
      message: "Report one",
      heldAt: now.toISOString(),
    });
    journal.freeze([]);
    const next = new RestartRecoveryJournal({ paseoHome, logger, now: () => now });
    return { previous: await next.takePrevious(), next };
  }

  test("a notice held at shutdown reaches the lead after the start, with its report", async () => {
    const now = new Date();
    const { previous, next } = await journalHolding(home(), now);
    expect(previous?.heldFinishNotices?.lead).toHaveLength(1);
    const { prompts, agentStorage, agentManager } = fanOutFakes({});
    setFinishWatcherJournal(next);
    try {
      const result = await runRestartRecovery({
        journal: next,
        agentManager: agentManager as never,
        agentStorage: agentStorage as never,
        logger,
        now: () => now,
        previous,
      });
      expect(result.heldRestored).toEqual(["lead"]);
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      expect(prompts[0]!.agentId).toBe("lead");
      expect(prompts[0]!.prompt).toContain("Agent worker-1 (worker-1) finished.");
      expect(prompts[0]!.prompt).toContain("<agent-response>\nReport one\n</agent-response>");
    } finally {
      setFinishWatcherJournal(null);
    }
  });

  test("a held notice waits after the start for a sibling the restart interrupted, then both arrive together", async () => {
    const now = new Date();
    const paseoHome = home();
    const { previous, next } = await journalHolding(paseoHome, now);
    previous!.agents["worker-2"] = { running: true, updatedAt: now.toISOString() };
    previous!.watchers["worker-2"] = {
      callerAgentId: "lead",
      requireParentOwnership: true,
      createdAt: now.toISOString(),
      finishOwed: true,
      lastReportHash: null,
    };
    const { prompts, promptsTo, agentStorage, agentManager, finish } = fanOutFakes({
      "worker-2": { running: true, message: "Report two" },
    });
    setFinishWatcherJournal(next);
    try {
      const result = await runRestartRecovery({
        journal: next,
        agentManager: agentManager as never,
        agentStorage: agentStorage as never,
        logger,
        now: () => now,
        previous,
      });
      expect(result).toMatchObject({ rearmed: ["worker-2"], heldRestored: ["lead"] });
      await new Promise((resolve) => setTimeout(resolve, 20));
      // Only worker-2's own recovery notice went out; the lead still waits.
      expect(prompts.map((prompt) => prompt.agentId)).toEqual(["worker-2"]);
      // The new journal keeps the held notice for another restart.
      await next.flush();
      const onDisk = JSON.parse(readFileSync(next.filePath, "utf8"));
      expect(onDisk.heldFinishNotices.lead).toHaveLength(1);

      finish("worker-2");
      await vi.waitFor(() => expect(promptsTo("lead")).toHaveLength(1));
      const notice = prompts.find((prompt) => prompt.agentId === "lead")!.prompt;
      expect(notice).toContain("2 of your sub-agents created with archiveOnFinish finished.");
      expect(notice.indexOf("Report one")).toBeLessThan(notice.indexOf("Report two"));
      await next.flush();
      expect(JSON.parse(readFileSync(next.filePath, "utf8")).heldFinishNotices).toEqual({});
    } finally {
      setFinishWatcherJournal(null);
    }
  });
});

describe("recovery notices inside the cooldown are deferred, not dropped (delta 153)", () => {
  type Listener = (event: unknown) => void;
  const T0 = new Date("2026-12-02T02:50:00Z");
  const MINUTE = 60_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function fakes() {
    const prompts: Array<{ agentId: string; prompt: string }> = [];
    const archived = new Set<string>();
    const listeners = new Set<{ agentId: string | null; callback: Listener }>();
    const agents = new Map<string, Record<string, unknown>>();
    agents.set("a", { id: "a", lifecycle: "idle", labels: {}, pendingPermissions: new Map() });
    const agentStorage = {
      get: async (id: string) =>
        id === "a"
          ? { id, title: "A", labels: {}, archivedAt: archived.has(id) ? T0.toISOString() : null }
          : null,
    };
    function startRun(agentId: string, prompt: string) {
      prompts.push({ agentId, prompt });
      return (async function* noop() {})();
    }
    const agentManager = {
      waitForAgentClose: async () => undefined,
      getAgent: (id: string) => agents.get(id),
      getLastAssistantMessage: async () => null,
      subscribe: (callback: Listener, options?: { agentId?: string }) => {
        const listener = { agentId: options?.agentId ?? null, callback };
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      tryRunOutOfBand: () => false,
      trySteerAgentRun: async () => false,
      hasInFlightRun: () => false,
      streamAgent: startRun,
      replaceAgentRun: async (agentId: string, prompt: string) => startRun(agentId, prompt),
      clearAgentAttention: async () => undefined,
    };
    function setLifecycle(lifecycle: string): void {
      const agent = agents.get("a")!;
      agent.lifecycle = lifecycle;
      for (const listener of listeners) listener.callback({ type: "agent_state", agent });
    }
    return { prompts, archived, agentStorage, agentManager, setLifecycle };
  }

  /** A start that loses `a`'s wait, `minutes` after `a` got a notice at T0. */
  async function restartAfter(paseoHome: string, minutes: number, labels: string[]) {
    const first = new RestartRecoveryJournal({ paseoHome, logger, now: () => new Date() });
    await first.takePrevious();
    if (minutes === 0) expect(first.claimRecovery("a")).toBe(true);
    vi.setSystemTime(new Date(T0.getTime() + minutes * MINUTE));
    first.noteAgentState({
      ...waitState("a", { pending: labels.length }),
      backgroundWaitLabels: labels,
    });
    first.freeze([]);
    const next = new RestartRecoveryJournal({ paseoHome, logger, now: () => new Date() });
    return { previous: await next.takePrevious(), next };
  }

  async function settle(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  }

  test("a second restart 3 minutes after a notice delivers its notice when the cooldown ends", async () => {
    const paseoHome = home();
    const { prompts, agentStorage, agentManager } = fakes();
    // T0: the first restart's notice went out.
    const { next: afterFirst } = await restartAfter(paseoHome, 0, []);
    afterFirst.freeze([]);
    // T0 + 3 min: the second restart kills the wait "web build".
    const { previous, next } = await restartAfter(paseoHome, 3, ["web build"]);
    const deps = {
      journal: next,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
    };
    const result = await runRestartRecovery({ ...deps, previous, now: () => new Date() });
    expect(result.notified).toEqual([]);
    expect(prompts).toEqual([]);
    expect(next.deferredAgentIds()).toEqual(["a"]);

    await settle(7 * MINUTE - 1_000);
    expect(prompts).toEqual([]);
    await settle(1_000);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).toContain(
      '1 background wait(s) you registered with wait_for were stopped and will never wake you: "web build"',
    );
    expect(next.deferredAgentIds()).toEqual([]);
    // Still one automatic notice per cooldown window.
    expect(next.cooldownRemainingMs("a")).toBe(10 * MINUTE);
  });

  test("a deferred notice survives a third start and is delivered once its cooldown has passed", async () => {
    const paseoHome = home();
    const { prompts, agentStorage, agentManager } = fakes();
    const { next: afterFirst } = await restartAfter(paseoHome, 0, []);
    afterFirst.freeze([]);
    const second = await restartAfter(paseoHome, 3, ["web build"]);
    await runRestartRecovery({
      journal: second.next,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      previous: second.previous,
      now: () => new Date(),
    });
    expect(second.next.deferredAgentIds()).toEqual(["a"]);
    // T0 + 5 min: a third restart before the cooldown ends; the agent is idle, nothing new lost.
    vi.setSystemTime(new Date(T0.getTime() + 5 * MINUTE));
    second.next.freeze([]);
    const third = new RestartRecoveryJournal({ paseoHome, logger, now: () => new Date() });
    const previous = await third.takePrevious();
    expect(previous?.deferredNotices?.a?.lostWaits).toEqual({ pending: 1, labels: ["web build"] });

    vi.setSystemTime(new Date(T0.getTime() + 11 * MINUTE));
    const result = await runRestartRecovery({
      journal: third,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      previous,
      now: () => new Date(),
    });
    expect(result.notified).toEqual(["a"]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).toContain('"web build"');
    await third.flush();
    expect(JSON.parse(readFileSync(third.filePath, "utf8")).deferredNotices).toEqual({});
  });

  test("a second restart before the recovery ran loses neither restart's notices", async () => {
    const paseoHome = home();
    const { prompts, agentStorage, agentManager } = fakes();
    const start = () => new RestartRecoveryJournal({ paseoHome, logger, now: () => new Date() });
    const lose = (journal: RestartRecoveryJournal, label: string) =>
      journal.noteAgentState({ ...waitState("a", { pending: 1 }), backgroundWaitLabels: [label] });

    const first = start();
    lose(first, "web build");
    first.addWatcher("child", "a", true);
    first.holdFinishNotice("a", {
      childAgentId: "worker",
      title: "worker",
      message: "Report",
      heldAt: T0.toISOString(),
    });
    first.freeze([]);

    // Killed 2 s after the start: no shutdown code ran, and `a` was reported idle in between.
    const second = start();
    await second.takePrevious();
    second.noteAgentState(waitState("a"));
    await vi.advanceTimersByTimeAsync(2_000);

    const third = start();
    const previous = await third.takePrevious();
    expect(previous?.agents.a?.waits).toEqual({ pending: 1, labels: ["web build"] });
    expect(Object.keys(previous?.watchers ?? {})).toEqual(["child"]);
    expect(previous?.heldFinishNotices?.a).toHaveLength(1);

    // This one is shut down in order, and had lost another wait meanwhile.
    lose(third, "deploy");
    third.freeze([]);
    const fourth = start();
    const merged = await fourth.takePrevious();
    expect(merged?.agents.a?.waits).toEqual({ pending: 2, labels: ["web build", "deploy"] });
    expect(merged?.heldFinishNotices?.a).toHaveLength(1);

    const result = await runRestartRecovery({
      journal: fourth,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
      previous: { ...merged!, heldFinishNotices: {} },
      now: () => new Date(),
    });
    expect(result.notified).toEqual(["a"]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).toContain('"web build", "deploy"');

    // Recovered: the next restart has nothing left of it.
    fourth.freeze([]);
    const fifth = await start().takePrevious();
    expect(fifth?.agents).toEqual({});
    expect(fifth?.watchers).toEqual({});
  });

  test("what an unfinished recovery left is dropped once it is stale", async () => {
    const paseoHome = home();
    const start = () => new RestartRecoveryJournal({ paseoHome, logger, now: () => new Date() });
    const first = start();
    first.noteAgentState(waitState("a", { pending: 1 }));
    first.freeze([]);
    const second = start();
    await second.takePrevious();
    vi.setSystemTime(new Date(T0.getTime() + 13 * 60 * MINUTE));
    second.freeze([]);
    expect((await start().takePrevious())?.agents).toEqual({});
  });

  test("notices deferred for the same agent merge into one", async () => {
    const { prompts, agentStorage, agentManager } = fakes();
    const journal = new RestartRecoveryJournal({
      paseoHome: home(),
      logger,
      now: () => new Date(),
    });
    expect(journal.claimRecovery("a")).toBe(true);
    const deps = {
      journal,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
    };
    vi.setSystemTime(new Date(T0.getTime() + 2 * MINUTE));
    await deliverRecoveryNotice(deps, {
      agentId: "a",
      cause: "daemon_restart",
      lostWaits: { pending: 1, labels: ["web build"] },
      at: new Date(),
    });
    vi.setSystemTime(new Date(T0.getTime() + 4 * MINUTE));
    await deliverRecoveryNotice(deps, {
      agentId: "a",
      cause: "pi_exit",
      lostWaits: { pending: 1, labels: ["deploy"] },
      turnInterrupted: true,
      at: new Date(),
    });
    expect(prompts).toEqual([]);

    await settle(6 * MINUTE);
    expect(prompts).toHaveLength(1);
    const prompt = prompts[0]!.prompt;
    expect(prompt).toContain("Daseo restarted at 2026-12-02 11:52 KST");
    expect(prompt).toContain("Your turn was running and was cut off");
    expect(prompt).toContain(
      '2 background wait(s) you registered with wait_for were stopped and will never wake you: "web build", "deploy"',
    );
  });

  test("an agent archived during the cooldown gets nothing and owes nothing", async () => {
    const { prompts, archived, agentStorage, agentManager } = fakes();
    const journal = new RestartRecoveryJournal({
      paseoHome: home(),
      logger,
      now: () => new Date(),
    });
    expect(journal.claimRecovery("a")).toBe(true);
    const deps = {
      journal,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
    };
    vi.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
    await deliverRecoveryNotice(deps, {
      agentId: "a",
      cause: "daemon_restart",
      lostWaits: { pending: 1, labels: ["web build"] },
      at: new Date(),
    });
    archived.add("a");
    await settle(7 * MINUTE);
    expect(prompts).toEqual([]);
    expect(journal.deferredAgentIds()).toEqual([]);
  });

  test("an agent someone prompted meanwhile gets its lost waits once that turn ends", async () => {
    const { prompts, agentStorage, agentManager, setLifecycle } = fakes();
    const journal = new RestartRecoveryJournal({
      paseoHome: home(),
      logger,
      now: () => new Date(),
    });
    expect(journal.claimRecovery("a")).toBe(true);
    const deps = {
      journal,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
    };
    vi.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
    await deliverRecoveryNotice(deps, {
      agentId: "a",
      cause: "daemon_restart",
      lostWaits: { pending: 1, labels: ["web build"] },
      at: new Date(),
    });
    setLifecycle("running");
    await settle(7 * MINUTE);
    expect(prompts).toEqual([]);
    expect(journal.deferredAgentIds()).toEqual(["a"]);

    setLifecycle("idle");
    await settle(0);
    expect(prompts).toHaveLength(1);
    expect(journal.deferredAgentIds()).toEqual([]);
  });

  test("an agent someone prompted meanwhile, with no lost waits, owes nothing", async () => {
    const { prompts, agentStorage, agentManager, setLifecycle } = fakes();
    const journal = new RestartRecoveryJournal({
      paseoHome: home(),
      logger,
      now: () => new Date(),
    });
    expect(journal.claimRecovery("a")).toBe(true);
    const deps = {
      journal,
      agentManager: agentManager as never,
      agentStorage: agentStorage as never,
      logger,
    };
    vi.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
    await deliverRecoveryNotice(deps, {
      agentId: "a",
      cause: "daemon_restart",
      turnInterrupted: true,
      at: new Date(),
    });
    setLifecycle("running");
    await settle(7 * MINUTE);
    setLifecycle("idle");
    await settle(0);
    expect(prompts).toEqual([]);
    expect(journal.deferredAgentIds()).toEqual([]);
  });
});
