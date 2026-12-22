import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createJSONStorage, type StateStorage } from "zustand/middleware";
import type {
  DesktopBrowserAutoCloseCheck,
  DesktopBrowserAutoCloseLogEntry,
  DesktopHostBridge,
} from "@/desktop/host";
import { getBrowserRecord, useBrowserStore } from "@/desktop/browser/store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { collectAllTabs } from "@/stores/workspace-layout-actions";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useBrowserProvenanceStore } from "./index";
import { reopenRecentlyClosedBrowser } from "./reopen";
import {
  BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS,
  BrowserAutoCloseSweeper,
  creatorStatusFromSnapshot,
  mountBrowserAutoCloseSweeper,
  type BrowserAutoCloseCreatorSnapshot,
  type BrowserAutoCloseSweepPorts,
} from "./sweeper";

class MemoryStorage implements StateStorage {
  private readonly values = new Map<string, string>();
  public getItem = (key: string): string | null => this.values.get(key) ?? null;
  public setItem = (key: string, value: string): void => {
    this.values.set(key, value);
  };
  public removeItem = (key: string): void => {
    this.values.delete(key);
  };
  public clear(): void {
    this.values.clear();
  }
}

const storage = new MemoryStorage();
for (const store of [useBrowserStore, useWorkspaceLayoutStore, useBrowserProvenanceStore]) {
  store.persist.setOptions({ storage: createJSONStorage(() => storage) } as never);
}

const SERVER = "server-1";
const WORKSPACE = "wks_a";
const KEY = buildWorkspaceTabPersistenceKey({ serverId: SERVER, workspaceId: WORKSPACE }) as string;
const HOUR = 3_600_000;

class FakeMain {
  public mode: DesktopBrowserAutoCloseCheck["mode"] = "rehearse";
  public blockers: Record<string, string | null> = {};
  public readonly logs: DesktopBrowserAutoCloseLogEntry[] = [];
  public readonly unregistered: string[] = [];

  public readonly bridge = {
    autoCloseCheck: async (browserIds: string[]) => ({
      mode: this.mode,
      afterHours: 24,
      blockers: Object.fromEntries(browserIds.map((id) => [id, this.blockers[id] ?? null])),
    }),
    recordAutoClose: async (entries: DesktopBrowserAutoCloseLogEntry[]) => {
      this.logs.push(...entries);
    },
    unregisterWorkspaceBrowser: async (browserId: string) => {
      this.unregistered.push(browserId);
    },
  } as unknown as NonNullable<DesktopHostBridge["browser"]>;
}

function agentOpensTab(agentId: string, url: string): { browserId: string; tabId: string } {
  const browserId = useBrowserStore.getState().createBrowser({ initialUrl: url });
  const tabId = useWorkspaceLayoutStore
    .getState()
    .openTabInBackground(KEY, { kind: "browser", browserId }) as string;
  useBrowserProvenanceStore.getState().agentOpened({ browserId, agentId });
  return { browserId, tabId };
}

function sweeperFor(
  main: FakeMain,
  agents: Record<string, BrowserAutoCloseCreatorSnapshot | null | "throws">,
  now = () => Date.now(),
  extra: Partial<BrowserAutoCloseSweepPorts> = {},
) {
  return new BrowserAutoCloseSweeper(portsFor(main, agents, now, extra));
}

function portsFor(
  main: FakeMain,
  agents: Record<string, BrowserAutoCloseCreatorSnapshot | null | "throws">,
  now = () => Date.now(),
  extra: Partial<BrowserAutoCloseSweepPorts> = {},
): BrowserAutoCloseSweepPorts {
  return {
    serverId: SERVER,
    fetchAgent: async (agentId) => {
      const agent = agents[agentId];
      if (agent === "throws") throw new Error("daemon unreachable");
      return agent ?? null;
    },
    getBrowserHost: () => main.bridge,
    closeTab: async ({ workspaceKey, tabId, browserId }) => {
      useWorkspaceLayoutStore.getState().closeTab(workspaceKey, tabId);
      useBrowserStore.getState().removeBrowser(browserId);
      useBrowserProvenanceStore.getState().forget(browserId);
      await main.bridge.unregisterWorkspaceBrowser?.(browserId);
    },
    now,
    ...extra,
  };
}

function layoutBrowserIds(): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[KEY];
  return layout
    ? collectAllTabs(layout.root).flatMap((tab) =>
        tab.target.kind === "browser" ? [tab.target.browserId] : [],
      )
    : [];
}

const ARCHIVED: BrowserAutoCloseCreatorSnapshot = {
  status: "closed",
  archivedAt: "2026-11-13T00:00:00.000Z",
};

/** The sweep's first lookup finds an archived creator; every later one gets `later`. */
function creatorAnswersInTurn(
  later: () => BrowserAutoCloseCreatorSnapshot,
): Pick<BrowserAutoCloseSweepPorts, "fetchAgent"> {
  let asked = 0;
  return {
    fetchAgent: async () => {
      asked += 1;
      return asked === 1 ? ARCHIVED : later();
    },
  };
}

describe("BrowserAutoCloseSweeper (delta 98)", () => {
  beforeEach(async () => {
    storage.clear();
    await Promise.all([
      useBrowserStore.persist.rehydrate(),
      useWorkspaceLayoutStore.persist.rehydrate(),
      useBrowserProvenanceStore.persist.rehydrate(),
    ]);
    useBrowserStore.setState({ browsersById: {} });
    useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
    useBrowserProvenanceStore.setState({
      provenanceByBrowserId: {},
      agentLastCommandAt: {},
      recentlyClosedByWorkspace: {},
    });
    // A person's own tab holds the pane's selection, as in a real workspace.
    useWorkspaceLayoutStore.getState().openTabFocused(KEY, { kind: "draft", draftId: "person" });
  });

  test("in rehearsal an archived agent's unseen tab is logged as would close and stays open", async () => {
    const main = new FakeMain();
    const unseen = agentOpensTab("agent-a", "https://unseen.test/page");
    const seen = agentOpensTab("agent-a", "https://seen.test/");
    useBrowserProvenanceStore.getState().humanUsed({ browserId: seen.browserId });
    useBrowserProvenanceStore
      .getState()
      .setKeepOpen({ browserId: unseen.browserId, keepOpen: "Report" });

    // Minutes after the archive nothing is due yet: the grace keeps the marked page for the owner.
    expect(await sweeperFor(main, { "agent-a": ARCHIVED }).sweep()).toEqual({
      mode: "rehearse",
      wouldClose: [],
      closed: [],
    });
    expect(main.logs).toEqual([]);

    const afterGrace = Date.now() + 7 * HOUR;
    const result = await sweeperFor(main, { "agent-a": ARCHIVED }, () => afterGrace).sweep();

    expect(result).toEqual({ mode: "rehearse", wouldClose: [unseen.browserId], closed: [] });
    expect(main.logs).toEqual([
      {
        action: "would-close",
        browserId: unseen.browserId,
        workspaceId: WORKSPACE,
        reason: "creator-archived",
        creatorAgentId: "agent-a",
        idleHours: 7,
        host: "unseen.test",
      },
    ]);
    expect(layoutBrowserIds().sort()).toEqual([unseen.browserId, seen.browserId].sort());
    expect(useBrowserProvenanceStore.getState().recentlyClosedByWorkspace).toEqual({});

    // The same tab is not logged again by the same sweeper the same day.
    const sweeper = sweeperFor(main, { "agent-a": ARCHIVED }, () => afterGrace);
    await sweeper.sweep();
    await sweeper.sweep();
    expect(main.logs).toHaveLength(2);
  });

  test("when on, only the unseen tab closes and it can be reopened from recently closed", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const unseen = agentOpensTab("agent-a", "https://unseen.test/page");
    useBrowserStore.getState().updateBrowser(unseen.browserId, { title: "Unseen page" });
    const seen = agentOpensTab("agent-a", "https://seen.test/");
    useBrowserProvenanceStore.getState().humanUsed({ browserId: seen.browserId });

    const afterGrace = Date.now() + 7 * HOUR;
    const result = await sweeperFor(main, { "agent-a": ARCHIVED }, () => afterGrace).sweep();

    expect(result.closed).toEqual([unseen.browserId]);
    expect(layoutBrowserIds()).toEqual([seen.browserId]);
    expect(getBrowserRecord(unseen.browserId)).toBeNull();
    expect(main.unregistered).toEqual([unseen.browserId]);
    expect(main.logs.map((entry) => entry.action)).toEqual(["closed"]);
    expect(useBrowserProvenanceStore.getState().recentlyClosedByWorkspace[KEY]).toEqual([
      expect.objectContaining({
        browserId: unseen.browserId,
        url: "https://unseen.test/page",
        title: "Unseen page",
        reason: "creator-archived",
      }),
    ]);

    expect(reopenRecentlyClosedBrowser({ workspaceKey: KEY, browserId: unseen.browserId })).toBe(
      true,
    );
    const reopened = layoutBrowserIds().find((id) => id !== seen.browserId) as string;
    expect(getBrowserRecord(reopened)?.url).toBe("https://unseen.test/page");
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[reopened]).toMatchObject({
      openedBy: "human",
      humanTouched: true,
    });
    expect(useBrowserProvenanceStore.getState().recentlyClosedByWorkspace[KEY]).toEqual([]);
  });

  test("main's live state, a selected tab, a busy or unknown creator, and unknown origin all keep tabs", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const onPhone = agentOpensTab("agent-a", "https://phone.test/");
    main.blockers[onPhone.browserId] = "held";
    const typed = agentOpensTab("agent-a", "https://typed.test/");
    main.blockers[typed.browserId] = "edited";
    const selected = agentOpensTab("agent-a", "https://selected.test/");
    useWorkspaceLayoutStore.getState().focusTab(KEY, selected.tabId);
    const busy = agentOpensTab("agent-busy", "https://busy.test/");
    const unknown = agentOpensTab("agent-unreachable", "https://unknown.test/");
    const legacyId = useBrowserStore.getState().createBrowser({ initialUrl: "https://old.test/" });
    useWorkspaceLayoutStore
      .getState()
      .openTabInBackground(KEY, { kind: "browser", browserId: legacyId });
    const later = Date.now() + 48 * HOUR;

    const result = await sweeperFor(
      main,
      {
        "agent-a": ARCHIVED,
        "agent-busy": { status: "idle", backgroundWaits: { pending: 1 } },
        "agent-unreachable": "throws",
      },
      () => later,
    ).sweep();

    expect(result).toEqual({ mode: "on", wouldClose: [], closed: [] });
    expect(layoutBrowserIds().sort()).toEqual(
      [
        onPhone.browserId,
        typed.browserId,
        selected.browserId,
        busy.browserId,
        unknown.browserId,
        legacyId,
      ].sort(),
    );
  });

  test("an idle creator's tab closes only after 24 hours without its browser commands", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const opened = agentOpensTab("agent-a", "https://idle.test/");
    const idle: BrowserAutoCloseCreatorSnapshot = { status: "idle" };
    const start = Date.now();

    expect(
      (await sweeperFor(main, { "agent-a": idle }, () => start + 23 * HOUR).sweep()).closed,
    ).toEqual([]);
    expect(
      (await sweeperFor(main, { "agent-a": idle }, () => start + 25 * HOUR).sweep()).closed,
    ).toEqual([opened.browserId]);
  });

  test("off closes and logs nothing", async () => {
    const main = new FakeMain();
    main.mode = "off";
    agentOpensTab("agent-a", "https://off.test/");
    expect(await sweeperFor(main, { "agent-a": ARCHIVED }).sweep()).toEqual({
      mode: "off",
      wouldClose: [],
      closed: [],
    });
    expect(main.logs).toEqual([]);
  });

  test("closes an archived agent's unmarked tabs, typed into by itself or not, and keeps marked ones (delta 175)", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const plain = agentOpensTab("agent-a", "https://plain.test/");
    const filled = agentOpensTab("agent-a", "https://filled.test/");
    main.blockers[filled.browserId] = "edited-by-agent";
    const typed = agentOpensTab("agent-a", "https://typed.test/");
    main.blockers[typed.browserId] = "edited";
    const kept = agentOpensTab("agent-a", "https://kept.test/");
    useBrowserProvenanceStore.getState().setKeepOpen({
      browserId: kept.browserId,
      keepOpen: "Report",
    });

    const result = await sweeperFor(main, { "agent-a": ARCHIVED }).sweep();

    expect(result.closed.sort()).toEqual([plain.browserId, filled.browserId].sort());
    expect(layoutBrowserIds().sort()).toEqual([typed.browserId, kept.browserId].sort());
    expect(
      useBrowserProvenanceStore
        .getState()
        .recentlyClosedByWorkspace[KEY]?.map((entry) => entry.browserId)
        .sort(),
    ).toEqual([plain.browserId, filled.browserId].sort());
  });

  // Delta 176: between the sweep's lookup and the close.
  test("an agent that is at work again right before the close keeps its tab", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const tab = agentOpensTab("agent-a", "https://back.test/");
    const ports = creatorAnswersInTurn(() => ({ status: "running", archivedAt: null }));
    expect((await sweeperFor(main, {}, undefined, ports).sweep()).closed).toEqual([]);
    expect(layoutBrowserIds()).toEqual([tab.browserId]);
  });

  test("a tab a person uses while the creator is asked again stays", async () => {
    const main = new FakeMain();
    main.mode = "on";
    const tab = agentOpensTab("agent-a", "https://used.test/");
    const ports = creatorAnswersInTurn(() => {
      useBrowserProvenanceStore.getState().humanUsed({ browserId: tab.browserId });
      return ARCHIVED;
    });
    expect((await sweeperFor(main, {}, undefined, ports).sweep()).closed).toEqual([]);
    expect(layoutBrowserIds()).toEqual([tab.browserId]);
  });

  describe("a scheduled run's agent (delta 175)", () => {
    const run: BrowserAutoCloseCreatorSnapshot = {
      status: "idle",
      labels: { "paseo.schedule-run": "run-1" },
      createdAt: "2026-12-22T00:00:00.000Z",
      lastUserMessageAt: "2026-12-22T00:00:02.000Z",
    };

    test("is finished once it stopped with no wait pending and nobody wrote to it since", () => {
      expect(creatorStatusFromSnapshot(run)).toEqual({ kind: "finished" });
      expect(creatorStatusFromSnapshot({ ...run, status: "error" })).toEqual({ kind: "finished" });
      const active = { kind: "active" };
      expect(creatorStatusFromSnapshot({ ...run, status: "running" })).toMatchObject(active);
      expect(creatorStatusFromSnapshot({ ...run, backgroundWaits: { pending: 1 } })).toMatchObject(
        active,
      );
      expect(
        creatorStatusFromSnapshot({ ...run, lastUserMessageAt: "2026-12-22T03:00:00.000Z" }),
      ).toMatchObject(active);
      expect(creatorStatusFromSnapshot({ ...run, labels: {} })).toMatchObject(active);
      expect(creatorStatusFromSnapshot({ ...run, createdAt: undefined })).toMatchObject(active);
    });

    test.each([
      { working: false, closes: 1 },
      { working: true, closes: 0 },
    ])("with sub-agents working: $working, $closes tab closes", async ({ working, closes }) => {
      const main = new FakeMain();
      main.mode = "on";
      agentOpensTab("agent-run", "https://run.test/");
      const sweeper = sweeperFor(main, { "agent-run": run }, undefined, {
        hasWorkingSubagents: async () => working,
      });
      expect((await sweeper.sweep()).closed).toHaveLength(closes);
    });
  });

  describe("after an agent is done (delta 175)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("its tabs close within seconds, without waiting for the next sweep", async () => {
      const main = new FakeMain();
      main.mode = "on";
      const tab = agentOpensTab("agent-a", "https://a.test/");
      const agents: Record<string, BrowserAutoCloseCreatorSnapshot> = {
        "agent-a": { status: "idle" },
      };
      let done: (agentId: string) => void = () => {};
      const stopWatching = vi.fn();
      const unmount = mountBrowserAutoCloseSweeper(
        portsFor(main, agents, undefined, {
          onAgentDone: (listener) => {
            done = listener;
            return stopWatching;
          },
        }),
      );
      done("agent-without-tabs");
      await vi.advanceTimersByTimeAsync(BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS);
      expect(layoutBrowserIds()).toEqual([tab.browserId]);

      agents["agent-a"] = ARCHIVED;
      done("agent-a");
      done("agent-a");
      await vi.advanceTimersByTimeAsync(BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS);
      expect(layoutBrowserIds()).toEqual([]);
      expect(BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS).toBeLessThanOrEqual(60_000);

      unmount();
      expect(stopWatching).toHaveBeenCalledOnce();
    });
  });
});
