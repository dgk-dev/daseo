import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { getDesktopHost, type DesktopHostBridge } from "@/desktop/host";
import {
  ensureResidentBrowserWebview as ensureResidentBrowserWebviewDefault,
  waitForBrowserRegistration as waitForBrowserRegistrationDefault,
  getPresentedBrowserPaneSize,
  getResidentBrowserWebview,
  isBrowserRegistering,
  removeResidentBrowserWebview,
  resizeResidentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import {
  adoptWorkspaceBrowser,
  createFixedBrowserViewport,
  createWorkspaceBrowser,
  DEFAULT_BROWSER_URL,
  getBrowserRecord,
  useBrowserStore,
} from "@/desktop/browser/store";
import {
  collectAllTabs,
  getFocusedBrowserId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useBrowserProvenanceStore } from "@/desktop/browser/provenance";
import {
  isFinishedCreatorUpdate,
  isWorkingSnapshot,
  mountBrowserAutoCloseSweeper,
  type BrowserAutoCloseCreatorSnapshot,
} from "@/desktop/browser/provenance/sweeper";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import {
  countUnseenTabsOpenedByAgent,
  listUnseenAgentOpenedTabs,
} from "@/desktop/browser/provenance/state";
import { logBrowserTabStage } from "@/desktop/browser/tab-stage-log";
import {
  isHandledByWorkspaceScreen,
  readDesktopBrowserNewTabRequest,
} from "@/desktop/browser/new-tab-requests";
import { installPressGuard } from "./press-guard";
import { noteScreenshotFollowsPane } from "./screenshot-viewport";
import { withWholeTabDrawn } from "./whole-tab-drawing";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;
type BrowserAutomationResponsePayload = BrowserAutomationExecuteResponse["payload"];
type BrowserAutomationFailurePayload = Extract<BrowserAutomationResponsePayload, { ok: false }>;
type BrowserAutomationSuccessPayload = Extract<BrowserAutomationResponsePayload, { ok: true }>;
type BrowserAutomationListTabsResult = Extract<
  BrowserAutomationSuccessPayload["result"],
  { command: "list_tabs" }
>;
type BrowserAutomationTabInfo = BrowserAutomationListTabsResult["tabs"][number];
type BrowserAutomationErrorCode = BrowserAutomationFailurePayload["error"]["code"];

type AgentUpdateMessage = Extract<SessionOutboundMessage, { type: "agent_update" }>;
type AgentGoneMessage = Extract<
  SessionOutboundMessage,
  { type: "agent_archived" | "agent_deleted" }
>;

interface BrowserAutomationClient {
  on(
    type: "browser.automation.execute.request",
    handler: (message: BrowserAutomationExecuteRequest) => void,
  ): () => void;
  on(type: "agent_update", handler: (message: AgentUpdateMessage) => void): () => void;
  on(
    type: "agent_archived" | "agent_deleted",
    handler: (message: AgentGoneMessage) => void,
  ): () => void;
  sendBrowserAutomationExecuteResponse(response: BrowserAutomationExecuteResponse): void;
  sendBrowserStreamFrame?(input: {
    browserId: string;
    seq: number;
    width: number;
    height: number;
    dataBase64: string;
  }): void;
  /** Delta 98: the daemon's record of an agent (archived ones included), for the tab auto-close. */
  fetchAgent?(agentId: string): Promise<{ agent: BrowserAutoCloseCreatorSnapshot } | null>;
  /** Delta 175: the agents a finished scheduled run started, to see whether one still works. */
  fetchAgents?(options: {
    filter: { labels: Record<string, string>; includeArchived: boolean };
  }): Promise<{ entries: Array<{ agent: BrowserAutoCloseCreatorSnapshot }> }>;
}

function isBrowserStreamFramePayload(payload: unknown): payload is {
  browserId: string;
  seq: number;
  width: number;
  height: number;
  dataBase64: string;
} {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const frame = payload as Record<string, unknown>;
  return (
    typeof frame.browserId === "string" &&
    typeof frame.seq === "number" &&
    typeof frame.width === "number" &&
    typeof frame.height === "number" &&
    typeof frame.dataBase64 === "string"
  );
}

export interface BrowserAutomationHandlerOptions {
  client: BrowserAutomationClient;
  serverId?: string;
  getHost?: () => DesktopHostBridge | null;
  ensureResidentBrowserWebview?: typeof ensureResidentBrowserWebviewDefault;
  /** Delta 123: resolves when main has registered a tab's guest (resident-webviews.ts). */
  waitForBrowserRegistration?: typeof waitForBrowserRegistrationDefault;
  registrationWaitTimeoutMs?: number;
  hostStallCheckAfterMs?: number;
  hostPingTimeoutMs?: number;
}

/**
 * Daseo delta 92. A request the desktop host has not answered after this long gets a ping to
 * the app's main process, and again at the same interval while it stays unanswered. A main
 * process blocked in a system call (a keychain prompt held it 85+ minutes after the 0.5.105
 * swap) answers no command; the agent then heard only the daemon's 15-second "did not respond".
 */
export const BROWSER_HOST_STALL_CHECK_AFTER_MS = 5_000;
/** How long a ping may take before the main process counts as not responding. */
export const BROWSER_HOST_PING_TIMEOUT_MS = 2_000;

export function mountBrowserAutomationHandler(
  options: BrowserAutomationHandlerOptions,
): () => void {
  installPressGuard();
  const getHost = options.getHost ?? getDesktopHost;
  const sendStreamFrame = options.client.sendBrowserStreamFrame?.bind(options.client);
  const unsubscribeStreamFrames =
    sendStreamFrame && getHost()?.browser?.onStreamFrame
      ? getHost()?.browser?.onStreamFrame?.((payload) => {
          if (isBrowserStreamFramePayload(payload)) {
            sendStreamFrame(payload);
          }
        })
      : undefined;
  const unsubscribe = options.client.on("browser.automation.execute.request", (request) => {
    void handleBrowserAutomationRequest({
      client: options.client,
      getHost,
      request,
      serverId: options.serverId,
      ensureResidentBrowserWebview:
        options.ensureResidentBrowserWebview ?? ensureResidentBrowserWebviewDefault,
      waitForBrowserRegistration:
        options.waitForBrowserRegistration ?? waitForBrowserRegistrationDefault,
      ...(options.registrationWaitTimeoutMs !== undefined
        ? { registrationWaitTimeoutMs: options.registrationWaitTimeoutMs }
        : {}),
      hostStallCheckAfterMs: options.hostStallCheckAfterMs ?? BROWSER_HOST_STALL_CHECK_AFTER_MS,
      hostPingTimeoutMs: options.hostPingTimeoutMs ?? BROWSER_HOST_PING_TIMEOUT_MS,
    });
  });
  const unsubscribeNewTabs = watchBackgroundNewTabs(options, getHost());
  // Delta 98: the desktop app closes agent-opened tabs nobody looked at (on by default, delta 160).
  const fetchAgent = options.client.fetchAgent?.bind(options.client);
  const fetchAgents = options.client.fetchAgents?.bind(options.client);
  const unmountAutoClose =
    options.serverId && fetchAgent && getHost()?.browser?.autoCloseCheck
      ? mountBrowserAutoCloseSweeper({
          serverId: options.serverId,
          fetchAgent: async (agentId) => (await fetchAgent(agentId))?.agent ?? null,
          ...(fetchAgents
            ? {
                hasWorkingSubagents: async (agentId: string) => {
                  const { entries } = await fetchAgents({
                    filter: {
                      labels: { [PARENT_AGENT_ID_LABEL]: agentId },
                      includeArchived: false,
                    },
                  });
                  return entries.some((entry) => isWorkingSnapshot(entry.agent));
                },
              }
            : {}),
          onAgentDone: (listener) => watchAgentsDone(options.client, listener),
          getBrowserHost: () => getHost()?.browser,
          closeTab: (input) =>
            removeWorkspaceBrowserTab({ ...input, browserHost: getHost()?.browser }),
        })
      : undefined;
  return () => {
    unmountAutoClose?.();
    unsubscribeNewTabs();
    unsubscribeStreamFrames?.();
    unsubscribe();
  };
}

/** Delta 175: calls back when the daemon says an agent was archived, deleted, or finished its run. */
function watchAgentsDone(
  client: BrowserAutomationClient,
  listener: (agentId: string) => void,
): () => void {
  const subscriptions = [
    client.on("agent_update", ({ payload }) => {
      if (payload.kind === "remove") listener(payload.agentId);
      else if (isFinishedCreatorUpdate(payload.agent)) listener(payload.agent.id);
    }),
    client.on("agent_archived", ({ payload }) => listener(payload.agentId)),
    client.on("agent_deleted", ({ payload }) => listener(payload.agentId)),
  ];
  return () => {
    for (const unsubscribe of subscriptions) unsubscribe();
  };
}

export function mountBrowserAutomationDaemonClientHandler(
  client: unknown,
  options?: { serverId?: string },
): () => void {
  return mountBrowserAutomationHandler({
    client: client as BrowserAutomationClient,
    ...(options?.serverId ? { serverId: options.serverId } : {}),
  });
}

interface BrowserAutomationRequestContext {
  getHost: () => DesktopHostBridge | null;
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  waitForBrowserRegistration: typeof waitForBrowserRegistrationDefault;
  registrationWaitTimeoutMs?: number;
}

async function handleBrowserAutomationRequest(
  params: BrowserAutomationRequestContext & {
    client: BrowserAutomationHandlerOptions["client"];
    hostStallCheckAfterMs: number;
    hostPingTimeoutMs: number;
  },
): Promise<void> {
  const { client, request } = params;
  // Every request is answered exactly once: with its result, its error, or, when the app's main
  // process stops answering, with a failure that says so (delta 91, delta 92).
  const payload = await answerUnlessHostStalls({
    requestId: request.requestId,
    work: resolveBrowserAutomationRequest(params),
    ping: params.getHost()?.browser?.ping,
    checkAfterMs: params.hostStallCheckAfterMs,
    pingTimeoutMs: params.hostPingTimeoutMs,
  });
  client.sendBrowserAutomationExecuteResponse({
    type: "browser.automation.execute.response",
    payload,
  });
}

async function resolveBrowserAutomationRequest(
  params: BrowserAutomationRequestContext,
): Promise<BrowserAutomationResponsePayload> {
  const {
    getHost,
    request,
    serverId,
    ensureResidentBrowserWebview,
    waitForBrowserRegistration,
    registrationWaitTimeoutMs,
  } = params;
  const browserHost = getHost()?.browser;
  const executeAutomationCommand = browserHost?.executeAutomationCommand;
  recordBrowserCommandUse(request);

  try {
    if (request.command.command === "list_tabs" && serverId && request.workspaceId) {
      return await listWorkspaceBrowserTabsForRequest({ request, serverId, browserHost });
    }

    if (request.command.command === "new_tab") {
      return await openBrowserTabForRequest({
        request,
        serverId,
        browserHost,
        ensureResidentBrowserWebview,
        waitForBrowserRegistration,
        ...(registrationWaitTimeoutMs !== undefined ? { registrationWaitTimeoutMs } : {}),
      });
    }

    if (request.command.command === "keep_tab") {
      return keepBrowserTabForRequest({ request, serverId });
    }

    if (request.command.command === "resize") {
      return await resizeBrowserTabForRequest({ request, serverId, browserHost });
    }

    if (request.command.command === "close_tab") {
      return await closeBrowserTabForRequest({ request, serverId, browserHost });
    }

    if (!executeAutomationCommand) {
      return browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_unsupported",
        message: "Browser automation is not available in this app runtime.",
      });
    }

    await materializeWorkspaceBrowserForCommand({
      request,
      serverId,
      executeAutomationCommand,
      ensureResidentBrowserWebview,
      waitForBrowserRegistration,
      ...(registrationWaitTimeoutMs !== undefined ? { registrationWaitTimeoutMs } : {}),
    });
    if (request.command.command !== "screenshot") {
      return normalizeBridgePayload(request.requestId, await executeAutomationCommand(request));
    }
    const { browserId } = request.command.args;
    const payload = normalizeBridgePayload(
      request.requestId,
      await withWholeTabDrawn(browserId, () => executeAutomationCommand(request)),
    );
    return noteScreenshotFollowsPane(payload, {
      viewport: getBrowserRecord(browserId)?.viewport ?? null,
      presentedPaneSize: getPresentedBrowserPaneSize(browserId),
    });
  } catch (error) {
    return normalizeThrownBridgeError(request.requestId, error);
  }
}

/**
 * Daseo delta 98: who used which tab. Agent tools send their agent id; the phone's remote open,
 * stream, and stream input reach here without one, so a command with no agent id on a tab counts
 * as a person using it. That errs toward keeping tabs: an agent command that lost its id only
 * marks a tab seen.
 */
function recordBrowserCommandUse(request: BrowserAutomationExecuteRequest): void {
  const args = request.command.args as { browserId?: unknown } | undefined;
  const browserId = typeof args?.browserId === "string" ? args.browserId : undefined;
  const provenance = useBrowserProvenanceStore.getState();
  if (request.agentId) {
    provenance.agentCommanded({ agentId: request.agentId, ...(browserId ? { browserId } : {}) });
  } else if (browserId) {
    provenance.humanUsed({ browserId });
  }
}

/**
 * Resolves with the request's own answer, unless the app's main process stops answering
 * first. While the answer is outstanding the main process is pinged every `checkAfterMs`; a
 * ping without a reply in `pingTimeoutMs` ends the wait with a failure naming the stall, and the
 * late answer is dropped. A slow command whose main process keeps answering pings is never cut
 * short. Hosts without a ping (older builds, tests) keep today's behavior.
 */
async function answerUnlessHostStalls(params: {
  requestId: string;
  work: Promise<BrowserAutomationResponsePayload>;
  ping: (() => Promise<unknown>) | undefined;
  checkAfterMs: number;
  pingTimeoutMs: number;
}): Promise<BrowserAutomationResponsePayload> {
  const { ping } = params;
  if (!ping) {
    return params.work;
  }
  let answered = false;
  const work = params.work.finally(() => {
    answered = true;
  });
  const stalled = watchForHostStall({
    ping,
    isAnswered: () => answered,
    checkAfterMs: params.checkAfterMs,
    pingTimeoutMs: params.pingTimeoutMs,
  });
  return Promise.race([
    work,
    stalled.then((isStalled) =>
      isStalled ? browserHostUnresponsiveFailure(params.requestId, params.pingTimeoutMs) : work,
    ),
  ]);
}

/** Resolves true when a ping went unanswered before the request was; false once it was answered. */
async function watchForHostStall(params: {
  ping: () => Promise<unknown>;
  isAnswered: () => boolean;
  checkAfterMs: number;
  pingTimeoutMs: number;
}): Promise<boolean> {
  for (;;) {
    await delay(params.checkAfterMs);
    if (params.isAnswered()) return false;
    if (!(await pingWithin(params.ping, params.pingTimeoutMs))) return !params.isAnswered();
  }
}

/** True when the ping settles in time; a rejected ping still proves the main process answers. */
async function pingWithin(ping: () => Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const answered = Promise.resolve()
    .then(ping)
    .then(
      () => true as const,
      () => true as const,
    );
  try {
    return await Promise.race([answered, expired]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function browserHostUnresponsiveFailure(
  requestId: string,
  pingTimeoutMs: number,
): BrowserAutomationFailurePayload {
  return {
    requestId,
    ok: false,
    error: {
      code: "browser_timeout",
      message:
        `The Daseo desktop app is not responding: its main process did not answer a ping within ${pingTimeoutMs}ms, so no browser command can run. ` +
        "A macOS dialog waiting on the Mac (a keychain or permission prompt) is the usual cause. Retry after it is answered.",
      retryable: true,
      hostUnresponsive: true,
    },
  };
}

/**
 * A layout tab that no pane has shown since launch has no webview yet: listing reports it from
 * the persisted layout and browser store without starting a renderer for it (delta 2). The first
 * command aimed at it creates that one guest and waits for main to register it, the same wait a
 * new tab uses, so the command meets a live page.
 */
async function materializeWorkspaceBrowserForCommand(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  executeAutomationCommand: (
    request: BrowserAutomationExecuteRequest,
  ) => Promise<BrowserAutomationResponsePayload>;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  waitForBrowserRegistration: typeof waitForBrowserRegistrationDefault;
  registrationWaitTimeoutMs?: number;
}): Promise<void> {
  const { request, serverId } = params;
  const workspaceId = request.workspaceId;
  const args = request.command.args as { browserId?: unknown } | undefined;
  const browserId = typeof args?.browserId === "string" ? args.browserId : null;
  if (!serverId || !workspaceId || !browserId || request.command.command === "stream_stop") {
    return;
  }
  const browser = getBrowserRecord(browserId);
  // A tab a page just opened has its webview, which main may not have registered yet (delta 190).
  const registering = isBrowserRegistering(browserId);
  if (
    !browser ||
    (getResidentBrowserWebview(browserId) !== null && !registering) ||
    !findWorkspaceBrowserTab({ serverId, workspaceId, browserId })
  ) {
    return;
  }
  params.ensureResidentBrowserWebview({ browserId, workspaceId, url: browser.url });
  logBrowserTabStage("materialize webview inserted", { browserId, requestId: request.requestId });
  // A guest that misses the deadline still gets the command, which then reports the tab missing.
  const registration = await params.waitForBrowserRegistration(browserId, {
    timeoutMs: params.registrationWaitTimeoutMs ?? BROWSER_REGISTRATION_TIMEOUT_MS,
  });
  if (!registration.ok) {
    logBrowserTabStage("materialize registration failed", {
      browserId,
      requestId: request.requestId,
      stage: registration.stage,
      reason: registration.reason,
      ms: registration.elapsedMs,
    });
  }
}

async function listWorkspaceBrowserTabsForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost } = params;
  const workspaceId = request.workspaceId;
  if (!workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot list browser tabs without a workspace context.",
    });
  }
  if (!useWorkspaceLayoutStore.persist.hasHydrated() || !useBrowserStore.persist.hasHydrated()) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_timeout",
      message: "Browser tab state is still restoring on the desktop host.",
      retryable: true,
    });
  }

  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const layout = workspaceKey
    ? useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey]
    : null;
  if (!layout) {
    return {
      requestId: request.requestId,
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    };
  }

  const layoutActiveBrowserId = getFocusedBrowserId(layout);
  const seen = new Set<string>();
  const layoutTabs = collectAllTabs(layout.root).flatMap((tab) => {
    if (tab.target.kind !== "browser" || seen.has(tab.target.browserId)) return [];
    const { browserId } = tab.target;
    seen.add(browserId);
    let browser = getBrowserRecord(browserId);
    if (!browser) {
      adoptWorkspaceBrowser(browserId);
      browser = getBrowserRecord(browserId);
    }
    if (!browser) return [];

    return [
      {
        browserId,
        workspaceId,
        url: browser.url,
        title: browser.title,
        isActive: browserId === layoutActiveBrowserId,
        isLoading: browser.isLoading,
        canGoBack: browser.canGoBack,
        canGoForward: browser.canGoForward,
      },
    ];
  });

  let liveTabs: BrowserAutomationTabInfo[] = [];
  let events: BrowserAutomationSuccessPayload["events"];
  if (browserHost?.executeAutomationCommand) {
    try {
      const livePayload = await browserHost.executeAutomationCommand(request);
      // Delta 92: the desktop host hands the agent's tab events out once; keep them.
      events = livePayload.events;
      if (livePayload.ok && livePayload.result.command === "list_tabs") {
        liveTabs = livePayload.result.tabs.filter(
          (tab) => !tab.workspaceId || tab.workspaceId === workspaceId,
        );
      }
    } catch {
      // Persisted layout tabs remain usable while the Electron target registry reattaches.
    }
  }

  const liveByBrowserId = new Map(liveTabs.map((tab) => [tab.browserId, tab]));
  const liveHasActiveTarget = liveTabs.some((tab) => tab.isActive);
  const tabs: BrowserAutomationTabInfo[] = [];
  for (const layoutTab of layoutTabs) {
    const liveRoot = liveByBrowserId.get(layoutTab.browserId);
    tabs.push(
      liveRoot
        ? {
            ...layoutTab,
            ...liveRoot,
            workspaceId,
            isActive: liveRoot.isActive,
          }
        : {
            ...layoutTab,
            isActive: liveHasActiveTarget ? false : layoutTab.isActive,
          },
    );
    for (const candidate of liveTabs) {
      if (candidate.kind === "popup" && candidate.rootBrowserId === layoutTab.browserId) {
        tabs.push(candidate);
      }
    }
  }

  return {
    requestId: request.requestId,
    ok: true,
    result: {
      command: "list_tabs",
      tabs,
      ...unseenAgentTabHint(
        request.agentId,
        layoutTabs.map((tab) => tab.browserId),
      ),
    },
    ...(events && events.length > 0 ? { events } : {}),
  };
}

const UNSEEN_AGENT_TAB_HINT_THRESHOLD = 3;

/** Delta 98: a nudge, past three, to close tabs the agent opened that nobody looked at. */
function unseenAgentTabHint(
  agentId: string | undefined,
  browserIds: readonly string[],
): { unseenOpenedByAgent?: number } {
  if (!agentId) return {};
  const unseenOpenedByAgent = countUnseenTabsOpenedByAgent(useBrowserProvenanceStore.getState(), {
    agentId,
    browserIds,
  });
  return unseenOpenedByAgent > UNSEEN_AGENT_TAB_HINT_THRESHOLD ? { unseenOpenedByAgent } : {};
}

async function resizeBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "resize" }
  >;
  const browserId = command.args.browserId;
  const workspaceId = request.workspaceId;
  const browser = getBrowserRecord(browserId);
  if (browser) {
    if (serverId && workspaceId && !findWorkspaceBrowserTab({ serverId, workspaceId, browserId })) {
      return browserTabNotFound(request.requestId, browserId);
    }
    const dimensions = resizeResidentBrowserWebview({
      browserId,
      width: command.args.width,
      height: command.args.height,
    });
    if (!dimensions) {
      return browserTabNotFound(request.requestId, browserId);
    }
    useBrowserStore
      .getState()
      .setBrowserViewport(
        browserId,
        createFixedBrowserViewport(dimensions.width, dimensions.height),
      );
    const settledDimensions =
      (await settleResidentBrowserResize({
        browserId,
        width: dimensions.width,
        height: dimensions.height,
      })) ?? dimensions;
    const taken = await browserHost?.settleTabSize?.({ browserId, ...settledDimensions });
    const size = `${settledDimensions.width}x${settledDimensions.height}`;
    if (taken === "not-applied" || taken === "unknown") {
      return browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_timeout",
        message:
          taken === "not-applied"
            ? `The tab did not take the size ${size}; its page still has the old one. Retry browser_resize.`
            : `The tab was given the size ${size}, but its page did not answer whether it has it (a dialog holds the page, or its script is busy). Answer the dialog or wait, then retry browser_resize.`,
        retryable: true,
      });
    }
    return applyResizeEmulation({
      request,
      browserHost,
      sized: browserResizeSuccess(request.requestId, browserId, settledDimensions),
    });
  }

  if (workspaceId && browserHost?.resizePopupTarget) {
    const dimensions = await browserHost.resizePopupTarget({
      browserId,
      workspaceId,
      width: command.args.width,
      height: command.args.height,
    });
    if (dimensions) {
      return applyResizeEmulation({
        request,
        browserHost,
        sized: browserResizeSuccess(request.requestId, browserId, dimensions),
      });
    }
  }
  return browserTabNotFound(request.requestId, browserId);
}

// Browsers whose last resize turned device emulation on; a plain resize of one
// of them goes to the desktop host too, to turn it off.
const emulatedBrowserIds = new Set<string>();

// The webview size is the app's; the device emulation (touch, DPR, user agent)
// is a CDP override the desktop host applies to the same tab.
async function applyResizeEmulation(params: {
  request: BrowserAutomationExecuteRequest;
  browserHost: DesktopHostBridge["browser"] | undefined;
  sized: BrowserAutomationResponsePayload;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, browserHost, sized } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "resize" }
  >;
  const { browserId, mobile, userAgent, deviceScaleFactor } = command.args;
  const wantsEmulation =
    mobile !== undefined || userAgent !== undefined || deviceScaleFactor !== undefined;
  if (!sized.ok || (!wantsEmulation && !emulatedBrowserIds.has(browserId))) {
    return sized;
  }
  if (!browserHost?.executeAutomationCommand) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Device emulation needs the desktop browser host.",
    });
  }
  let emulated: BrowserAutomationResponsePayload;
  try {
    emulated = await browserHost.executeAutomationCommand(request);
  } catch (error) {
    return normalizeThrownBridgeError(request.requestId, error);
  }
  if (!emulated.ok) {
    return emulated;
  }
  if (emulated.result.command !== "resize" || sized.result.command !== "resize") {
    return sized;
  }
  if (emulated.result.emulation) {
    emulatedBrowserIds.add(browserId);
  } else {
    emulatedBrowserIds.delete(browserId);
  }
  return {
    ...sized,
    result: {
      ...sized.result,
      ...(emulated.result.emulation ? { emulation: emulated.result.emulation } : {}),
    },
  };
}

async function settleResidentBrowserResize(input: {
  browserId: string;
  width: number;
  height: number;
}): Promise<{ width: number; height: number } | null> {
  let dimensions: { width: number; height: number } | null = null;
  for (let frame = 0; frame < 2; frame += 1) {
    await waitForBrowserPresentationFrame();
    dimensions = resizeResidentBrowserWebview(input);
  }
  return dimensions;
}

async function waitForBrowserPresentationFrame(): Promise<void> {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    return;
  }
  // A hidden window draws no frame and runs its timers once a second (delta 182).
  if (globalThis.document?.visibilityState === "hidden") {
    return;
  }
  await Promise.race([
    new Promise<void>((resolve) => globalThis.requestAnimationFrame(() => resolve())),
    delay(50),
  ]);
}

function browserResizeSuccess(
  requestId: string,
  browserId: string,
  dimensions: { width: number; height: number },
): BrowserAutomationResponsePayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "resize",
      browserId,
      width: dimensions.width,
      height: dimensions.height,
    },
  };
}

function browserTabNotFound(requestId: string, browserId: string): BrowserAutomationFailurePayload {
  return browserAutomationFailure({
    requestId,
    code: "browser_tab_not_found",
    message: `No browser tab found for ID: ${browserId}`,
  });
}

/** Delta 175: marks a tab of the agent's workspace to stay for the user, or removes the mark. */
function keepBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
}): BrowserAutomationResponsePayload {
  const { request, serverId } = params;
  const { browserId, keepOpen } = (
    request.command as Extract<BrowserAutomationExecuteRequest["command"], { command: "keep_tab" }>
  ).args;
  if (
    !serverId ||
    !findWorkspaceBrowserTab({ serverId, workspaceId: request.workspaceId, browserId })
  ) {
    return browserTabNotFound(request.requestId, browserId);
  }
  useBrowserProvenanceStore
    .getState()
    .setKeepOpen({ browserId, ...(keepOpen ? { keepOpen } : {}) });
  return {
    requestId: request.requestId,
    ok: true,
    result: { command: "keep_tab", browserId, ...(keepOpen ? { keepOpen } : {}) },
  };
}

async function closeBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "close_tab" }
  >;
  const browserId = command.args.browserId;
  const workspaceId = request.workspaceId;
  const workspaceTab = serverId
    ? findWorkspaceBrowserTab({ serverId, workspaceId, browserId })
    : null;
  if (!serverId || !workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot close a browser tab without a workspace context.",
    });
  }
  if (workspaceTab && getBrowserRecord(browserId)) {
    await removeWorkspaceBrowserTab({ ...workspaceTab, browserId, browserHost });
    return {
      requestId: request.requestId,
      ok: true,
      result: { command: "close_tab", browserId },
    };
  }

  const closedPopup = await browserHost?.closePopupTarget?.({
    browserId,
    workspaceId,
    by: "agent",
  });
  if (closedPopup) {
    return {
      requestId: request.requestId,
      ok: true,
      result: { command: "close_tab", browserId },
    };
  }
  return browserAutomationFailure({
    requestId: request.requestId,
    code: "browser_tab_not_found",
    message: `No browser tab found for ID: ${browserId}`,
  });
}

/**
 * Removes a regular browser tab everywhere the app keeps it: the workspace layout, the browser
 * record and its provenance, the resident webview, and main's registry. Shared by
 * browser_close_tab and the agent-tab auto-close (delta 98).
 */
export async function removeWorkspaceBrowserTab(input: {
  workspaceKey: string;
  tabId: string;
  browserId: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<void> {
  useWorkspaceLayoutStore.getState().closeTab(input.workspaceKey, input.tabId);
  useBrowserStore.getState().removeBrowser(input.browserId);
  useBrowserProvenanceStore.getState().forget(input.browserId);
  removeResidentBrowserWebview(input.browserId);
  await input.browserHost?.unregisterWorkspaceBrowser?.(input.browserId);
}

function findWorkspaceBrowserTab(input: {
  serverId: string;
  workspaceId: string | undefined;
  browserId: string;
}): { workspaceKey: string; tabId: string } | null {
  if (!input.workspaceId) {
    return null;
  }
  const workspaceKey = buildWorkspaceTabPersistenceKey({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  if (!workspaceKey) {
    return null;
  }
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  const tab = layout
    ? collectAllTabs(layout.root).find((candidate) => {
        return (
          candidate.target.kind === "browser" && candidate.target.browserId === input.browserId
        );
      })
    : null;
  return tab ? { workspaceKey, tabId: tab.tabId } : null;
}

function watchBackgroundNewTabs(
  options: BrowserAutomationHandlerOptions,
  host: DesktopHostBridge | null,
): () => void {
  const { serverId } = options;
  if (!serverId) return () => {};
  const subscription = host?.events?.on?.("browser-new-tab-request", (payload) =>
    openRequestedTabInBackground({
      payload,
      serverId,
      ensureResidentBrowserWebview:
        options.ensureResidentBrowserWebview ?? ensureResidentBrowserWebviewDefault,
    }),
  );
  return () => {
    void Promise.resolve(subscription).then((dispose) => dispose?.());
  };
}

/**
 * Daseo delta 187: a tab a page opened for itself, when no workspace screen takes it: the page's
 * workspace is not on screen, or an agent's input opened it. It belongs to the agent that was
 * working in the page, so it closes with that agent's other unseen tabs.
 */
function openRequestedTabInBackground(input: {
  payload: unknown;
  serverId: string;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
}): void {
  const request = readDesktopBrowserNewTabRequest(input.payload);
  if (!request?.workspaceId || isHandledByWorkspaceScreen(input.payload)) return;
  const source = findWorkspaceBrowserTab({
    serverId: input.serverId,
    workspaceId: request.workspaceId,
    browserId: request.sourceBrowserId,
  });
  if (!source) return;
  const { browserId, url } = createWorkspaceBrowser({
    initialUrl: request.url,
    browserId: request.newBrowserId,
  });
  useWorkspaceLayoutStore
    .getState()
    .openTabInBackground(source.workspaceKey, { kind: "browser", browserId });
  const provenance = useBrowserProvenanceStore.getState();
  const agentId = provenance.provenanceByBrowserId[request.sourceBrowserId]?.lastAgentId;
  if (request.byAgent && agentId) provenance.agentOpened({ browserId, agentId });
  input.ensureResidentBrowserWebview({ browserId, workspaceId: request.workspaceId, url });
  logBrowserTabStage("page opened a tab in the background", {
    browserId,
    workspaceId: request.workspaceId,
  });
}

async function openBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  waitForBrowserRegistration: typeof waitForBrowserRegistrationDefault;
  registrationWaitTimeoutMs?: number;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost, ensureResidentBrowserWebview } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "new_tab" }
  >;
  const workspaceId = request.workspaceId;
  const startedAt = Date.now();
  logBrowserTabStage("new_tab received", {
    requestId: request.requestId,
    workspaceId,
    url: command.args.url,
  });
  if (!serverId || !workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }

  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  if (!workspaceKey) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }
  // Delta 160: an agent's open is checked against the workspace's agent-tab limit. The limit is
  // read first; from the count to the provenance record below nothing awaits, so the check and
  // the reservation are one step and concurrent opens cannot both take the last slot.
  const agentTabLimit = request.agentId ? await readAgentTabLimit(browserHost) : null;
  if (request.agentId && agentTabLimit !== null) {
    const refusal = refuseAgentTabOverLimit({
      requestId: request.requestId,
      agentId: request.agentId,
      workspaceKey,
      limit: agentTabLimit,
    });
    if (refusal) {
      logBrowserTabStage("new_tab refused over agent tab limit", {
        requestId: request.requestId,
        workspaceId,
        limit: agentTabLimit,
      });
      return refusal;
    }
  }

  const url = command.args.url ?? DEFAULT_BROWSER_URL;
  const { browserId, url: normalizedUrl } = createWorkspaceBrowser({ initialUrl: url });
  const tabId = useWorkspaceLayoutStore.getState().openTabInBackground(workspaceKey, {
    kind: "browser",
    browserId,
  });
  // Delta 98: an agent's tab starts unseen; one the phone opened (no agent id) was a person's.
  // Recorded with the layout tab (delta 160) so it holds its slot while it registers; a failed
  // open forgets it again.
  if (request.agentId) {
    useBrowserProvenanceStore.getState().agentOpened({
      browserId,
      agentId: request.agentId,
      ...(command.args.keepOpen ? { keepOpen: command.args.keepOpen } : {}),
    });
  } else {
    useBrowserProvenanceStore.getState().humanOpened({ browserId });
  }
  const stageFields = () => ({
    browserId,
    requestId: request.requestId,
    ms: Date.now() - startedAt,
  });
  logBrowserTabStage("new_tab layout tab created", { ...stageFields(), tabId });

  try {
    if (browserHost?.executeAutomationCommand) {
      ensureResidentBrowserWebview({ browserId, workspaceId, url: normalizedUrl });
      logBrowserTabStage("new_tab webview inserted", stageFields());
      const failure = await confirmBrowserRegistration({
        request,
        browserId,
        workspaceId,
        executeAutomationCommand: browserHost.executeAutomationCommand,
        waitForBrowserRegistration: params.waitForBrowserRegistration,
        timeoutMs: params.registrationWaitTimeoutMs ?? BROWSER_REGISTRATION_TIMEOUT_MS,
      });
      if (failure) {
        logBrowserTabStage("new_tab failed", { ...stageFields(), stage: failure.stage });
        await rollbackFailedBrowserTabOpen({ browserHost, browserId, workspaceKey, tabId });
        logBrowserTabStage("new_tab rolled back", stageFields());
        return browserAutomationFailure({
          requestId: request.requestId,
          code: failure.code,
          message: `Browser tab ${browserId} did not open: ${failure.message} Try browser_new_tab again.`,
          retryable: true,
        });
      }
    }
  } catch (error) {
    logBrowserTabStage("new_tab failed", {
      ...stageFields(),
      stage: "bridge error",
      reason: error instanceof Error ? error.message : String(error),
    });
    await rollbackFailedBrowserTabOpen({ browserHost, browserId, workspaceKey, tabId });
    logBrowserTabStage("new_tab rolled back", stageFields());
    throw error;
  }

  logBrowserTabStage("new_tab ok", stageFields());
  return {
    requestId: request.requestId,
    ok: true,
    result: { command: "new_tab", browserId, workspaceId, url: normalizedUrl },
  };
}

async function rollbackFailedBrowserTabOpen(input: {
  browserHost: DesktopHostBridge["browser"] | undefined;
  browserId: string;
  workspaceKey: string;
  tabId: string | null;
}): Promise<void> {
  if (input.tabId) {
    useWorkspaceLayoutStore.getState().closeTab(input.workspaceKey, input.tabId);
  }
  useBrowserStore.getState().removeBrowser(input.browserId);
  useBrowserProvenanceStore.getState().forget(input.browserId);
  removeResidentBrowserWebview(input.browserId);
  try {
    await input.browserHost?.unregisterWorkspaceBrowser?.(input.browserId);
  } catch {
    // The local stores and guest are already gone. Registry destruction is
    // best-effort so a cleanup error never masks the original open failure.
  }
}

/** Delta 160: the limit when the desktop host does not report `browser.maxAgentTabsPerWorkspace`. */
export const DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE = 20;

async function readAgentTabLimit(
  browserHost: DesktopHostBridge["browser"] | undefined,
): Promise<number> {
  try {
    const limit = await browserHost?.agentTabLimit?.();
    if (typeof limit === "number" && Number.isInteger(limit) && limit >= 1) {
      return limit;
    }
  } catch {
    // An unreadable setting falls back to the default; the limit always applies to agents.
  }
  return DEFAULT_MAX_AGENT_TABS_PER_WORKSPACE;
}

/**
 * Delta 160: the refusal for an agent's browser_new_tab when the workspace already holds
 * `limit` open tabs opened by agents, or null when there is room. Synchronous on purpose: the
 * caller records the new tab right after it without awaiting anything in between.
 */
function refuseAgentTabOverLimit(input: {
  requestId: string;
  agentId: string;
  workspaceKey: string;
  limit: number;
}): BrowserAutomationFailurePayload | null {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[input.workspaceKey];
  if (!layout) return null;
  const browserIds = [
    ...new Set(
      collectAllTabs(layout.root).flatMap((tab) =>
        tab.target.kind === "browser" ? [tab.target.browserId] : [],
      ),
    ),
  ];
  const agentTabs = listUnseenAgentOpenedTabs(useBrowserProvenanceStore.getState(), browserIds);
  if (agentTabs.length < input.limit) return null;
  // The caller's own tabs first, oldest first within each group.
  const byAge = [...agentTabs].sort((a, b) => a.openedAt - b.openedAt);
  const ordered = [
    ...byAge.filter((tab) => tab.creatorAgentId === input.agentId),
    ...byAge.filter((tab) => tab.creatorAgentId !== input.agentId),
  ];
  const now = Date.now();
  const lines = ordered.map((tab) => {
    const owner = tab.creatorAgentId === input.agentId ? "yours" : `agent ${tab.creatorAgentId}`;
    const age = describeTabAge(now - tab.openedAt);
    return `- ${tab.browserId} ${describeTabHost(tab.browserId)} (${owner}, opened ${age})`;
  });
  return browserAutomationFailure({
    requestId: input.requestId,
    code: "browser_denied",
    message:
      `browser_new_tab refused: this workspace already has ${agentTabs.length} open browser tabs opened by agents that nobody has looked at, and the limit is ${input.limit}. ` +
      "Close the ones you no longer need with browser_close_tab, then retry browser_new_tab. " +
      "Another agent's tab may be closed when that agent has finished or the tab was opened more than 30 minutes ago. " +
      "Unseen agent-opened tabs in this workspace, yours first:\n" +
      lines.join("\n"),
  });
}

function describeTabAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 120) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

function describeTabHost(browserId: string): string {
  const url = getBrowserRecord(browserId)?.url ?? "";
  try {
    return new URL(url).host || url || "(no URL)";
  } catch {
    return url || "(no URL)";
  }
}

/**
 * Delta 123: how long browser_new_tab waits for main to register the new guest. Unchanged from
 * the polling it replaces; a tab that misses it is closed again and the error names the stage.
 */
export const BROWSER_REGISTRATION_TIMEOUT_MS = 5_000;

interface BrowserRegistrationFailure {
  stage: string;
  code: BrowserAutomationErrorCode;
  message: string;
}

/**
 * Waits for the tab's own registration acknowledgement (resident-webviews.ts), then checks once
 * that main lists it. Returns null when the tab is usable, else the stage that failed.
 */
async function confirmBrowserRegistration(params: {
  request: BrowserAutomationExecuteRequest;
  browserId: string;
  workspaceId: string;
  executeAutomationCommand: (
    request: BrowserAutomationExecuteRequest,
  ) => Promise<BrowserAutomationResponsePayload>;
  waitForBrowserRegistration: typeof waitForBrowserRegistrationDefault;
  timeoutMs: number;
}): Promise<BrowserRegistrationFailure | null> {
  const registration = await params.waitForBrowserRegistration(params.browserId, {
    timeoutMs: params.timeoutMs,
  });
  if (!registration.ok) {
    const timedOut =
      registration.stage === "waiting-for-attach" ||
      registration.stage === "waiting-for-identity" ||
      registration.stage === "registering";
    return {
      stage: registration.stage,
      code: timedOut ? "browser_timeout" : "browser_unknown_error",
      message: `${describeRegistrationStage(registration.stage)} (${registration.reason}, ${registration.elapsedMs}ms).`,
    };
  }
  const payload = await params.executeAutomationCommand({
    type: "browser.automation.execute.request",
    requestId: `${params.request.requestId}:list_tabs`,
    // No agentId: this check must not take the agent's tab events (delta 92).
    cwd: params.request.cwd,
    workspaceId: params.workspaceId,
    command: { command: "list_tabs", args: {} },
  });
  const listed =
    payload.ok &&
    payload.result.command === "list_tabs" &&
    payload.result.tabs.some((tab) => tab.browserId === params.browserId);
  logBrowserTabStage(listed ? "list_tabs seen" : "list_tabs missing", {
    browserId: params.browserId,
    requestId: params.request.requestId,
    ...(payload.ok ? {} : { reason: payload.error.message }),
  });
  if (listed) return null;
  return {
    stage: "list_tabs",
    code: "browser_unknown_error",
    message: payload.ok
      ? "the browser automation host registered the tab but does not list it."
      : `the browser automation host did not list tabs: ${payload.error.message}`,
  };
}

function describeRegistrationStage(stage: string): string {
  switch (stage) {
    case "waiting-for-attach":
      return "the tab's page view never attached to the app window";
    case "waiting-for-identity":
    case "identity-unavailable":
      return "the attached page view never reported its identity";
    case "registering":
      return "the app's main process did not confirm the tab's registration";
    case "rejected":
      return "the app's main process rejected the tab's registration";
    case "removed":
      return "the tab was closed while it was opening";
    default:
      return `registration stopped at ${stage}`;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBridgePayload(
  requestId: string,
  payload: BrowserAutomationResponsePayload,
): BrowserAutomationResponsePayload {
  return { ...payload, requestId } as BrowserAutomationResponsePayload;
}

function normalizeThrownBridgeError(
  requestId: string,
  error: unknown,
): BrowserAutomationFailurePayload {
  const typed = readTypedBrowserAutomationError(error);
  if (typed) {
    return browserAutomationFailure({ requestId, ...typed });
  }

  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("No handler registered")) {
    return browserAutomationFailure({
      requestId,
      code: "browser_unsupported",
      message: "Browser automation is not implemented by this app build yet.",
    });
  }

  return browserAutomationFailure({
    requestId,
    code: "browser_unknown_error",
    message: message || "Browser automation failed.",
  });
}

function readTypedBrowserAutomationError(
  value: unknown,
): { code: BrowserAutomationErrorCode; message: string; retryable?: boolean } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.code !== "string" || !record.code.startsWith("browser_")) {
    return null;
  }
  if (typeof record.message !== "string" || record.message.length === 0) {
    return null;
  }
  return {
    code: record.code as BrowserAutomationErrorCode,
    message: record.message,
    ...(typeof record.retryable === "boolean" ? { retryable: record.retryable } : {}),
  };
}

function browserAutomationFailure(params: {
  requestId: string;
  code: BrowserAutomationErrorCode;
  message: string;
  retryable?: boolean;
}): BrowserAutomationFailurePayload {
  return {
    requestId: params.requestId,
    ok: false,
    error: {
      code: params.code,
      message: params.message,
      retryable: params.retryable ?? false,
    },
  };
}
