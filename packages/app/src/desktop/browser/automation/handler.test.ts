import { beforeEach, describe, expect, test } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { createJSONStorage, type StateStorage } from "zustand/middleware";
import { DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE, mountBrowserAutomationHandler } from "./handler";
import type { DesktopHostBridge } from "@/desktop/host";
import type { BrowserRegistrationResult } from "@/desktop/browser/resident-webviews";
import { getBrowserRecord, useBrowserStore } from "@/desktop/browser/store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useBrowserProvenanceStore } from "@/desktop/browser/provenance";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;
type BrowserAutomationResponsePayload = BrowserAutomationExecuteResponse["payload"];

class FakeStateStorage implements StateStorage {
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

class FakeDaemonClient {
  public readonly sentResponses: BrowserAutomationExecuteResponse[] = [];
  private handler: ((request: BrowserAutomationExecuteRequest) => void) | null = null;

  // The handler listens to requests here; agent updates are for the tab auto-close sweeper.
  public on(type: string, handler: (message: never) => void): () => void {
    expect(type).toBe("browser.automation.execute.request");
    this.handler = handler as (request: BrowserAutomationExecuteRequest) => void;
    return () => {
      if (this.handler === handler) {
        this.handler = null;
      }
    };
  }

  public sendBrowserAutomationExecuteResponse(response: BrowserAutomationExecuteResponse): void {
    this.sentResponses.push(response);
  }

  public receive(nextRequest: BrowserAutomationExecuteRequest): void {
    this.handler?.(nextRequest);
  }

  public payloadAt(index: number): BrowserAutomationResponsePayload {
    const response = this.sentResponses[index];
    if (!response) {
      throw new Error(`Missing browser automation response at index ${index}`);
    }
    return response.payload;
  }
}

class FakeBrowserBridge {
  public readonly executedRequests: BrowserAutomationExecuteRequest[] = [];
  public readonly unregisteredWorkspaceBrowsers: string[] = [];
  public readonly closedPopupTargets: Array<{ browserId: string; workspaceId: string }> = [];
  public readonly resizedPopupTargets: Array<{
    browserId: string;
    workspaceId: string;
    width: number;
    height: number;
  }> = [];
  public closePopupResult = false;
  public resizePopupResult: { width: number; height: number } | null = null;
  public readonly activeWorkspaceBrowsers: Array<{
    browserId: string | null;
    workspaceId: string;
  }> = [];
  public response: BrowserAutomationResponsePayload | null = null;
  public thrownError: unknown = null;
  public unregisterThrownError: unknown = null;

  public executeAutomationCommand = async (
    request: BrowserAutomationExecuteRequest,
  ): Promise<BrowserAutomationResponsePayload> => {
    this.executedRequests.push(request);
    if (this.thrownError) {
      throw this.thrownError;
    }
    return this.response ?? currentListTabsPayload(request.requestId);
  };

  public unregisterWorkspaceBrowser = async (browserId: string): Promise<void> => {
    this.unregisteredWorkspaceBrowsers.push(browserId);
    if (this.unregisterThrownError) {
      throw this.unregisterThrownError;
    }
  };

  public closePopupTarget = async (input: {
    browserId: string;
    workspaceId: string;
  }): Promise<boolean> => {
    this.closedPopupTargets.push(input);
    return this.closePopupResult;
  };

  public resizePopupTarget = async (input: {
    browserId: string;
    workspaceId: string;
    width: number;
    height: number;
  }): Promise<{ width: number; height: number } | null> => {
    this.resizedPopupTargets.push(input);
    return this.resizePopupResult;
  };

  /** Delta 182: whether the tab's page took the size; main measures it. */
  public tabSizeOutcome: "applied" | "not-applied" | "unknown" = "applied";
  public readonly settledTabSizes: Array<{ browserId: string; width: number; height: number }> = [];
  public settleTabSize = async (input: { browserId: string; width: number; height: number }) => {
    this.settledTabSizes.push(input);
    return this.tabSizeOutcome;
  };

  /** Delta 160: main's `browser.maxAgentTabsPerWorkspace`; null makes the app use its default. */
  public agentTabLimitSetting: number | null = null;

  public agentTabLimit = async (): Promise<number | null> => this.agentTabLimitSetting;

  public setWorkspaceActiveBrowser = async (input: {
    browserId: string | null;
    workspaceId: string;
  }): Promise<void> => {
    this.activeWorkspaceBrowsers.push(input);
  };
}

class FakeResidentBrowser {
  public readonly ensuredWebviews: Array<{
    browserId: string;
    workspaceId: string;
    url: string;
  }> = [];

  public readonly registrationWaits: Array<{ browserId: string; timeoutMs: number }> = [];
  public registration: BrowserRegistrationResult = {
    ok: true,
    stage: "registered",
    elapsedMs: 3,
  };

  public ensure = (input: {
    browserId: string;
    workspaceId: string;
    url: string;
  }): HTMLElement | null => {
    this.ensuredWebviews.push(input);
    return null;
  };

  public waitForRegistration = async (
    browserId: string,
    options: { timeoutMs: number },
  ): Promise<BrowserRegistrationResult> => {
    this.registrationWaits.push({ browserId, timeoutMs: options.timeoutMs });
    return this.registration;
  };
}

class BrowserAutomationHandlerHarness {
  public readonly client = new FakeDaemonClient();
  public readonly browser = new FakeBrowserBridge();
  public readonly resident = new FakeResidentBrowser();
  private unsubscribe: (() => void) | null = null;

  public mount(
    input: {
      serverId?: string;
      host?: DesktopHostBridge | null;
      registrationWaitTimeoutMs?: number;
      hostStallCheckAfterMs?: number;
      hostPingTimeoutMs?: number;
    } = {},
  ): void {
    this.unsubscribe = mountBrowserAutomationHandler({
      client: this.client,
      ...(input.hostStallCheckAfterMs !== undefined
        ? { hostStallCheckAfterMs: input.hostStallCheckAfterMs }
        : {}),
      ...(input.hostPingTimeoutMs !== undefined
        ? { hostPingTimeoutMs: input.hostPingTimeoutMs }
        : {}),
      ...(input.serverId ? { serverId: input.serverId } : {}),
      getHost: () => (input.host === undefined ? { browser: this.browser } : input.host),
      ensureResidentBrowserWebview: this.resident.ensure,
      waitForBrowserRegistration: this.resident.waitForRegistration,
      ...(input.registrationWaitTimeoutMs !== undefined
        ? { registrationWaitTimeoutMs: input.registrationWaitTimeoutMs }
        : {}),
    });
  }

  public unmount(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  public receive(request: BrowserAutomationExecuteRequest): void {
    this.client.receive(request);
  }
}

function browserAutomationRequest(): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: "req-1",
    command: { command: "list_tabs", args: {} },
  };
}

function workspaceBrowserListRequest(): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: "req-list-workspace",
    agentId: "agent-1",
    workspaceId: "wks_workspace_a",
    command: { command: "list_tabs", args: {} },
  };
}

function browserNewTabRequest(): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: "req-new",
    agentId: "agent-1",
    workspaceId: "wks_workspace_a",
    command: {
      command: "new_tab",
      args: { url: "https://example.com" },
    },
  };
}

function browserResizeRequest(
  browserId: string,
  input: { workspaceId?: string; mobile?: boolean } = {},
): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: "req-resize",
    agentId: "agent-1",
    workspaceId: input.workspaceId ?? "wks_workspace_a",
    command: {
      command: "resize",
      args: {
        browserId,
        width: 1024,
        height: 768,
        ...(input.mobile !== undefined ? { mobile: input.mobile } : {}),
      },
    },
  };
}

function browserCloseTabRequest(browserId: string): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: "req-close-tab",
    agentId: "agent-1",
    workspaceId: "wks_workspace_a",
    command: {
      command: "close_tab",
      args: { browserId },
    },
  };
}

function emptyListTabsPayload(requestId = "req-new:list_tabs"): BrowserAutomationResponsePayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "list_tabs",
      tabs: [],
    },
  };
}

function currentListTabsPayload(requestId = "req-new:list_tabs"): BrowserAutomationResponsePayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "list_tabs",
      tabs: currentBrowserTabs(),
    },
  };
}

function currentBrowserTabs() {
  return Object.values(useBrowserStore.getState().browsersById).map((browser) => ({
    browserId: browser.browserId,
    workspaceId: "wks_workspace_a",
    url: browser.url,
    title: browser.title,
    isActive: true,
    isLoading: false,
  }));
}

function newTabResultFrom(payload: BrowserAutomationResponsePayload) {
  expect(payload).toMatchObject({
    requestId: "req-new",
    ok: true,
    result: { command: "new_tab", workspaceId: "wks_workspace_a", url: "https://example.com" },
  });
  if (!payload.ok || payload.result.command !== "new_tab") {
    throw new Error("Expected browser_new_tab success payload");
  }
  return payload.result;
}

function workspaceBrowserTabs(workspaceKey: string, browserId: string) {
  return useWorkspaceLayoutStore
    .getState()
    .getWorkspaceTabs(workspaceKey)
    .filter((tab) => tab.target.kind === "browser" && tab.target.browserId === browserId);
}

function flushAsyncWork(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function waitForRegistrationTimeout(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

const browserAutomationStorage = new FakeStateStorage();
useBrowserStore.persist.setOptions({
  storage: createJSONStorage(() => browserAutomationStorage),
});
useWorkspaceLayoutStore.persist.setOptions({
  storage: createJSONStorage(() => browserAutomationStorage),
});
useBrowserProvenanceStore.persist.setOptions({
  storage: createJSONStorage(() => browserAutomationStorage),
});

// Delta 160 helpers: agent new_tab requests and the opened ids.
function newTab(input: {
  requestId: string;
  agentId?: string;
  workspaceId?: string;
  url?: string;
}): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: input.requestId,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    workspaceId: input.workspaceId ?? "wks_workspace_a",
    command: { command: "new_tab", args: { url: input.url ?? "https://example.com" } },
  };
}

function openedBrowserId(payload: BrowserAutomationResponsePayload): string {
  if (!payload.ok || payload.result.command !== "new_tab") {
    throw new Error(`Expected browser_new_tab success, got ${JSON.stringify(payload)}`);
  }
  return payload.result.browserId;
}

async function openAgentTabs(
  harness: BrowserAutomationHandlerHarness,
  count: number,
  input: { agentId?: string; workspaceId?: string; prefix?: string } = {},
): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const before = harness.client.sentResponses.length;
    harness.receive(
      newTab({
        requestId: `${input.prefix ?? "open"}-${index}`,
        agentId: input.agentId ?? "agent-1",
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        url: `https://shop${index}.example/item`,
      }),
    );
    await flushAsyncWork();
    ids.push(openedBrowserId(harness.client.payloadAt(before)));
  }
  return ids;
}

function lastPayload(harness: BrowserAutomationHandlerHarness): BrowserAutomationResponsePayload {
  return harness.client.payloadAt(harness.client.sentResponses.length - 1);
}

describe("mountBrowserAutomationHandler", () => {
  beforeEach(async () => {
    browserAutomationStorage.clear();
    await Promise.all([
      useBrowserStore.persist.rehydrate(),
      useWorkspaceLayoutStore.persist.rehydrate(),
    ]);
    useBrowserStore.setState({ browsersById: {} });
    useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
    useBrowserProvenanceStore.setState({
      provenanceByBrowserId: {},
      agentLastCommandAt: {},
      recentlyClosedByWorkspace: {},
    });
  });

  test("browser_new_tab creates a workspace browser tab without stealing focus", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) {
      throw new Error("Expected workspace key");
    }
    const previousFocusedTabId = useWorkspaceLayoutStore
      .getState()
      .openTabFocused(workspaceKey, { kind: "draft", draftId: "human-draft" });
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();

    const result = newTabResultFrom(browser.client.payloadAt(0));
    const openedTabs = workspaceBrowserTabs(workspaceKey, result.browserId);
    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
    expect(openedTabs).toEqual([
      expect.objectContaining({
        target: { kind: "browser", browserId: result.browserId },
      }),
    ]);
    expect(layout?.root).toEqual(
      expect.objectContaining({
        kind: "pane",
        pane: expect.objectContaining({ focusedTabId: previousFocusedTabId }),
      }),
    );
    expect(openedTabs[0]?.tabId).not.toBe(previousFocusedTabId);
    expect(browser.browser.activeWorkspaceBrowsers).toEqual([]);
    expect(browser.resident.ensuredWebviews).toEqual([
      {
        browserId: result.browserId,
        workspaceId: "wks_workspace_a",
        url: "https://example.com",
      },
    ]);
    expect(browser.browser.executedRequests).toEqual([
      {
        type: "browser.automation.execute.request",
        requestId: "req-new:list_tabs",
        // The registration poll carries no agentId, so it cannot take the agent's tab events.
        workspaceId: "wks_workspace_a",
        command: { command: "list_tabs", args: {} },
      },
    ]);
  });

  test("browser_new_tab returns a retryable timeout naming the stage when the tab does not register", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.resident.registration = {
      ok: false,
      stage: "waiting-for-identity",
      reason: "still waiting for identity after 5000ms",
      elapsedMs: 5000,
    };
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();

    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-new",
          ok: false,
          error: {
            code: "browser_timeout",
            message: expect.stringMatching(
              /^Browser tab \S+ did not open: the attached page view never reported its identity \(still waiting for identity after 5000ms, 5000ms\)\. Try browser_new_tab again\.$/,
            ),
            retryable: true,
          },
        },
      },
    ]);
    const browserId = browser.resident.ensuredWebviews[0]?.browserId;
    expect(browserId).toBeTruthy();
    expect(browser.resident.registrationWaits).toEqual([{ browserId, timeoutMs: 5000 }]);
    // No list_tabs poll: the tab's own acknowledgement decides.
    expect(browser.browser.executedRequests).toEqual([]);
    expect(browserId ? getBrowserRecord(browserId) : null).toBeNull();
    expect(
      browserId
        ? workspaceBrowserTabs(
            buildWorkspaceTabPersistenceKey({
              serverId: "server-1",
              workspaceId: "wks_workspace_a",
            }) ?? "",
            browserId,
          )
        : [],
    ).toEqual([]);
    expect(browser.browser.unregisteredWorkspaceBrowsers).toEqual([browserId]);
  });

  test("browser_new_tab reports main's rejection at once and rolls the tab back", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.resident.registration = {
      ok: false,
      stage: "rejected",
      reason: "Attached browser registration was rejected: guest destroyed",
      elapsedMs: 12,
    };
    browser.mount({ serverId: "server-1", registrationWaitTimeoutMs: 250 });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();

    const payload = browser.client.payloadAt(0);
    expect(payload).toEqual({
      requestId: "req-new",
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: expect.stringContaining(
          "the app's main process rejected the tab's registration (Attached browser registration was rejected: guest destroyed, 12ms)",
        ),
        retryable: true,
      },
    });
    const browserId = browser.resident.ensuredWebviews[0]?.browserId;
    expect(browser.resident.registrationWaits).toEqual([{ browserId, timeoutMs: 250 }]);
    expect(browserId ? getBrowserRecord(browserId) : null).toBeNull();
    expect(browser.browser.unregisteredWorkspaceBrowsers).toEqual([browserId]);
  });

  test("browser_new_tab fails at the list_tabs stage when main registered but does not list the tab", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.browser.response = emptyListTabsPayload();
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toEqual({
      requestId: "req-new",
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: expect.stringContaining("registered the tab but does not list it"),
        retryable: true,
      },
    });
    const browserId = browser.resident.ensuredWebviews[0]?.browserId;
    expect(browserId ? getBrowserRecord(browserId) : null).toBeNull();
    expect(browser.browser.unregisteredWorkspaceBrowsers).toEqual([browserId]);
  });

  test("browser_new_tab rolls back registration bridge errors without masking them", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.browser.thrownError = new Error("IPC registration check failed");
    browser.browser.unregisterThrownError = new Error("Registry cleanup also failed");
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();

    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-new",
          ok: false,
          error: {
            code: "browser_unknown_error",
            message: "IPC registration check failed",
            retryable: false,
          },
        },
      },
    ]);
    const browserId = browser.resident.ensuredWebviews[0]?.browserId;
    expect(browserId).toBeTruthy();
    expect(browserId ? getBrowserRecord(browserId) : null).toBeNull();
    expect(browser.browser.unregisteredWorkspaceBrowsers).toEqual([browserId]);
  });

  test("browser_resize updates resident webview dimensions", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const result = newTabResultFrom(browser.client.payloadAt(0));

    browser.receive(browserResizeRequest(result.browserId));
    await waitForRegistrationTimeout();

    expect(browser.client.payloadAt(1)).toEqual({
      requestId: "req-resize",
      ok: true,
      result: {
        command: "resize",
        browserId: result.browserId,
        width: 1024,
        height: 768,
      },
    });
    expect(useBrowserStore.getState().browsersById[result.browserId]?.viewport).toEqual({
      mode: "fixed",
      width: 1024,
      height: 768,
    });
    expect(browser.browser.executedRequests).toHaveLength(1);
  });

  test("browser_resize fails when the tab's page kept its old size (delta 182)", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });
    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const { browserId } = newTabResultFrom(browser.client.payloadAt(0));
    browser.browser.tabSizeOutcome = "not-applied";

    browser.receive(browserResizeRequest(browserId, { mobile: true }));
    await waitForRegistrationTimeout();

    expect(browser.browser.settledTabSizes).toEqual([{ browserId, width: 1024, height: 768 }]);
    expect(browser.client.payloadAt(1)).toMatchObject({
      ok: false,
      error: {
        code: "browser_timeout",
        message: expect.stringContaining("did not take the size 1024x768"),
        retryable: true,
      },
    });
    expect(browser.browser.executedRequests.map((entry) => entry.command.command)).not.toContain(
      "resize",
    );
  });

  test("browser_resize does not call a size the page did not confirm a success (delta 190)", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });
    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const { browserId } = newTabResultFrom(browser.client.payloadAt(0));
    browser.browser.tabSizeOutcome = "unknown";

    browser.receive(browserResizeRequest(browserId, {}));
    await waitForRegistrationTimeout();

    expect(browser.client.payloadAt(1)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("did not answer whether it has it") },
    });
  });

  test("browser_resize sends device emulation to the desktop host and turns it off later", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });
    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const result = newTabResultFrom(browser.client.payloadAt(0));
    const emulation = { mobile: true, userAgent: "Android UA", deviceScaleFactor: 3 };
    browser.browser.response = {
      requestId: "req-resize",
      ok: true,
      result: {
        command: "resize",
        browserId: result.browserId,
        width: 1024,
        height: 768,
        emulation,
      },
    };

    browser.receive(browserResizeRequest(result.browserId, { mobile: true }));
    await waitForRegistrationTimeout();

    expect(browser.client.payloadAt(1)).toMatchObject({ ok: true, result: { emulation } });
    expect(browser.browser.executedRequests.at(-1)?.command.command).toBe("resize");

    browser.browser.response = {
      requestId: "req-resize",
      ok: true,
      result: { command: "resize", browserId: result.browserId, width: 1024, height: 768 },
    };
    browser.receive(browserResizeRequest(result.browserId));
    await waitForRegistrationTimeout();

    expect(
      browser.browser.executedRequests.filter((r) => r.command.command === "resize"),
    ).toHaveLength(2);
    expect(browser.client.payloadAt(2)).not.toHaveProperty("result.emulation");
  });

  test("browser_resize delegates ephemeral popup viewport changes to Electron", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const popupId = "22222222-2222-4222-8222-222222222222";
    browser.browser.resizePopupResult = { width: 1024, height: 768 };
    browser.mount({ serverId: "server-1" });

    browser.receive(browserResizeRequest(popupId));
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toEqual({
      requestId: "req-resize",
      ok: true,
      result: {
        command: "resize",
        browserId: popupId,
        width: 1024,
        height: 768,
      },
    });
    expect(browser.browser.resizedPopupTargets).toEqual([
      {
        browserId: popupId,
        workspaceId: "wks_workspace_a",
        width: 1024,
        height: 768,
      },
    ]);
  });

  test("browser_resize returns not found for a tab outside the request workspace", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const result = newTabResultFrom(browser.client.payloadAt(0));

    browser.receive(browserResizeRequest(result.browserId, { workspaceId: "wks_workspace_b" }));
    await flushAsyncWork();

    expect(browser.client.payloadAt(1)).toEqual({
      requestId: "req-resize",
      ok: false,
      error: {
        code: "browser_tab_not_found",
        message: `No browser tab found for ID: ${result.browserId}`,
        retryable: false,
      },
    });
  });

  test("browser_close_tab removes the workspace tab, browser record, resident webview, and registry entry", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) {
      throw new Error("Expected workspace key");
    }
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const result = newTabResultFrom(browser.client.payloadAt(0));

    browser.receive(browserCloseTabRequest(result.browserId));
    await flushAsyncWork();

    expect(browser.client.payloadAt(1)).toEqual({
      requestId: "req-close-tab",
      ok: true,
      result: { command: "close_tab", browserId: result.browserId },
    });
    expect(workspaceBrowserTabs(workspaceKey, result.browserId)).toEqual([]);
    expect(useBrowserStore.getState().browsersById[result.browserId]).toBeUndefined();
    expect(browser.browser.unregisteredWorkspaceBrowsers).toEqual([result.browserId]);
    expect(currentBrowserTabs()).toEqual([]);
  });

  test("records who opened a tab and who used it last (delta 98)", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const agentTab = newTabResultFrom(browser.client.payloadAt(0)).browserId;
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[agentTab]).toEqual({
      openedBy: "agent",
      creatorAgentId: "agent-1",
      openedAt: expect.any(Number),
      lastAgentCommandAt: expect.any(Number),
      lastAgentId: "agent-1",
      humanTouched: false,
    });
    expect(useBrowserProvenanceStore.getState().agentLastCommandAt).toEqual({
      "agent-1": expect.any(Number),
    });

    // The phone's commands carry no agent id: a person used the tab.
    const { agentId: _agentId, ...phoneResize } = browserResizeRequest(agentTab);
    browser.receive({ ...phoneResize, requestId: "req-phone" });
    // Resize answers after two presentation frames (up to 50 ms each).
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[agentTab]).toMatchObject({
      humanTouched: true,
      lastHumanInteractionAt: expect.any(Number),
    });

    // A tab the phone opens is a person's.
    const { agentId: _phone, ...phoneNewTab } = browserNewTabRequest();
    browser.receive(phoneNewTab);
    await flushAsyncWork();
    const phoneTab = newTabResultFrom(browser.client.payloadAt(2)).browserId;
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[phoneTab]).toMatchObject({
      openedBy: "human",
      humanTouched: true,
    });

    browser.receive(browserCloseTabRequest(agentTab));
    await flushAsyncWork();
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[agentTab]).toBeUndefined();
  });

  test("browser_close_tab returns not found after the tab is gone", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ serverId: "server-1" });

    browser.receive(browserNewTabRequest());
    await flushAsyncWork();
    const result = newTabResultFrom(browser.client.payloadAt(0));

    browser.receive(browserCloseTabRequest(result.browserId));
    await flushAsyncWork();
    browser.receive(browserCloseTabRequest(result.browserId));
    await flushAsyncWork();

    expect(browser.client.payloadAt(2)).toEqual({
      requestId: "req-close-tab",
      ok: false,
      error: {
        code: "browser_tab_not_found",
        message: `No browser tab found for ID: ${result.browserId}`,
        retryable: false,
      },
    });
  });

  test("workspace list_tabs returns every layout browser without starting a guest", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) throw new Error("Expected workspace key");

    const firstId = useBrowserStore.getState().createBrowser({ initialUrl: "https://one.example" });
    const secondId = useBrowserStore
      .getState()
      .createBrowser({ initialUrl: "https://two.example" });
    useBrowserStore.getState().updateBrowser(firstId, { title: "One", canGoBack: true });
    useBrowserStore.getState().updateBrowser(secondId, { title: "Two", isLoading: true });
    useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, {
      kind: "browser",
      browserId: firstId,
    });
    useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, {
      kind: "browser",
      browserId: secondId,
    });
    browser.browser.response = {
      requestId: "req-list-workspace",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: firstId,
            workspaceId: "wks_workspace_a",
            url: "https://one.example",
            title: "One",
            isActive: false,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
          {
            browserId: secondId,
            workspaceId: "wks_workspace_a",
            url: "https://two.example",
            title: "Two",
            isActive: true,
            isLoading: true,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
    };
    browser.mount({ serverId: "server-1" });

    browser.receive(workspaceBrowserListRequest());
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toEqual({
      requestId: "req-list-workspace",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: firstId,
            workspaceId: "wks_workspace_a",
            url: "https://one.example",
            title: "One",
            isActive: false,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
          {
            browserId: secondId,
            workspaceId: "wks_workspace_a",
            url: "https://two.example",
            title: "Two",
            isActive: true,
            isLoading: true,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
    });
    expect(browser.resident.ensuredWebviews).toEqual([]);
    expect(browser.browser.executedRequests).toEqual([workspaceBrowserListRequest()]);
  });

  test("a command for a layout browser with no guest starts only that guest, then runs", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) throw new Error("Expected workspace key");
    const targetId = useBrowserStore
      .getState()
      .createBrowser({ initialUrl: "https://one.example" });
    const otherId = useBrowserStore.getState().createBrowser({ initialUrl: "https://two.example" });
    for (const browserId of [targetId, otherId]) {
      useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, {
        kind: "browser",
        browserId,
      });
    }
    browser.mount({ serverId: "server-1" });
    const snapshot: BrowserAutomationExecuteRequest = {
      type: "browser.automation.execute.request",
      requestId: "req-snapshot",
      agentId: "agent-1",
      workspaceId: "wks_workspace_a",
      command: { command: "snapshot", args: { browserId: targetId } },
    };

    browser.receive(snapshot);
    await flushAsyncWork();
    await flushAsyncWork();

    expect(browser.resident.ensuredWebviews).toEqual([
      { browserId: targetId, workspaceId: "wks_workspace_a", url: "https://one.example" },
    ]);
    // Delta 123: the guest's own registration acknowledgement replaces the list_tabs poll.
    expect(browser.resident.registrationWaits).toEqual([{ browserId: targetId, timeoutMs: 5000 }]);
    expect(browser.browser.executedRequests.map((request) => request.command.command)).toEqual([
      "snapshot",
    ]);
    expect(browser.browser.executedRequests.at(-1)).toEqual(snapshot);
  });

  test("workspace list_tabs places live popup targets after their owning root", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) throw new Error("Expected workspace key");
    const rootId = useBrowserStore.getState().createBrowser({ initialUrl: "https://app.example" });
    const popupId = "22222222-2222-4222-8222-222222222222";
    useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, {
      kind: "browser",
      browserId: rootId,
    });
    browser.browser.response = {
      requestId: "req-list-workspace",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: rootId,
            workspaceId: "wks_workspace_a",
            url: "https://app.example",
            title: "App",
            isActive: false,
            isLoading: false,
          },
          {
            browserId: popupId,
            workspaceId: "wks_workspace_a",
            kind: "popup",
            rootBrowserId: rootId,
            openerBrowserId: rootId,
            url: "https://login.example/consent",
            title: "Consent",
            isActive: true,
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
    };
    browser.mount({ serverId: "server-1" });

    browser.receive(workspaceBrowserListRequest());
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toEqual({
      requestId: "req-list-workspace",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: rootId,
            workspaceId: "wks_workspace_a",
            url: "https://app.example",
            title: "App",
            isActive: false,
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
          },
          {
            browserId: popupId,
            workspaceId: "wks_workspace_a",
            kind: "popup",
            rootBrowserId: rootId,
            openerBrowserId: rootId,
            url: "https://login.example/consent",
            title: "Consent",
            isActive: true,
            isLoading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
      },
    });
  });

  test("browser_close_tab closes an ephemeral popup without deleting its root layout tab", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) throw new Error("Expected workspace key");
    const rootId = useBrowserStore.getState().createBrowser({ initialUrl: "https://app.example" });
    const rootTabId = useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, {
      kind: "browser",
      browserId: rootId,
    });
    const popupId = "22222222-2222-4222-8222-222222222222";
    browser.browser.closePopupResult = true;
    browser.mount({ serverId: "server-1" });

    browser.receive(browserCloseTabRequest(popupId));
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toEqual({
      requestId: "req-close-tab",
      ok: true,
      result: { command: "close_tab", browserId: popupId },
    });
    expect(browser.browser.closedPopupTargets).toEqual([
      { browserId: popupId, workspaceId: "wks_workspace_a", by: "agent" },
    ]);
    expect(
      useWorkspaceLayoutStore
        .getState()
        .getWorkspaceTabs(workspaceKey)
        .map((tab) => tab.tabId),
    ).toContain(rootTabId);
    expect(getBrowserRecord(rootId)).not.toBeNull();
  });

  test("non-new-tab requests send the desktop bridge response", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.browser.response = {
      requestId: "desktop-req",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    };
    browser.mount();
    const request = browserAutomationRequest();

    browser.receive(request);
    await flushAsyncWork();

    expect(browser.browser.executedRequests).toEqual([request]);
    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-1",
          ok: true,
          result: { command: "list_tabs", tabs: [] },
        },
      },
    ]);
  });

  test("missing desktop bridge sends browser_unsupported", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount({ host: null });

    browser.receive(browserAutomationRequest());
    await flushAsyncWork();

    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-1",
          ok: false,
          error: {
            code: "browser_unsupported",
            message: "Browser automation is not available in this app runtime.",
            retryable: false,
          },
        },
      },
    ]);
  });

  test("typed bridge errors become failure responses", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.browser.thrownError = {
      code: "browser_tab_not_found",
      message: "Browser tab browser-1 was not found.",
      retryable: false,
    };
    browser.mount();

    browser.receive(browserAutomationRequest());
    await flushAsyncWork();

    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-1",
          ok: false,
          error: {
            code: "browser_tab_not_found",
            message: "Browser tab browser-1 was not found.",
            retryable: false,
          },
        },
      },
    ]);
  });

  test("unimplemented preload IPC reports browser_unsupported", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.browser.thrownError = new Error(
      'No handler registered for "paseo:browser:execute-automation-command"',
    );
    browser.mount();

    browser.receive(browserAutomationRequest());
    await flushAsyncWork();

    expect(browser.client.sentResponses).toEqual([
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-1",
          ok: false,
          error: {
            code: "browser_unsupported",
            message: "Browser automation is not implemented by this app build yet.",
            retryable: false,
          },
        },
      },
    ]);
  });

  test("unsubscribe stops handling browser automation requests", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    browser.mount();

    browser.unmount();
    browser.receive(browserAutomationRequest());
    await flushAsyncWork();

    expect(browser.browser.executedRequests).toEqual([]);
    expect(browser.client.sentResponses).toEqual([]);
  });

  describe("main process stall (delta 92)", () => {
    function screenshotRequest(): BrowserAutomationExecuteRequest {
      return {
        type: "browser.automation.execute.request",
        requestId: "req-shot",
        command: { command: "screenshot", args: { browserId: "browser-1" } },
      } as BrowserAutomationExecuteRequest;
    }

    function pending<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    function wait(ms: number): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    test("a main process that does not answer its ping fails the request with that cause", async () => {
      const harness = new BrowserAutomationHandlerHarness();
      const command = pending<BrowserAutomationResponsePayload>();
      let pings = 0;
      harness.mount({
        host: {
          browser: {
            executeAutomationCommand: () => command.promise,
            ping: () => {
              pings += 1;
              return new Promise(() => {});
            },
          },
        },
        hostStallCheckAfterMs: 20,
        hostPingTimeoutMs: 10,
      });

      const started = Date.now();
      harness.receive(screenshotRequest());
      await wait(15);
      expect(harness.client.sentResponses).toEqual([]);
      await wait(40);

      expect(Date.now() - started).toBeLessThan(200);
      expect(pings).toBe(1);
      expect(harness.client.sentResponses).toHaveLength(1);
      expect(harness.client.payloadAt(0)).toMatchObject({
        requestId: "req-shot",
        ok: false,
        error: { code: "browser_timeout", retryable: true, hostUnresponsive: true },
      });
      const payload = harness.client.payloadAt(0);
      expect(payload.ok ? "" : payload.error.message).toContain("keychain or permission prompt");

      // The command's late answer is dropped: the request was answered once.
      command.resolve({
        requestId: "req-shot",
        ok: true,
        result: { command: "list_tabs", tabs: [] },
      });
      await flushAsyncWork();
      expect(harness.client.sentResponses).toHaveLength(1);
    });

    test("a slow command whose main process answers pings is not cut short", async () => {
      const harness = new BrowserAutomationHandlerHarness();
      const command = pending<BrowserAutomationResponsePayload>();
      let pings = 0;
      harness.mount({
        host: {
          browser: {
            executeAutomationCommand: () => command.promise,
            ping: async () => {
              pings += 1;
              return true;
            },
          },
        },
        hostStallCheckAfterMs: 10,
        hostPingTimeoutMs: 5,
      });

      harness.receive(screenshotRequest());
      await wait(60);
      expect(harness.client.sentResponses).toEqual([]);
      expect(pings).toBeGreaterThanOrEqual(2);

      command.resolve({
        requestId: "desktop",
        ok: true,
        result: { command: "list_tabs", tabs: [] },
      });
      await flushAsyncWork();
      expect(harness.client.sentResponses).toHaveLength(1);
      expect(harness.client.payloadAt(0)).toEqual({
        requestId: "req-shot",
        ok: true,
        result: { command: "list_tabs", tabs: [] },
      });
      const pingsAtAnswer = pings;
      await wait(30);
      expect(pings).toBe(pingsAtAnswer);
    });

    test("a ping the main process rejects still counts as an answer", async () => {
      const harness = new BrowserAutomationHandlerHarness();
      const command = pending<BrowserAutomationResponsePayload>();
      harness.mount({
        host: {
          browser: {
            executeAutomationCommand: () => command.promise,
            ping: async () => {
              throw new Error('No handler registered for "paseo:browser:ping"');
            },
          },
        },
        hostStallCheckAfterMs: 10,
        hostPingTimeoutMs: 5,
      });

      harness.receive(screenshotRequest());
      await wait(40);
      expect(harness.client.sentResponses).toEqual([]);
      command.resolve({ requestId: "x", ok: true, result: { command: "list_tabs", tabs: [] } });
      await flushAsyncWork();
      expect(harness.client.payloadAt(0)).toMatchObject({ requestId: "req-shot", ok: true });
    });
  });

  test("agent tab limit (delta 160): with defaults the 21st agent tab is refused, names the tabs to close, and opens nothing", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    const opened = await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);

    harness.receive(newTab({ requestId: "over-limit", agentId: "agent-1" }));
    await flushAsyncWork();

    const refusal = lastPayload(harness);
    expect(refusal).toMatchObject({
      requestId: "over-limit",
      ok: false,
      error: { code: "browser_denied", retryable: false },
    });
    if (refusal.ok) throw new Error("Expected refusal");
    expect(refusal.error.message).toContain(
      `this workspace already has ${DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE} open browser tabs opened by agents that nobody has looked at, and the limit is ${DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE}`,
    );
    expect(refusal.error.message).toContain(
      "Close the ones you no longer need with browser_close_tab, then retry browser_new_tab.",
    );
    for (const [index, browserId] of opened.entries()) {
      expect(refusal.error.message).toContain(
        `- ${browserId} shop${index}.example (yours, opened 0 min ago)`,
      );
    }
    expect(Object.keys(useBrowserStore.getState().browsersById)).toHaveLength(
      DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE,
    );
    expect(harness.resident.ensuredWebviews).toHaveLength(DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);
  });

  test("keepOpen is recorded with a new tab, and keep_tab sets and removes it (delta 175)", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    const request = newTab({ requestId: "open", agentId: "agent-1" });
    harness.receive({
      ...request,
      command: { command: "new_tab", args: { url: "https://a.test/", keepOpen: "Report" } },
    });
    await flushAsyncWork();
    const opened = lastPayload(harness);
    if (!opened.ok || opened.result.command !== "new_tab") throw new Error("Expected a new tab");
    const { browserId } = opened.result;
    const mark = () =>
      useBrowserProvenanceStore.getState().provenanceByBrowserId[browserId]?.keepOpen;
    expect(mark()).toBe("Report");

    const keep = (args: { browserId: string; keepOpen?: string }) => ({
      ...request,
      requestId: "keep",
      command: { command: "keep_tab" as const, args },
    });
    harness.receive(keep({ browserId }));
    await flushAsyncWork();
    expect(mark()).toBeUndefined();
    expect(lastPayload(harness)).toMatchObject({ ok: true, result: { command: "keep_tab" } });

    harness.receive(keep({ browserId, keepOpen: "Read this" }));
    await flushAsyncWork();
    expect(mark()).toBe("Read this");

    harness.receive(keep({ browserId: "99999999-9999-4999-8999-999999999999", keepOpen: "x" }));
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({
      ok: false,
      error: { code: "browser_tab_not_found" },
    });
  });

  test("agent tab limit: marked tabs count, and nothing is closed to make room (delta 175)", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    const opened = await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);
    for (const browserId of opened) {
      useBrowserProvenanceStore.getState().setKeepOpen({ browserId, keepOpen: "Report" });
    }

    harness.receive(newTab({ requestId: "over-limit", agentId: "agent-1" }));
    await flushAsyncWork();

    expect(harness.client.sentResponses.at(-1)?.payload).toMatchObject({
      requestId: "over-limit",
      ok: false,
      error: { code: "browser_denied" },
    });
    expect(harness.browser.unregisteredWorkspaceBrowsers).toEqual([]);
    for (const browserId of opened) expect(getBrowserRecord(browserId)).not.toBeNull();
  });

  test("agent tab limit (delta 160): closing one of the 20 frees a slot for the next open", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    const opened = await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);

    harness.receive({ ...browserCloseTabRequest(opened[3] ?? ""), requestId: "close-one" });
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({ requestId: "close-one", ok: true });

    harness.receive(newTab({ requestId: "after-close", agentId: "agent-1" }));
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({ requestId: "after-close", ok: true });
  });

  test("agent tab limit (delta 160): a person's open is never refused and a person's tab is not counted", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);

    // The phone's remote open arrives without an agent id.
    harness.receive(newTab({ requestId: "phone-open" }));
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({ requestId: "phone-open", ok: true });

    const fresh = new BrowserAutomationHandlerHarness();
    useBrowserStore.setState({ browsersById: {} });
    useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
    fresh.mount({ serverId: "server-1" });
    for (let index = 0; index < DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE + 2; index += 1) {
      fresh.receive(newTab({ requestId: `person-${index}` }));
      await flushAsyncWork();
    }
    fresh.receive(newTab({ requestId: "agent-after-people", agentId: "agent-1" }));
    await flushAsyncWork();
    expect(lastPayload(fresh)).toMatchObject({ requestId: "agent-after-people", ok: true });
    expect(fresh.client.sentResponses.every((response) => response.payload.ok)).toBe(true);
  });

  test("agent tab limit (delta 160): another workspace's agent tabs are not counted", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);

    harness.receive(
      newTab({
        requestId: "other-workspace",
        agentId: "agent-1",
        workspaceId: "wks_workspace_b",
      }),
    );
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({ requestId: "other-workspace", ok: true });
  });

  test("agent tab limit (delta 160): two concurrent opens at one free slot do not both pass", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.browser.agentTabLimitSetting = 2;
    harness.mount({ serverId: "server-1" });
    await openAgentTabs(harness, 1);

    harness.receive(newTab({ requestId: "race-a", agentId: "agent-1" }));
    harness.receive(newTab({ requestId: "race-b", agentId: "agent-2" }));
    await flushAsyncWork();

    const results = harness.client.sentResponses
      .map((response) => response.payload)
      .filter((payload) => payload.requestId.startsWith("race-"));
    expect(results.filter((payload) => payload.ok)).toHaveLength(1);
    expect(results.filter((payload) => !payload.ok)).toEqual([
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "browser_denied" }),
      }),
    ]);
    expect(Object.keys(useBrowserStore.getState().browsersById)).toHaveLength(2);
  });

  test("agent tab limit (delta 160): respects the limit setting and lists the caller's tabs first", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.browser.agentTabLimitSetting = 3;
    harness.mount({ serverId: "server-1" });
    const [otherTab] = await openAgentTabs(harness, 1, { agentId: "agent-2", prefix: "other" });
    const mine = await openAgentTabs(harness, 2, { prefix: "mine" });

    harness.receive(newTab({ requestId: "fourth", agentId: "agent-1" }));
    await flushAsyncWork();

    const refusal = lastPayload(harness);
    if (refusal.ok) throw new Error("Expected refusal");
    expect(refusal.error.message).toContain(
      "already has 3 open browser tabs opened by agents that nobody has looked at, and the limit is 3",
    );
    const listed = refusal.error.message.split("\n").slice(1);
    expect(listed.slice(0, 2).toSorted()).toEqual(
      [
        `- ${mine[0]} shop0.example (yours, opened 0 min ago)`,
        `- ${mine[1]} shop1.example (yours, opened 0 min ago)`,
      ].toSorted(),
    );
    expect(listed[2]).toBe(`- ${otherTab} shop0.example (agent agent-2, opened 0 min ago)`);
  });

  test("agent tab limit (delta 160): seen agent tabs are not counted or listed, and seeing one frees a slot", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.mount({ serverId: "server-1" });
    const opened = await openAgentTabs(harness, DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE);
    const seenTab = opened[2] ?? "";

    // A person had one of them on screen: it no longer holds a slot.
    useBrowserProvenanceStore.getState().humanUsed({ browserId: seenTab });
    harness.receive(newTab({ requestId: "after-seen", agentId: "agent-1" }));
    await flushAsyncWork();
    expect(lastPayload(harness)).toMatchObject({ requestId: "after-seen", ok: true });

    // The limit unseen plus 1 seen: the next open is refused and the seen tab is not listed.
    harness.receive(newTab({ requestId: "over-again", agentId: "agent-1" }));
    await flushAsyncWork();
    const refusal = lastPayload(harness);
    if (refusal.ok) throw new Error("Expected refusal");
    expect(refusal.error.message).toContain(
      `already has ${DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE} open browser tabs`,
    );
    expect(refusal.error.message.split("\n").slice(1)).toHaveLength(
      DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE,
    );
    expect(refusal.error.message).not.toContain(seenTab);
  });

  test("agent tab limit (delta 160): the refusal gives each tab's age and when another agent's tab may be closed", async () => {
    const harness = new BrowserAutomationHandlerHarness();
    harness.browser.agentTabLimitSetting = 2;
    harness.mount({ serverId: "server-1" });
    const [otherTab] = await openAgentTabs(harness, 1, { agentId: "agent-2", prefix: "other" });
    const [mine] = await openAgentTabs(harness, 1, { prefix: "mine" });
    const state = useBrowserProvenanceStore.getState();
    const other = state.provenanceByBrowserId[otherTab ?? ""];
    if (!other) throw new Error("Expected provenance");
    useBrowserProvenanceStore.setState({
      provenanceByBrowserId: {
        ...state.provenanceByBrowserId,
        [otherTab ?? ""]: { ...other, openedAt: Date.now() - 42 * 60_000 - 5_000 },
      },
    });

    harness.receive(newTab({ requestId: "third", agentId: "agent-1" }));
    await flushAsyncWork();

    const refusal = lastPayload(harness);
    if (refusal.ok) throw new Error("Expected refusal");
    expect(refusal.error.message).toContain(
      "Another agent's tab may be closed when that agent has finished or the tab was opened more than 30 minutes ago.",
    );
    expect(refusal.error.message.split("\n").slice(1)).toEqual([
      `- ${mine} shop0.example (yours, opened 0 min ago)`,
      `- ${otherTab} shop0.example (agent agent-2, opened 42 min ago)`,
    ]);
  });

  test("workspace list_tabs keeps the tab events the desktop host hands out (delta 92)", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    });
    if (!workspaceKey) throw new Error("workspace key");
    const browserId = useBrowserStore
      .getState()
      .createBrowser({ initialUrl: "https://one.example" });
    useWorkspaceLayoutStore.getState().openTabFocused(workspaceKey, { kind: "browser", browserId });
    const event = {
      type: "download_finished" as const,
      browserId: "tab-a",
      timestamp: 5,
      download: {
        fileName: "a.csv",
        path: "/Users/me/Downloads/Daseo/a.csv",
        state: "completed" as const,
        receivedBytes: 3,
      },
    };
    browser.browser.response = {
      requestId: "x",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
      events: [event],
    };
    browser.mount({ serverId: "server-1" });

    browser.receive(workspaceBrowserListRequest());
    await flushAsyncWork();

    expect(browser.client.payloadAt(0)).toMatchObject({
      ok: true,
      result: { command: "list_tabs" },
      events: [event],
    });
  });

  test("a tab a page opens lands in its own workspace, in the background, as its agent's (delta 187)", async () => {
    const browser = new BrowserAutomationHandlerHarness();
    let announce: (payload: unknown) => void = () => {};
    let watching = true;
    browser.mount({
      serverId: "server-1",
      host: {
        browser: browser.browser,
        events: {
          on: async (event: string, handler: (payload: unknown) => void) => {
            if (event === "browser-new-tab-request") announce = handler;
            return () => {
              watching = false;
            };
          },
        },
      },
    });
    const [sourceBrowserId] = await openAgentTabs(browser, 1);
    const workspaceKey = buildWorkspaceTabPersistenceKey({
      serverId: "server-1",
      workspaceId: "wks_workspace_a",
    })!;
    const browserIds = () =>
      useWorkspaceLayoutStore
        .getState()
        .getWorkspaceTabs(workspaceKey)
        .flatMap((tab) => (tab.target.kind === "browser" ? [tab.target.browserId] : []));
    const before = browserIds();

    announce({
      sourceBrowserId,
      url: "https://shop.example/voucher",
      workspaceId: "wks_workspace_a",
      byAgent: true,
      // The id the agent's click has already told the agent (delta 190).
      newBrowserId: "33333333-3333-4333-8333-333333333333",
    });
    const opened = browserIds().filter((id) => !before.includes(id));
    expect(opened).toEqual(["33333333-3333-4333-8333-333333333333"]);
    expect(getBrowserRecord(opened[0]!)?.url).toBe("https://shop.example/voucher");
    expect(useBrowserProvenanceStore.getState().provenanceByBrowserId[opened[0]!]).toMatchObject({
      openedBy: "agent",
      creatorAgentId: "agent-1",
      humanTouched: false,
    });

    // Another workspace's page, and a page nobody knows, open nothing here.
    for (const payload of [
      { sourceBrowserId, url: "https://shop.example/", workspaceId: "wks_other" },
      { sourceBrowserId: "gone", url: "https://shop.example/", workspaceId: "wks_workspace_a" },
    ]) {
      announce(payload);
    }
    expect(browserIds()).toHaveLength(before.length + 1);
    browser.unmount();
    await flushAsyncWork();
    expect(watching).toBe(false);
  });
});
