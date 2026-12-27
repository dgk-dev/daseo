import { describe, expect, it } from "vitest";
import {
  buildExplorerCheckoutKey,
  resolveExplorerTabForCheckout,
  type ExplorerTab,
} from "@/stores/explorer-tab-memory";
import {
  buildExplorerTabForCheckoutPatch,
  DEFAULT_NATIVE_SIDEBAR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  migratePanelState,
  selectIsAgentListOpen,
  setMobilePanelTarget,
  type PanelCoreState,
} from "./state";

function makePanelState(overrides: Partial<PanelCoreState> = {}): PanelCoreState {
  return {
    mobilePanel: { target: "agent", revision: 0 },
    desktop: {
      agentListOpen: false,
      focusModeEnabled: false,
    },
    explorerTab: "changes",
    explorerTabByCheckout: {},
    ...overrides,
  };
}

describe("panel-store explorer tab resolution", () => {
  const serverId = "server-1";
  const cwd = "/tmp/repo";

  it("defaults to changes for git checkouts", () => {
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {},
      }),
    ).toBe("changes");
  });

  it("defaults to files for non-git checkouts", () => {
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: false,
        explorerTabByCheckout: {},
      }),
    ).toBe("files");
  });

  it("restores a stored files tab for git checkouts", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {
          [key]: "files",
        },
      }),
    ).toBe("files");
  });

  it("falls back to default when stored tab is invalid", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: true,
        explorerTabByCheckout: {
          [key]: "terminals" as unknown as ExplorerTab,
        },
      }),
    ).toBe("changes");
  });

  it("coerces stored changes to files for non-git checkouts", () => {
    const key = buildExplorerCheckoutKey(serverId, cwd)!;
    expect(
      resolveExplorerTabForCheckout({
        serverId,
        cwd,
        isGit: false,
        explorerTabByCheckout: {
          [key]: "changes",
        },
      }),
    ).toBe("files");
  });
});

describe("panel-store migration", () => {
  it("defaults hidden-file visibility to showing hidden files", () => {
    const state = migratePanelState({}, 10, { isWeb: false });

    expect(state.explorerShowHiddenFiles).toBe(true);
  });

  it("initializes diffCollapsedFoldersByWorkspace for pre-v12 state", () => {
    const state = migratePanelState({}, 11, { isWeb: false });

    expect(state.diffCollapsedFoldersByWorkspace).toEqual({});
  });

  it("preserves an existing diffCollapsedFoldersByWorkspace map", () => {
    const state = migratePanelState({ diffCollapsedFoldersByWorkspace: { ws: ["src/app"] } }, 12, {
      isWeb: false,
    });

    expect(state.diffCollapsedFoldersByWorkspace).toEqual({ ws: ["src/app"] });
  });

  it("drops persisted compact panel state so cold starts return to content", () => {
    const state = migratePanelState(
      { mobileView: "agent-list", mobilePanel: { target: "file-explorer", revision: 42 } },
      11,
      { isWeb: false },
    );

    expect(state.mobileView).toBeUndefined();
    expect(state.mobilePanel).toBeUndefined();
  });

  // Daseo delta 105: the native app's left sidebar defaults to 260.
  it("moves a native width still at the old 320 default to 260", () => {
    const state = migratePanelState({ sidebarWidth: 320 }, 12, { isWeb: false });

    expect(state.sidebarWidth).toBe(DEFAULT_NATIVE_SIDEBAR_WIDTH);
    expect(DEFAULT_NATIVE_SIDEBAR_WIDTH).toBe(260);
  });

  it("keeps a native width chosen by hand", () => {
    const state = migratePanelState({ sidebarWidth: 410 }, 12, { isWeb: false });

    expect(state.sidebarWidth).toBe(410);
  });

  it("keeps 320 on web and the desktop app", () => {
    const state = migratePanelState({ sidebarWidth: 320 }, 12, { isWeb: true });

    expect(state.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(320);
  });

  it("gives a native state without a width the 260 default", () => {
    expect(migratePanelState({}, 12, { isWeb: false }).sidebarWidth).toBe(260);
    expect(migratePanelState({}, 13, { isWeb: false }).sidebarWidth).toBe(260);
    expect(migratePanelState({}, 12, { isWeb: true }).sidebarWidth).toBe(320);
  });

  it("leaves a native 320 alone once it is at the current version", () => {
    const state = migratePanelState({ sidebarWidth: 320 }, 13, { isWeb: false });

    expect(state.sidebarWidth).toBe(320);
  });
});

describe("panel-store visibility selectors", () => {
  it("increments the mobile panel revision only when the target changes", () => {
    const initial = { target: "agent" as const, revision: 4 };

    expect(setMobilePanelTarget(initial, "agent")).toBe(initial);
    expect(setMobilePanelTarget(initial, "agent-list")).toEqual({
      target: "agent-list",
      revision: 5,
    });
  });

  it("reads each layout's own agent list state", () => {
    const wideOpen = makePanelState({
      mobilePanel: { target: "agent", revision: 1 },
      desktop: { agentListOpen: true, focusModeEnabled: false },
    });
    const compactOpen = makePanelState({ mobilePanel: { target: "agent-list", revision: 1 } });

    expect(selectIsAgentListOpen(wideOpen, { isCompact: true })).toBe(false);
    expect(selectIsAgentListOpen(wideOpen, { isCompact: false })).toBe(true);
    expect(selectIsAgentListOpen(compactOpen, { isCompact: true })).toBe(true);
    expect(selectIsAgentListOpen(compactOpen, { isCompact: false })).toBe(false);
  });
});

describe("panel-store explorer requests", () => {
  it("resolves the remembered tab of the checkout and changes no panel", () => {
    const checkout = { serverId: "server-1", cwd: "/tmp/repo", isGit: true };
    const key = buildExplorerCheckoutKey(checkout.serverId, checkout.cwd)!;
    const state = makePanelState({
      explorerTab: "changes",
      explorerTabByCheckout: { [key]: "files" },
    });

    expect(buildExplorerTabForCheckoutPatch(state, checkout)).toEqual({ explorerTab: "files" });
  });

  it("coerces changes to files for a non-git checkout", () => {
    const checkout = { serverId: "server-1", cwd: "/tmp/repo", isGit: false };
    const key = buildExplorerCheckoutKey(checkout.serverId, checkout.cwd)!;
    const state = makePanelState({
      explorerTab: "changes",
      explorerTabByCheckout: { [key]: "changes" },
    });

    expect(buildExplorerTabForCheckoutPatch(state, checkout)).toEqual({ explorerTab: "files" });
  });
});

// Daseo delta 189: the right panel (the task list) is gone.
describe("panel-store without the right panel", () => {
  it("drops a stored open panel and its width, and keeps the other choices", () => {
    for (const isWeb of [true, false]) {
      const state = migratePanelState(
        {
          desktop: { agentListOpen: false, fileExplorerOpen: true, focusModeEnabled: true },
          explorerWidth: 520,
          sidebarWidth: 410,
          explorerTab: "files",
        },
        14,
        { isWeb },
      );

      expect(state.desktop).toEqual({ agentListOpen: false, focusModeEnabled: true });
      expect(state).not.toHaveProperty("explorerWidth");
      expect(state.sidebarWidth).toBe(410);
      expect(state.explorerTab).toBe("files");
    }
  });

  it("never opens it again from a state older than the task rail", () => {
    expect(migratePanelState({}, 13, { isWeb: true }).desktop).toBeUndefined();
    expect(
      migratePanelState(
        { desktop: { agentListOpen: true, fileExplorerOpen: true, focusModeEnabled: false } },
        12,
        { isWeb: true },
      ).desktop,
    ).toEqual({ agentListOpen: true, focusModeEnabled: false });
  });
});
