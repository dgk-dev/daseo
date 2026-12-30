import type { Rectangle } from "electron";
import path from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  webContents as electronWebContents,
} from "electron";
import log from "electron-log/main";
import { BrowserAutomationExecuteRequestSchema } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import type {
  BrowserAutomationConsoleLogEntry,
  BrowserAutomationExecuteRequest,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import {
  BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS,
  browserDesktopTimeLimitMs,
} from "@getpaseo/protocol/browser-automation/time-limits";
import type { AutomationCommandPayload, TabContents, BrowserRegistry } from "./service.js";
import type { CdpInputStep, IsolatedKeyboardInputEvent } from "./trusted-input.js";
import { collectElementStyles } from "./css-styles.js";
import {
  findWebFrame,
  listTabFrames,
  planFrameInputSteps,
  sendFrameInputThroughTarget,
  withFrameTarget,
  type WebFrameLike,
} from "./frame-input.js";
import { chooseFilesThroughPage, FileChooserInterception } from "./file-chooser.js";
import { getPressGuard, PRESS_GUARD_ANSWER_CHANNEL, type PressOutcome } from "./press-guard.js";
import {
  clearPaseoBrowserClientHintOverride,
  setPaseoBrowserClientHintOverride,
  userAgentDataPlatform,
} from "../browser-profile.js";
import {
  applyDeviceEmulation,
  applyUserAgentOverride,
  deviceEmulationClientHints,
  type DeviceEmulationHost,
  resolveDeviceEmulation,
} from "./device-emulation.js";
import { CdpSessionQueue } from "./cdp-session-queue.js";
import { ChromeIdentityTabs, chromeIdentityOverride } from "./site-identity.js";
import { getPaseoBrowserAgentDownloads } from "./downloads.js";
import { getPaseoBrowserTabEvents } from "./tab-events.js";
import {
  RENDERER_RECOVERY_COMMANDS,
  RendererHealthMonitor,
  describeRendererHealth,
  endRendererProcess,
  pagesInSameProcess,
  type ProcessContents,
} from "./renderer-health.js";
import {
  attachPaseoBrowserPageDialogs,
  getPaseoBrowserPageDialogs,
  installPaseoBrowserPromptRestorer,
  PAGE_DIALOG_SURFACE_EVENT,
  setPaseoBrowserPageDialogSurfacePorts,
  unwatchPaseoBrowserPageDialogs,
  watchPaseoBrowserPageDialogs,
  type PageDialogSurfaceLocation,
  type PageDialogWebContents,
} from "./page-dialog-hook.js";
import {
  installPaseoBrowserPasskeyChoiceSurface,
  PASSKEY_CHOICE_SURFACE_EVENT,
  readPasskeyChoiceAnswer,
  unwatchPaseoBrowserPasskeyChoices,
  watchPaseoBrowserPasskeyChoices,
} from "./passkey-choice-surface.js";
import { getPaseoBrowserPasskeys, markPaseoBrowserUserGesture } from "./passkeys.js";
import { runUntilTabCloses } from "./closed-tab.js";
import { DocumentReplacedError, documentNumber, runInDocument } from "./replaced-document.js";
import { executeAutomationCommand } from "./service.js";
import { logBrowserStage } from "./stage-log.js";
import { startScreencast, stopScreencast } from "./screencast.js";
import {
  clearPaseoBrowserAutomationActivity,
  markPaseoBrowserAgentPress,
  markPaseoBrowserAutomationActivity,
} from "./activity.js";
import {
  captureFullPage as captureFullPageImage,
  type FullPageCaptureImage,
} from "./full-page-capture.js";
import { HostPaintHolds, type HostPaintTarget } from "./host-paint-hold.js";
import { BrowserSnapshotEngine } from "./snapshot-engine.js";
import { observeTabLoading, tabLoadingInfo } from "./load-tracker.js";
import { TabNetworkCapture } from "./network-capture.js";
import {
  addPaseoBrowserFreezeExemption,
  getPaseoBrowserTabLifecycle,
  getPaseoBrowserTargetMetadata,
  getPaseoBrowserRegistrationForWebContents,
  getPaseoBrowserWebContentsForHostWindow,
  getPaseoBrowserWorkspaceId,
  getWorkspaceActivePaseoBrowserIdForHostWindow,
  listRegisteredPaseoBrowserIds,
  listRegisteredPaseoBrowserIdsForWorkspace,
  markPaseoBrowserEdited,
  runPaseoBrowserCommandAs,
  reportPaseoBrowserTabs,
  getPaseoBrowserIdForWebContents,
  holdPaseoBrowserPageFocus,
} from "../browser-webviews/index.js";
import { BROWSER_AUTOMATION_EDITING_COMMANDS } from "../browser-webviews/discard.js";

const MAX_CONSOLE_MESSAGES_PER_TAB = 200;
const droppedConsoleCounts = new Map<number, number>();
interface RecordedConsoleMessage {
  entry: BrowserAutomationConsoleLogEntry;
  /** How many main-frame navigations the tab had made when the message was logged. */
  navigation: number;
}
const consoleMessagesByContentsId = new Map<number, RecordedConsoleMessage[]>();
const mainFrameNavigationsByContentsId = new Map<number, number>();
const cdpQueuesByContentsId = new Map<number, CdpSessionQueue>();
/** Delta 190: tabs whose process is being ended because their page never answers. */
const restartingContentsIds = new Set<number>();
// Delta 92: busy and crashed tab renderers are reported instead of waited on. The memory-pressure
// discard ends a renderer on purpose; that is not a crash.
const rendererHealth = new RendererHealthMonitor({
  isIntentionalCrash: (contentsId) =>
    getPaseoBrowserTabLifecycle().getState(contentsId) === "discarded" ||
    restartingContentsIds.has(contentsId),
  // Delta 93: a page waiting on its own dialog answers no script and is not busy.
  isWaitingOnDialog: (contentsId) => getPaseoBrowserPageDialogs(contentsId)?.current() != null,
});
// The full-page capture's own deadline plus room for it to abort.
const FULL_PAGE_CAPTURE_SLOT_TIMEOUT_MS = BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS + 5_000;
const networkCapturesByContentsId = new Map<number, TabNetworkCapture>();
const fileChoosersByContentsId = new Map<number, FileChooserInterception>();
const observedContentsIds = new Set<number>();
// Tabs with device emulation on; a plain resize of any other tab needs no CDP.
const emulatedContentsIds = new Set<number>();
// Delta 158: tabs on sites that block Electron's user agent present a plain Chrome identity.
const chromeIdentityTabs = new ChromeIdentityTabs((contentsId, error) => {
  log.warn("[browser-site-identity] override failed", { contentsId, error });
});
// Delta 182: commands run on a tab in a hidden app window with that window's page drawing.
const hostPaintHolds = new HostPaintHolds();
// What these read or set is kept in main.
const COMMANDS_WITHOUT_DRAWING: ReadonlySet<string> = new Set([
  "logs",
  "network",
  "network_export",
  "passkeys",
]);
// A phone watching a tab keeps it awake from stream_start until stream_stop or destruction.
const streamHoldReleasesByContentsId = new Map<number, () => void>();

// An agent that started network capture expects requests made while it waits; a frozen page
// makes none.
addPaseoBrowserFreezeExemption(
  (contentsId) => networkCapturesByContentsId.get(contentsId)?.capturing === true,
);
// Delta 93: a page waiting on its own dialog runs nothing to save by freezing it, its freeze
// command would wait behind the dialog, and discarding it under memory pressure would drop the
// dialog a person or agent is about to answer.
addPaseoBrowserFreezeExemption(
  (contentsId) => getPaseoBrowserPageDialogs(contentsId)?.current() != null,
);

// A page that answers its input late (a slow handler, a dialog it opened) does not hold the press.
const PRESS_STEP_ANSWER_MS = 2_000;

let realClicks = true;

/** Delta 187: the desktop setting `browser.realClicks`. */
export function setPaseoBrowserRealClicks(enabled: boolean): void {
  realClicks = enabled;
}

interface IpcHandlerRegistry {
  on?(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

interface HostWebContents {
  readonly id: number;
  once(event: "destroyed", listener: () => void): void;
  send?(channel: string, ...args: unknown[]): void;
  isDestroyed?(): boolean;
}

export class HostSnapshotEngineRegistry {
  private readonly entries = new Map<
    number,
    { hostContents: HostWebContents; snapshotEngine: BrowserSnapshotEngine }
  >();

  public get(hostContents: HostWebContents): BrowserSnapshotEngine {
    const existing = this.entries.get(hostContents.id);
    if (existing) {
      return existing.snapshotEngine;
    }
    const snapshotEngine = new BrowserSnapshotEngine();
    const entry = { hostContents, snapshotEngine };
    this.entries.set(hostContents.id, entry);
    hostContents.once("destroyed", () => {
      if (this.entries.get(hostContents.id) === entry) {
        this.entries.delete(hostContents.id);
      }
    });
    return snapshotEngine;
  }
}

const hostSnapshotEngines = new HostSnapshotEngineRegistry();

interface WebContentsDebugger {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  sendCommand(
    command: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown>;
  on?(
    event: "message",
    listener: (event: unknown, method: string, params?: Record<string, unknown>) => void,
  ): void;
  // Electron: (event, reason).
  on?(event: "detach", listener: (event?: unknown, reason?: string) => void): void;
  removeListener?(
    event: "message",
    listener: (event: unknown, method: string, params?: Record<string, unknown>) => void,
  ): void;
}

// Electron 35 moved the console fields onto the event object and Electron 47 removes the
// positional arguments; a listener that takes them makes Electron print a deprecation warning.
interface ConsoleMessageEvent {
  level?: unknown;
  message?: unknown;
  lineNumber?: unknown;
  sourceId?: unknown;
}

interface ConsoleMessageEmitter {
  on(event: "console-message", listener: (event: ConsoleMessageEvent) => void): void;
  once(event: "destroyed", listener: () => void): void;
  // Renderer health (delta 92).
  on(event: "unresponsive" | "responsive" | "did-start-loading", listener: () => void): unknown;
  on(
    event: "render-process-gone",
    listener: (event: unknown, details: { reason: string; exitCode?: number }) => void,
  ): unknown;
  // Page dialogs (delta 93).
  on(event: "will-prevent-unload", listener: (event: { preventDefault(): void }) => void): unknown;
}

// Electron 32 moved history navigation to `navigationHistory`; the old WebContents methods print a
// deprecation warning.
interface NavigationHistoryLike {
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
}

interface BrowserAutomationWebContents extends ConsoleMessageEmitter {
  readonly id: number;
  /** The app page a tab's webview sits in; a popup has none. */
  readonly hostWebContents?: HostPaintTarget | null;
  readonly debugger: WebContentsDebugger;
  listenerCount(event: string): number;
  removeAllListeners(event: string): unknown;
  getURL(): string;
  getTitle(): string;
  getUserAgent?(): string;
  readonly navigationHistory: NavigationHistoryLike;
  isLoading(): boolean;
  isDestroyed(): boolean;
  /** Re-read at every use: a cross-origin navigation replaces the main frame. */
  readonly mainFrame: WebFrameLike;
  insertText(text: string): Promise<void>;
  loadURL(url: string): Promise<void>;
  reload(): void;
  capturePage(rect?: Rectangle, options?: { stayHidden?: boolean }): Promise<FullPageCaptureImage>;
  invalidate(): void;
  getZoomFactor?(): number;
  getOSProcessId?(): number;
  forcefullyCrashRenderer?(): void;
  sendInputEvent(event: IsolatedKeyboardInputEvent): void;
  addListener?(event: "did-navigate", listener: DidNavigateListener): unknown;
  addListener?(event: "did-frame-navigate", listener: DidFrameNavigateListener): unknown;
  addListener?(
    event: "did-start-loading" | "did-stop-loading" | "dom-ready",
    listener: () => void,
  ): unknown;
  addListener?(event: "did-fail-load", listener: DidFailLoadListener): unknown;
  addListener?(
    event: "did-start-navigation" | "did-redirect-navigation",
    listener: (details: { url?: string; isMainFrame?: boolean; isSameDocument?: boolean }) => void,
  ): unknown;
  removeListener?(event: "did-navigate", listener: DidNavigateListener): unknown;
  removeListener?(
    event: "did-start-loading" | "did-stop-loading" | "dom-ready",
    listener: () => void,
  ): unknown;
  removeListener?(event: "did-fail-load", listener: DidFailLoadListener): unknown;
  removeListener?(
    event: "did-start-navigation" | "did-redirect-navigation",
    listener: (details: NavigationStartDetails) => void,
  ): unknown;
}

interface NavigationStartDetails {
  url?: string;
  isMainFrame?: boolean;
  isSameDocument?: boolean;
}

// Electron: (event, errorCode, errorDescription, validatedURL, isMainFrame, …).
type DidFailLoadListener = (
  event: unknown,
  errorCode: number,
  errorDescription?: string,
  validatedURL?: string,
  isMainFrame?: boolean,
) => void;

// Electron: (event, url, httpResponseCode, httpStatusText); the code is -1 for non-HTTP documents.
type DidNavigateListener = (
  event: unknown,
  url: string,
  httpResponseCode?: number,
  httpStatusText?: string,
) => void;

// Electron: every frame's cross-document commits, the main frame's included.
type DidFrameNavigateListener = (
  event: unknown,
  url: string,
  httpResponseCode: number,
  httpStatusText: string,
  isMainFrame: boolean,
  frameProcessId: number,
  frameRoutingId: number,
) => void;

/**
 * Delta 93: Daseo owns the page dialogs of every browser-profile WebContents (page-dialog-hook.ts).
 * Called as soon as one is created, and again (a no-op) from adaptWebContents.
 */
export function preparePaseoBrowserPageDialogs(contents: PageDialogWebContents): void {
  attachPaseoBrowserPageDialogs(contents);
  installPaseoBrowserPromptRestorer(contents, getCdpQueue(contents.id));
}

interface SiteIdentityWebContents {
  readonly id: number;
  readonly debugger: WebContentsDebugger;
  getURL(): string;
  getUserAgent(): string;
  isDestroyed(): boolean;
  on(
    event: "did-start-navigation" | "did-redirect-navigation",
    listener: (details: NavigationStartDetails) => void,
  ): unknown;
  on(event: "did-navigate", listener: DidNavigateListener): unknown;
  on(event: "did-stop-loading", listener: () => void): unknown;
  once(event: "destroyed", listener: () => void): void;
}

/**
 * Delta 158: keeps a browser-profile WebContents' user agent override in step with its main
 * frame's site (site-identity.ts). Called as soon as one is created, so the first navigation of a
 * new tab or popup is seen; the request headers are set by the profile session's listener.
 */
export function preparePaseoBrowserSiteIdentity(contents: SiteIdentityWebContents): void {
  const contentsId = contents.id;
  const cdpQueue = getCdpQueue(contentsId);
  chromeIdentityTabs.track(contentsId, {
    currentUrl: () => (contents.isDestroyed() ? "" : contents.getURL()),
    apply: (chromeIdentity) =>
      cdpQueue.run(
        async () => {
          if (contents.isDestroyed()) return;
          // Nothing to remove on a tab that never had a debugger attached.
          if (!chromeIdentity && !contents.debugger.isAttached()) return;
          if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
          await applyUserAgentOverride(
            (command, params) => contents.debugger.sendCommand(command, params ?? {}),
            chromeIdentity
              ? chromeIdentityOverride(contents.getUserAgent(), deviceEmulationHost())
              : null,
          );
        },
        { label: "site identity" },
      ),
  });
  const observeNavigation = (details: NavigationStartDetails) => {
    if (details.isMainFrame && !details.isSameDocument && details.url) {
      chromeIdentityTabs.observeMainFrameUrl(contentsId, details.url);
    }
  };
  contents.on("did-start-navigation", observeNavigation);
  contents.on("did-redirect-navigation", observeNavigation);
  contents.on("did-navigate", (_event, url) =>
    chromeIdentityTabs.observeMainFrameUrl(contentsId, url),
  );
  // A navigation away that never commits (a download, a 204, a stop) leaves the page where it was.
  contents.on("did-stop-loading", () => {
    if (!contents.isDestroyed()) {
      chromeIdentityTabs.observeMainFrameUrl(contentsId, contents.getURL());
    }
  });
  // A new debugger session starts without overrides; a closing target is left alone (see the
  // focus hold in browser-webviews).
  contents.debugger.on?.("detach", (_event, reason) => {
    if (reason === "target closed") return;
    setImmediate(() => {
      if (!contents.isDestroyed()) chromeIdentityTabs.invalidate(contentsId);
    });
  });
  contents.once("destroyed", () => chromeIdentityTabs.forget(contentsId));
}

/** Delta 158: whether the tab's requests present the Chrome identity. */
export function paseoBrowserTabUsesChromeIdentity(contentsId: number): boolean {
  return chromeIdentityTabs.usesChromeIdentity(contentsId);
}

interface PressHostWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

/** The app window a command came from, for a real press in one of its tabs (delta 187). */
export interface PressHostInput {
  contents: PressHostWebContents;
  browserId: string;
  isWindowFocused(): boolean;
}

export function adaptWebContents(
  contents: BrowserAutomationWebContents,
  pressHost?: PressHostInput,
): TabContents {
  const contentsId = contents.id;
  observeConsoleMessages(contents, contentsId);
  observeTabLoading({
    id: contentsId,
    isLoading: () => contents.isLoading(),
    onStartLoading: (listener) => contents.addListener?.("did-start-loading", listener),
    onStopLoading: (listener) => contents.addListener?.("did-stop-loading", listener),
    onStartMainFrameNavigation: (listener) =>
      contents.addListener?.("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument && details.url) listener(details.url);
      }),
    onMainFrameNavigated: (listener) => contents.addListener?.("did-navigate", () => listener()),
    onDestroyed: (listener) => contents.once("destroyed", listener),
  });
  const cdpQueue = getCdpQueue(contentsId);
  const pageDialogs = attachPaseoBrowserPageDialogs(contents);
  rendererHealth.observe(contents);
  const send = async (command: string, params?: Record<string, unknown>, sessionId?: string) => {
    if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
    return contents.debugger.sendCommand(command, params ?? {}, sessionId);
  };
  /** One input step, answered, or left behind by a page that opened a dialog or is busy. */
  const sendPressStep = async (sending: Promise<unknown>): Promise<void> => {
    let stop: () => void = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const left = new Promise<void>((resolve) => {
      stop = pageDialogs.onOpening(() => resolve());
      timer = setTimeout(resolve, PRESS_STEP_ANSWER_MS);
    });
    try {
      await Promise.race([sending, left]);
    } finally {
      clearTimeout(timer);
      stop();
    }
  };
  const press = (
    host: PressHostInput,
    steps: CdpInputStep[],
    sendStep: (step: CdpInputStep) => Promise<unknown>,
  ): Promise<PressOutcome> =>
    getPressGuard().run({
      host: host.contents,
      browserId: host.browserId,
      windowFocused: () => host.isWindowFocused(),
      press: async ({ ownPage, stillQuiet }) => {
        if (!ownPage) await holdPaseoBrowserPageFocus(contentsId);
        if (!stillQuiet()) return false;
        markPaseoBrowserAutomationActivity(contentsId);
        markPaseoBrowserAgentPress(contentsId);
        markPaseoBrowserUserGesture(contentsId);
        for (const step of steps) await sendPressStep(sendStep(step));
        return true;
      },
      onDone: ({ awayMs, restored }) =>
        logBrowserStage("browser-press", restored ? "focus-back" : "focus-lost", {
          webContentsId: contentsId,
          awayMs: Math.round(awayMs * 10) / 10,
        }),
    });
  return {
    id: contentsId,
    ...(pressHost && realClicks
      ? {
          realPress: {
            waitForQuiet: (timeoutMs: number) =>
              getPressGuard().waitForQuiet(
                {
                  host: pressHost.contents,
                  browserId: pressHost.browserId,
                  windowFocused: () => pressHost.isWindowFocused(),
                },
                timeoutMs,
              ),
            // One queue slot for the whole press, so no capture runs while the keyboard is away.
            run: (steps: CdpInputStep[], frameId?: number) =>
              cdpQueue.run(
                async () => {
                  if (frameId === undefined) {
                    return press(pressHost, steps, (step) => send(step.command, step.params));
                  }
                  const frame = findWebFrame(contents.mainFrame, frameId);
                  if (!frame) throw new Error("The iframe is gone.");
                  return withFrameTarget({
                    frame,
                    send,
                    use: (sendInFrame) => press(pressHost, steps, sendInFrame),
                  });
                },
                { label: "press" },
              ),
          },
        }
      : {}),
    chooseFiles: (files, pressControl) =>
      chooseFilesThroughPage({
        files,
        press: pressControl,
        send: (command, params) => cdpQueue.run(() => send(command, params), { label: command }),
        interception: getFileChooserInterception(contents, contentsId, cdpQueue),
      }),
    holdFileChoosers: () => getFileChooserInterception(contents, contentsId, cdpQueue).hold(),
    getURL: () => contents.getURL(),
    getTitle: () => contents.getTitle(),
    canGoBack: () => contents.navigationHistory.canGoBack(),
    canGoForward: () => contents.navigationHistory.canGoForward(),
    isLoading: () => contents.isLoading(),
    getLoadingInfo: () => tabLoadingInfo(contentsId, contents.isLoading()),
    isDestroyed: () => contents.isDestroyed(),
    // Delta 92: through the main frame. webContents.executeJavaScript waits "until web page stop
    // loading" (Electron docs), so a page with one subresource that never finishes timed out every
    // snapshot, read, and evaluate; WebFrameMain runs at once (measured with Electron 44.10.2:
    // 3 ms against no answer in 3 s).
    executeJavaScript: (code: string, userGesture?: boolean) => {
      markPaseoBrowserAutomationActivity(contentsId);
      // Delta 102: a user-gesture script is an agent's click (focus-isolated input); a passkey
      // request it starts counts as asked for, like a person's click.
      if (userGesture === true) markPaseoBrowserUserGesture(contentsId);
      return rendererHealth.runPageScript(contents, code, userGesture, "this tab");
    },
    documentNumber: () => documentNumber(contents),
    insertText: (text: string) => {
      markPaseoBrowserAutomationActivity(contentsId);
      return contents.insertText(text);
    },
    loadURL: (url: string) => {
      markPaseoBrowserAutomationActivity(contentsId);
      return contents.loadURL(url);
    },
    goBack: () => {
      markPaseoBrowserAutomationActivity(contentsId);
      contents.navigationHistory.goBack();
    },
    goForward: () => {
      markPaseoBrowserAutomationActivity(contentsId);
      contents.navigationHistory.goForward();
    },
    reload: () => {
      markPaseoBrowserAutomationActivity(contentsId);
      contents.reload();
    },
    capturePage: (captureOptions) => {
      const { rect, ...electronOptions } = captureOptions ?? {};
      return contents.capturePage(rect, electronOptions);
    },
    // Upstream #4646 toggled background throttling around each capture. Here the tab lifecycle
    // owns throttling, so a capture holds the tab active instead of flipping it behind the
    // lifecycle's back.
    withFrameProduction: (capture) =>
      getPaseoBrowserTabLifecycle().runAwake(contentsId, () =>
        hostPaintHolds.run(contents.hostWebContents, capture),
      ),
    captureFullPage: (options) =>
      cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          return captureFullPageImage(
            {
              executeJavaScript: (code) =>
                rendererHealth.runPageScript(contents, code, undefined, "this tab"),
              invalidate: () => contents.invalidate(),
              sendDebugCommand: (command, params) =>
                contents.debugger.sendCommand(command, params ?? {}),
              createImageFromPng: (dataBase64) =>
                nativeImage.createFromBuffer(Buffer.from(dataBase64, "base64")),
              createImageFromBitmap: (bitmap, size) =>
                nativeImage.createFromBitmap(Buffer.from(bitmap), {
                  ...size,
                  scaleFactor: 1,
                }),
            },
            options,
          );
          // The capture's own deadline is 30 s (service.ts); the slot outlives it briefly so the
          // capture can abort cleanly, and is released even if it never settles (delta 92).
        },
        { label: "full-page capture", timeoutMs: FULL_PAGE_CAPTURE_SLOT_TIMEOUT_MS },
      ),
    invalidate: () => contents.invalidate(),
    getZoomFactor: () => contents.getZoomFactor?.() ?? 1,
    answers: (timeoutMs) => rendererHealth.answers(contents, timeoutMs),
    restartIfStuck: async () => {
      const health = await rendererHealth.blockingHealth(contentsId);
      if (health?.state !== "not_responding" || !isProcessContents(contents)) {
        return { kind: "answering" };
      }
      const neighbours = pagesInSameProcess(contents, electronWebContents.getAllWebContents());
      if (neighbours.length > 0) return { kind: "shared", with: describePages(neighbours) };
      logBrowserStage("browser-nav", "stuck-page-ended", { webContentsId: contentsId });
      restartingContentsIds.add(contentsId);
      try {
        await endRendererProcess(contents);
      } finally {
        restartingContentsIds.delete(contentsId);
      }
      return { kind: "restarted" };
    },
    sendInputEvent: (event) => {
      markPaseoBrowserAutomationActivity(contentsId);
      contents.sendInputEvent(event);
    },
    getConsoleMessages: () => {
      const navigation = mainFrameNavigationsByContentsId.get(contentsId) ?? 0;
      return (consoleMessagesByContentsId.get(contentsId) ?? []).map((recorded) =>
        recorded.navigation < navigation
          ? Object.assign({}, recorded.entry, { previousPage: true })
          : recorded.entry,
      );
    },
    getDroppedConsoleCount: () => droppedConsoleCounts.get(contentsId) ?? 0,
    onMainFrameNavigated: (listener) => {
      // Electron's did-navigate fires only for main-frame cross-document commits,
      // exactly the navigations that destroy a pending evaluate's context.
      const handler: DidNavigateListener = (_event, url, httpResponseCode, httpStatusText) =>
        listener(
          url,
          typeof httpResponseCode === "number" && httpResponseCode > 0
            ? { httpStatus: httpResponseCode, httpStatusText: httpStatusText ?? "" }
            : undefined,
        );
      contents.addListener?.("did-navigate", handler);
      return () => contents.removeListener?.("did-navigate", handler);
    },
    // Daseo delta 123: the events a navigate follows to its own commit (requested-navigation.ts).
    onMainFrameLoadFailed: (listener) => {
      const handler: DidFailLoadListener = (
        _event,
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame,
      ) => {
        if (isMainFrame) listener(validatedURL ?? "", errorCode, errorDescription ?? "");
      };
      contents.addListener?.("did-fail-load", handler);
      return () => contents.removeListener?.("did-fail-load", handler);
    },
    onMainFrameDomReady: (listener) => {
      const handler = () => listener();
      contents.addListener?.("dom-ready", handler);
      return () => contents.removeListener?.("dom-ready", handler);
    },
    onStopLoading: (listener) => {
      const handler = () => listener();
      contents.addListener?.("did-stop-loading", handler);
      return () => contents.removeListener?.("did-stop-loading", handler);
    },
    logBrowserStage: (scope, stage, fields) =>
      logBrowserStage(scope, stage, { webContentsId: contentsId, ...fields }),
    // Daseo delta 100: what an observed click or key started outside the page's DOM.
    onMainFrameRedirected: (listener) => {
      const handler = (details: NavigationStartDetails) => {
        if (details.isMainFrame && details.url) listener(details.url);
      };
      contents.addListener?.("did-redirect-navigation", handler);
      return () => contents.removeListener?.("did-redirect-navigation", handler);
    },
    onMainFrameNavigationStarted: (listener) => {
      const handler = (details: NavigationStartDetails) => {
        if (details.isMainFrame && details.url)
          listener(details.url, details.isSameDocument === true);
      };
      contents.addListener?.("did-start-navigation", handler);
      return () => contents.removeListener?.("did-start-navigation", handler);
    },
    onTargetOpened: (listener) =>
      getPaseoBrowserTabEvents().subscribe((event) => {
        if (
          event.type === "tab_closed" ||
          event.type === "download_finished" ||
          event.type === "download_failed"
        ) {
          return;
        }
        if (event.browserId !== getPaseoBrowserIdForWebContents(contents)) return;
        listener({
          kind: "opened",
          type: event.type,
          ...(event.url ? { url: event.url } : {}),
          ...(event.popupBrowserId ? { browserId: event.popupBrowserId } : {}),
        });
      }),
    pageDialogs: {
      current: () => pageDialogs.current(),
      whenClosed: () => pageDialogs.whenClosed(),
      onOpening: (listener) => pageDialogs.onOpening(listener),
      refuseCommand: () => {
        markPaseoBrowserAutomationActivity(contentsId);
        return pageDialogs.refuseCommand();
      },
      dismissForNavigation: () => pageDialogs.dismissForNavigation(),
      answer: (input) => {
        markPaseoBrowserAutomationActivity(contentsId);
        return pageDialogs.answer(input);
      },
      runCommand: async (options, task) => {
        markPaseoBrowserAutomationActivity(contentsId);
        try {
          return await pageDialogs.runCommand(options, task);
        } finally {
          markPaseoBrowserAutomationActivity(contentsId);
        }
      },
    },
    sendDebugCommand: (command: string, params?: Record<string, unknown>) => {
      markPaseoBrowserAutomationActivity(contentsId);
      return cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          return contents.debugger.sendCommand(command, params ?? {});
        },
        { label: command },
      );
    },
    startScreencast: async (options, onFrame) => {
      if (!streamHoldReleasesByContentsId.has(contentsId)) {
        streamHoldReleasesByContentsId.set(
          contentsId,
          getPaseoBrowserTabLifecycle().hold(contentsId),
        );
      }
      await cdpQueue.run(() => startScreencast(contents, options, onFrame), {
        label: "Page.startScreencast",
      });
    },
    stopScreencast: async () => {
      try {
        await cdpQueue.run(() => stopScreencast(contents), { label: "Page.stopScreencast" });
      } finally {
        streamHoldReleasesByContentsId.get(contentsId)?.();
        streamHoldReleasesByContentsId.delete(contentsId);
      }
    },
    getNetworkCapture: () => {
      markPaseoBrowserAutomationActivity(contentsId);
      return getNetworkCapture(contents, contentsId, cdpQueue);
    },
    waitForDownload: (timeoutMs) => {
      markPaseoBrowserAutomationActivity(contentsId);
      const downloads = getPaseoBrowserAgentDownloads();
      return downloads ? downloads.waitForDownload(contentsId, timeoutMs) : Promise.resolve(null);
    },
    setDeviceEmulation: async (request) => {
      markPaseoBrowserAutomationActivity(contentsId);
      const emulation = resolveDeviceEmulation({
        ...request,
        browserUserAgent: contents.getUserAgent?.() ?? "",
      });
      if (!emulation && !emulatedContentsIds.has(contentsId)) {
        return null;
      }
      // Before the command is queued, so a navigation meanwhile cannot queue the site identity
      // (delta 158) after it.
      if (emulation) chromeIdentityTabs.setExplicitEmulation(contentsId, true);
      await cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          await applyDeviceEmulation(
            (command, params) => contents.debugger.sendCommand(command, params ?? {}),
            emulation,
            deviceEmulationHost(),
          );
        },
        { label: "device emulation" },
      );
      if (emulation) {
        emulatedContentsIds.add(contentsId);
        setPaseoBrowserClientHintOverride(
          contentsId,
          deviceEmulationClientHints(emulation, deviceEmulationHost()),
        );
      } else {
        emulatedContentsIds.delete(contentsId);
        clearPaseoBrowserClientHintOverride(contentsId);
        // Every override is gone; a tab on a listed site takes its Chrome identity back.
        chromeIdentityTabs.setExplicitEmulation(contentsId, false);
      }
      return emulation;
    },
    // Daseo delta 110: frames for cross-origin iframe content (frames.ts).
    listFrames: () =>
      listTabFrames(() => contents.mainFrame, {
        beforeScript: (userGesture) => {
          markPaseoBrowserAutomationActivity(contentsId);
          if (userGesture) markPaseoBrowserUserGesture(contentsId);
        },
        run: (frameId, start) => runInDocument(contents, start, frameId),
      }),
    sendFrameSteps: (frameId, steps) =>
      cdpQueue.run(
        async () => {
          const frame = findWebFrame(contents.mainFrame, frameId);
          if (!frame) throw new Error("The iframe is gone.");
          await sendFrameInputThroughTarget({ frame, steps, send });
        },
        { label: "frame input" },
      ),
    sendFrameInput: (frameId, input) => {
      markPaseoBrowserAutomationActivity(contentsId);
      const steps = planFrameInputSteps(input);
      return cdpQueue.run(
        async () => {
          const frame = findWebFrame(contents.mainFrame, frameId);
          if (!frame) {
            throw new Error("The iframe is gone.");
          }
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          await sendFrameInputThroughTarget({
            frame,
            steps,
            send: (command, params, sessionId) =>
              contents.debugger.sendCommand(command, params ?? {}, sessionId),
          });
        },
        { label: "frame input" },
      );
    },
    collectElementStyles: (elementExpression) => {
      markPaseoBrowserAutomationActivity(contentsId);
      // One queue slot for the whole exchange, so no other command runs while CSS is enabled.
      return cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          return collectElementStyles({
            send: (command, params) => contents.debugger.sendCommand(command, params ?? {}),
            subscribe: (listener) => {
              const handler = (_event: unknown, method: string, params?: Record<string, unknown>) =>
                listener(method, params);
              contents.debugger.on?.("message", handler);
              return () => contents.debugger.removeListener?.("message", handler);
            },
            elementExpression,
          });
        },
        { label: "CSS styles" },
      );
    },
  };
}

type StuckContents = BrowserAutomationWebContents &
  ProcessContents &
  Required<Pick<BrowserAutomationWebContents, "forcefullyCrashRenderer">> & {
    once(event: "render-process-gone", listener: () => void): unknown;
  };

function isProcessContents(contents: BrowserAutomationWebContents): contents is StuckContents {
  return Boolean(contents.getOSProcessId && contents.forcefullyCrashRenderer);
}

/** Names the pages by tab id where they are tabs, so the agent knows what it would lose. */
function describePages(pages: Electron.WebContents[]): string {
  const ids = pages.map((page) => getPaseoBrowserIdForWebContents(page)).filter(Boolean);
  if (ids.length === 0) return "another open page";
  return `${ids.length === 1 ? "tab" : "tabs"} ${ids.join(", ")}`;
}

function getFileChooserInterception(
  contents: BrowserAutomationWebContents,
  contentsId: number,
  cdpQueue: CdpSessionQueue,
): FileChooserInterception {
  const existing = fileChoosersByContentsId.get(contentsId);
  if (existing) return existing;
  const interception = new FileChooserInterception({
    send: (command, params) =>
      cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
          return contents.debugger.sendCommand(command, params ?? {});
        },
        { label: command },
      ),
    subscribe: (listener) => {
      contents.debugger.on?.("message", (_event, method, params) => listener(method, params));
    },
  });
  contents.debugger.on?.("detach", () => interception.detached());
  fileChoosersByContentsId.set(contentsId, interception);
  return interception;
}

function getNetworkCapture(
  contents: BrowserAutomationWebContents,
  contentsId: number,
  cdpQueue: CdpSessionQueue,
): TabNetworkCapture {
  const existing = networkCapturesByContentsId.get(contentsId);
  if (existing) {
    return existing;
  }
  const capture = new TabNetworkCapture({
    sendCommand: (command, params) =>
      cdpQueue.run(
        async () => {
          if (!contents.debugger.isAttached()) {
            contents.debugger.attach("1.3");
          }
          return contents.debugger.sendCommand(command, params ?? {});
        },
        { label: command },
      ),
  });
  contents.debugger.on?.("message", (_event, method, params) =>
    capture.handleDebuggerMessage(method, params),
  );
  contents.debugger.on?.("detach", () => capture.handleDebuggerDetached());
  contents.addListener?.("did-navigate", (_event, url) => capture.handleMainFrameCommitted(url));
  networkCapturesByContentsId.set(contentsId, capture);
  return capture;
}

// What the tab reports without emulation; a desktop user agent on this platform keeps its version.
function deviceEmulationHost(): DeviceEmulationHost {
  return {
    platform: userAgentDataPlatform(process.platform),
    platformVersion: process.getSystemVersion(),
  };
}

/** Delta 92: busy and crashed tab renderers (the capture harness reads it). */
export function getPaseoBrowserRendererHealth(): RendererHealthMonitor {
  return rendererHealth;
}

/** The tab's CDP command queue, shared by every feature that talks to its debugger. */
export function getPaseoBrowserCdpQueue(contentsId: number): CdpSessionQueue {
  return getCdpQueue(contentsId);
}

function getCdpQueue(contentsId: number): CdpSessionQueue {
  const existing = cdpQueuesByContentsId.get(contentsId);
  if (existing) {
    return existing;
  }
  const queue = new CdpSessionQueue();
  cdpQueuesByContentsId.set(contentsId, queue);
  return queue;
}

function observeConsoleMessages(contents: BrowserAutomationWebContents, contentsId: number): void {
  if (observedContentsIds.has(contentsId)) {
    return;
  }
  observedContentsIds.add(contentsId);
  contents.on("console-message", (event) => {
    const entry = normalizeConsoleMessage({
      level: event.level,
      message: event.message,
      line: event.lineNumber,
      sourceId: event.sourceId,
    });
    const messages = consoleMessagesByContentsId.get(contentsId) ?? [];
    messages.push({ entry, navigation: mainFrameNavigationsByContentsId.get(contentsId) ?? 0 });
    const dropped = messages.length - MAX_CONSOLE_MESSAGES_PER_TAB;
    if (dropped > 0) {
      droppedConsoleCounts.set(contentsId, (droppedConsoleCounts.get(contentsId) ?? 0) + dropped);
    }
    consoleMessagesByContentsId.set(contentsId, messages.slice(-MAX_CONSOLE_MESSAGES_PER_TAB));
  });
  // Messages outlive navigations (a reload repeats the same errors), so each one
  // remembers which page logged it; browser_logs marks the earlier pages' messages.
  contents.addListener?.("did-navigate", () => {
    mainFrameNavigationsByContentsId.set(
      contentsId,
      (mainFrameNavigationsByContentsId.get(contentsId) ?? 0) + 1,
    );
  });
  contents.once("destroyed", () => {
    observedContentsIds.delete(contentsId);
    consoleMessagesByContentsId.delete(contentsId);
    droppedConsoleCounts.delete(contentsId);
    mainFrameNavigationsByContentsId.delete(contentsId);
    emulatedContentsIds.delete(contentsId);
    clearPaseoBrowserClientHintOverride(contentsId);
    cdpQueuesByContentsId.delete(contentsId);
    networkCapturesByContentsId.delete(contentsId);
    fileChoosersByContentsId.delete(contentsId);
    streamHoldReleasesByContentsId.delete(contentsId);
    clearPaseoBrowserAutomationActivity(contentsId);
  });
}

// The event object carries the name agents recognize ("error", not Chromium's numeric 3).
function consoleLevelName(level: unknown): string {
  if (typeof level === "string") {
    return level;
  }
  return String(level ?? "log");
}

function normalizeConsoleMessage(input: {
  level: unknown;
  message: unknown;
  line: unknown;
  sourceId: unknown;
}): BrowserAutomationConsoleLogEntry {
  return {
    level: consoleLevelName(input.level),
    message: typeof input.message === "string" ? input.message : String(input.message ?? ""),
    ...(typeof input.sourceId === "string" && input.sourceId.length > 0
      ? { source: input.sourceId }
      : {}),
    ...(typeof input.line === "number" ? { line: input.line } : {}),
    timestamp: Date.now(),
  };
}

function createRegistry(hostWebContentsId: number): BrowserRegistry {
  const hostContents = electronWebContents.fromId(hostWebContentsId);
  if (hostContents) watchPersonKeys(hostContents);
  return {
    listRegisteredBrowserIds: listRegisteredPaseoBrowserIds,
    listRegisteredBrowserIdsForWorkspace: listRegisteredPaseoBrowserIdsForWorkspace,
    getTabContents(browserId: string): TabContents | null {
      const contents = getPaseoBrowserWebContentsForHostWindow(browserId, hostWebContentsId);
      if (!contents) return null;
      return adaptWebContents(
        contents,
        hostContents && {
          contents: hostContents,
          browserId,
          isWindowFocused: () =>
            BrowserWindow.fromWebContents(hostContents)?.isFocused() ?? hostContents.isFocused(),
        },
      );
    },
    getBrowserWorkspaceId: getPaseoBrowserWorkspaceId,
    getBrowserTargetMetadata: getPaseoBrowserTargetMetadata,
    reportTabs: reportPaseoBrowserTabs,
    // The folder agent downloads go to (main.ts), so exports land beside them.
    networkExportEnvironment: () => ({
      appVersion: app.getVersion(),
      defaultDirectory: path.join(app.getPath("downloads"), "Daseo"),
    }),
    getWorkspaceActiveBrowserId(workspaceId: string): string | null {
      return getWorkspaceActivePaseoBrowserIdForHostWindow(workspaceId, hostWebContentsId);
    },
    isHostWindowFocused(): boolean {
      const host = electronWebContents.fromId(hostWebContentsId);
      if (!host || host.isDestroyed()) {
        return false;
      }
      const focused = electronWebContents.getFocusedWebContents();
      // Focus inside one of this window's browser guests still means the owner is at the Mac.
      return Boolean(focused) && (focused?.id === host.id || host.isFocused());
    },
    isBrowserInputFocused(browserId: string): boolean {
      const workspaceId = getPaseoBrowserWorkspaceId(browserId);
      if (
        !workspaceId ||
        getWorkspaceActivePaseoBrowserIdForHostWindow(workspaceId, hostWebContentsId) !== browserId
      ) {
        return false;
      }
      const target = getPaseoBrowserWebContentsForHostWindow(browserId, hostWebContentsId);
      return Boolean(target && electronWebContents.getFocusedWebContents()?.id === target.id);
    },
  };
}

const keyWatchedHosts = new Set<number>();

/** Delta 187: main sees a key before any page does; no press follows one for a second. */
function watchPersonKeys(host: Electron.WebContents): void {
  const hostId = host.id;
  if (keyWatchedHosts.has(hostId)) return;
  keyWatchedHosts.add(hostId);
  host.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown") getPressGuard().notePersonKey(hostId);
  });
  host.once("destroyed", () => {
    keyWatchedHosts.delete(hostId);
    getPressGuard().forgetHost(hostId);
  });
}

const TAB_SIZE_WAIT_MS = 1_500;
const TAB_SIZE_POLL_MS = 15;

/** Whether a tab took the size the app gave its webview; "unknown" when the page cannot tell. */
export type TabSizeOutcome = "applied" | "not-applied" | "unknown";

/**
 * Daseo delta 182: waits until a tab's page has the size browser_resize gave its webview, with the
 * app page drawing: in a hidden window the new size otherwise never reaches the tab, and the resize
 * answered success for a page still at its old width.
 *
 * Delta 191: the empty document a tab starts with often never takes a new size, but the first page
 * does, from its first script on (measured with 45.8.2). So a tab still without a page at the end
 * of the wait has its size.
 */
export async function settleTabSize(
  contents: BrowserAutomationWebContents,
  size: { width: number; height: number },
): Promise<TabSizeOutcome> {
  const lifecycle = getPaseoBrowserTabLifecycle();
  // It has no page now, and gets the new size with the next one.
  if (lifecycle.getState(contents.id) === "discarded") return "applied";
  return lifecycle.runAwake(contents.id, () =>
    hostPaintHolds.run(contents.hostWebContents, async () => {
      const deadline = Date.now() + TAB_SIZE_WAIT_MS;
      let outcome: TabSizeOutcome = "unknown";
      while (Date.now() < deadline && !contents.isDestroyed()) {
        const viewport = await readViewportWithin(contents, deadline - Date.now());
        if (viewport === "unanswered") return "unknown";
        // The wait ran out over this question; the ones before it may have been answered.
        if (viewport === "late") break;
        if (viewport === "replaced") continue;
        // One page pixel in window pixels; a phone page without a viewport tag is laid out wide and
        // shown small, so its scale is part of it.
        const pixel = (contents.getZoomFactor?.() ?? 1) * viewport.scale;
        const matches =
          Math.abs(viewport.width * pixel - size.width) <= Math.max(1, pixel) &&
          Math.abs(viewport.height * pixel - size.height) <= Math.max(1, pixel);
        if (matches) return "applied";
        outcome = "not-applied";
        await new Promise((resolve) => setTimeout(resolve, TAB_SIZE_POLL_MS));
      }
      return outcome === "not-applied" && !contents.isDestroyed() && contents.getURL() === ""
        ? "applied"
        : outcome;
    }),
  );
}

/**
 * "unanswered" when the page waits on its dialog or has gone; "late" when no answer came in `ms`;
 * "replaced" when another document took its place meanwhile, which can be asked.
 */
async function readViewportWithin(
  contents: BrowserAutomationWebContents,
  ms: number,
): Promise<{ width: number; height: number; scale: number } | "unanswered" | "late" | "replaced"> {
  if (getPaseoBrowserPageDialogs(contents.id)?.current()) return "unanswered";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      runInDocument(contents, () =>
        contents.mainFrame.executeJavaScript(
          "[window.innerWidth, window.innerHeight, window.visualViewport ? visualViewport.scale : 1]",
          false,
        ),
      ),
      new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), ms);
      }),
    ]);
    if (value === "late") return "late";
    if (!Array.isArray(value)) return "unanswered";
    const [width, height, scale] = value as unknown[];
    return typeof width === "number" && typeof height === "number"
      ? { width, height, scale: typeof scale === "number" ? scale : 1 }
      : "unanswered";
  } catch (error) {
    return error instanceof DocumentReplacedError ? "replaced" : "unanswered";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function readTabSize(
  rawInput: unknown,
): { browserId: string; width: number; height: number } | null {
  if (!rawInput || typeof rawInput !== "object") return null;
  const { browserId, width, height } = rawInput as Record<string, unknown>;
  const isLength = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  return typeof browserId === "string" && isLength(width) && isLength(height)
    ? { browserId, width, height }
    : null;
}

export function registerBrowserAutomationIpc(options?: { ipc?: IpcHandlerRegistry }): void {
  const ipc = options?.ipc ?? ipcMain;

  // Delta 92: the renderer pings while a command is unanswered. The reply needs nothing but a
  // free main thread, so a missing reply means main is blocked, not that the page is slow.
  ipc.handle("paseo:browser:ping", () => true);

  ipc.on?.(PRESS_GUARD_ANSWER_CHANNEL, (event, reply: unknown) => {
    const host = (event as { sender?: HostWebContents }).sender;
    if (host) getPressGuard().receive(host.id, reply);
  });

  ipc.handle("paseo:browser:settle-tab-size", (event, rawInput: unknown) => {
    const host = (event as { sender?: HostWebContents }).sender;
    const input = readTabSize(rawInput);
    const contents =
      host && input ? getPaseoBrowserWebContentsForHostWindow(input.browserId, host.id) : null;
    return contents && input ? settleTabSize(contents, input) : "unknown";
  });

  // Delta 93: panes show a tab's held page dialog to a person and send the answer back.
  setPaseoBrowserPageDialogSurfacePorts({
    locate: locatePageDialogSurface,
    send: (hostWebContentsId, payload) => {
      const host = electronWebContents.fromId(hostWebContentsId);
      if (host && !host.isDestroyed()) host.send(PAGE_DIALOG_SURFACE_EVENT, payload);
    },
  });
  ipc.handle("paseo:browser:watch-page-dialogs", (event) => {
    const host = (event as { sender?: HostWebContents }).sender;
    if (!host) return [];
    const hostId = host.id;
    if (!watchingHosts.has(hostId)) {
      watchingHosts.add(hostId);
      host.once("destroyed", () => {
        watchingHosts.delete(hostId);
        unwatchPaseoBrowserPageDialogs(hostId);
      });
    }
    return watchPaseoBrowserPageDialogs(hostId);
  });
  ipc.handle("paseo:browser:answer-page-dialog", (event, rawInput: unknown) => {
    const host = (event as { sender?: HostWebContents }).sender;
    const input = readPageDialogAnswer(rawInput);
    if (!host || !input) return false;
    const contents = getPaseoBrowserWebContentsForHostWindow(input.browserId, host.id);
    const dialogs = contents ? getPaseoBrowserPageDialogs(contents.id) : null;
    if (!dialogs) {
      log.info("[browser-dialogs] answer-missed", { browserId: input.browserId, reason: "no_tab" });
      return false;
    }
    if (dialogs.current()?.id !== input.dialogId) {
      log.info("[browser-dialogs] answer-missed", {
        browserId: input.browserId,
        reason: "no_dialog",
      });
      return false;
    }
    // A person's reload, back, forward, or address navigation: Chromium does not start it while
    // the page waits on a dialog, so the pane dismisses the dialog first, as an agent's does.
    if (input.forNavigation) {
      dialogs.dismissForNavigation("person");
      return true;
    }
    return (
      dialogs.answer({
        accept: input.accept,
        ...(input.promptText !== undefined ? { promptText: input.promptText } : {}),
        by: "person",
        dialogId: input.dialogId,
      }) != null
    );
  });

  // Delta 102: panes show a person's passkey account choice and send the pick back.
  installPaseoBrowserPasskeyChoiceSurface({
    locate: getPaseoBrowserRegistrationForWebContents,
    send: (hostWebContentsId, payload) => {
      const host = electronWebContents.fromId(hostWebContentsId);
      if (host && !host.isDestroyed()) host.send(PASSKEY_CHOICE_SURFACE_EVENT, payload);
    },
  });
  ipc.handle("paseo:browser:watch-passkey-choices", (event) => {
    const host = (event as { sender?: HostWebContents }).sender;
    if (!host) return [];
    const hostId = host.id;
    if (!passkeyChoiceHosts.has(hostId)) {
      passkeyChoiceHosts.add(hostId);
      host.once("destroyed", () => {
        passkeyChoiceHosts.delete(hostId);
        unwatchPaseoBrowserPasskeyChoices(hostId);
      });
    }
    return watchPaseoBrowserPasskeyChoices(hostId);
  });
  ipc.handle("paseo:browser:answer-passkey-choice", (event, rawInput: unknown) => {
    const host = (event as { sender?: HostWebContents }).sender;
    const input = readPasskeyChoiceAnswer(rawInput);
    if (!host || !input) return false;
    const contents = getPaseoBrowserWebContentsForHostWindow(input.browserId, host.id);
    if (!contents) return false;
    return (
      getPaseoBrowserPasskeys()?.answerChoice(contents.id, input.choiceId, input.credentialId) ??
      false
    );
  });

  ipc.handle("paseo:browser:execute-automation-command", async (event, rawRequest: unknown) => {
    const hostContents = (event as { sender?: HostWebContents }).sender;
    const hostWebContentsId = hostContents?.id;
    if (!hostContents || typeof hostWebContentsId !== "number") {
      return {
        requestId: readRequestId(rawRequest),
        ok: false as const,
        error: {
          code: "browser_unsupported" as const,
          message: "Browser automation requires a host window.",
        },
      };
    }
    const registry = createRegistry(hostWebContentsId);
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse(rawRequest);
    if (!parsed.success) {
      return {
        requestId: readRequestId(rawRequest),
        ok: false as const,
        error: {
          code: "browser_unsupported" as const,
          message: `Invalid automation request: ${parsed.error.message}`,
          retryable: false,
        },
      };
    }
    const execute = () =>
      Promise.resolve(
        executeAutomationCommand(parsed.data, registry, {
          snapshotEngine: hostSnapshotEngines.get(hostContents),
          streamSink: {
            sendFrame: (frame) => {
              if (hostContents.isDestroyed?.() !== true) {
                hostContents.send?.("paseo:browser:stream-frame", frame);
              }
            },
          },
        }),
      );
    // Delta 92: what happened in the agent's tabs since its last call rides on this result.
    const args = parsed.data.command.args as { browserId?: unknown } | undefined;
    const browserId = typeof args?.browserId === "string" ? args.browserId : undefined;
    const respond = async () => {
      const target = resolveCommandTargetContents(parsed.data, hostWebContentsId);
      // The phone's stream and input come without an agent id (delta 98).
      const sender = parsed.data.agentId ? "agent" : "person";
      if (target !== null && BROWSER_AUTOMATION_EDITING_COMMANDS.has(parsed.data.command.command)) {
        markPaseoBrowserEdited(target, sender);
      }
      if (target === null) return execute();
      // Delta 92: a busy or crashed page fails here, after the wake (a frozen page runs no script).
      const checkedExecute = async () => {
        if (contents && !RENDERER_RECOVERY_COMMANDS.has(parsed.data.command.command)) {
          await waitForFirstPage(contents);
        }
        // A page waiting on its own dialog answers no script; the dialog owner answers for it.
        if (
          !RENDERER_RECOVERY_COMMANDS.has(parsed.data.command.command) &&
          getPaseoBrowserPageDialogs(target)?.current() == null
        ) {
          const health = await rendererHealth.blockingHealth(target);
          if (health) {
            return {
              requestId: parsed.data.requestId,
              ok: false as const,
              error: {
                code:
                  health.state === "crashed"
                    ? ("browser_unknown_error" as const)
                    : ("browser_timeout" as const),
                message: describeRendererHealth(browserId ?? "this tab", health),
                retryable: true,
              },
            };
          }
        }
        return execute();
      };
      // An idle tab may be throttled or frozen. Every command that touches one wakes it first and
      // holds it awake until the command answers.
      // Delta 182: with the app page drawing too, or a panel the command opened never slides in.
      const drawing = COMMANDS_WITHOUT_DRAWING.has(parsed.data.command.command)
        ? null
        : electronWebContents.fromId(hostWebContentsId);
      return getPaseoBrowserTabLifecycle().runAwake(target, () =>
        hostPaintHolds.run(drawing, () => runPaseoBrowserCommandAs(target, sender, checkedExecute)),
      );
    };
    const tabEvents = getPaseoBrowserTabEvents();
    if (browserId && parsed.data.agentId) tabEvents.linkAgent(browserId, parsed.data.agentId);
    const contents = browserId
      ? getPaseoBrowserWebContentsForHostWindow(browserId, hostWebContentsId)
      : null;
    const payload = await withinDesktopLimit(parsed.data, contents, () =>
      contents
        ? runUntilTabCloses({ contents, requestId: parsed.data.requestId, run: respond })
        : respond(),
    );
    const events = tabEvents.drain({
      ...(browserId ? { browserId } : {}),
      ...(parsed.data.agentId ? { agentId: parsed.data.agentId } : {}),
    });
    return events.length > 0 ? { ...payload, events } : payload;
  });
}

const FIRST_PAGE_WAIT_MS = 3_000;
const FIRST_PAGE_POLL_MS = 15;

/**
 * Delta 190: a tab a click just opened is named to the agent before its first page is in; a command
 * sent to it at once met the empty document every tab starts with.
 */
async function waitForFirstPage(contents: {
  isDestroyed(): boolean;
  isLoading(): boolean;
  getURL(): string;
}): Promise<void> {
  const deadline = Date.now() + FIRST_PAGE_WAIT_MS;
  while (
    !contents.isDestroyed() &&
    contents.getURL() === "" &&
    contents.isLoading() &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, FIRST_PAGE_POLL_MS));
  }
}

/**
 * Delta 190: the desktop answers every command within its own limit, which the daemon's is made
 * from (time-limits.ts). What did not finish may still go on in the page; its answer is dropped.
 */
async function withinDesktopLimit(
  request: BrowserAutomationExecuteRequest,
  contents: { readonly id: number; isDestroyed(): boolean; isLoading(): boolean } | null,
  run: () => Promise<AutomationCommandPayload>,
): Promise<AutomationCommandPayload> {
  const limitMs = browserDesktopTimeLimitMs(request.command);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<AutomationCommandPayload>((resolve) => {
    timer = setTimeout(() => {
      const loading =
        contents && !contents.isDestroyed()
          ? tabLoadingInfo(contents.id, contents.isLoading())
          : null;
      const why = loading
        ? ` The tab has been loading ${Math.round(loading.loadingForMs / 1000)}s${loading.url ? ` (${loading.url})` : ""}.`
        : "";
      resolve({
        requestId: request.requestId,
        ok: false,
        error: {
          code: "browser_timeout",
          message: `browser_${request.command.command} did not finish within ${Math.round(limitMs / 1000)}s and may still take effect in the page.${why} Look at the page before you retry.`,
          retryable: true,
        },
      });
    }, limitMs);
  });
  try {
    return await Promise.race([run(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

const watchingHosts = new Set<number>();
const passkeyChoiceHosts = new Set<number>();

/** A tab's or popup's registration, with the tab a popup belongs to (its pane shows the dialog). */
function locatePageDialogSurface(contentsId: number): PageDialogSurfaceLocation | null {
  const registration = getPaseoBrowserRegistrationForWebContents(contentsId);
  if (!registration) return null;
  const metadata = getPaseoBrowserTargetMetadata(registration.browserId);
  return metadata.kind === "popup" && metadata.rootBrowserId
    ? { ...registration, rootBrowserId: metadata.rootBrowserId }
    : registration;
}

function readPageDialogAnswer(input: unknown): {
  browserId: string;
  dialogId: string;
  accept: boolean;
  promptText?: string;
  forNavigation?: boolean;
} | null {
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  if (
    typeof record.browserId !== "string" ||
    typeof record.dialogId !== "string" ||
    typeof record.accept !== "boolean"
  ) {
    return null;
  }
  return {
    browserId: record.browserId,
    dialogId: record.dialogId,
    accept: record.accept,
    ...(typeof record.promptText === "string" ? { promptText: record.promptText } : {}),
    ...(record.forNavigation === true ? { forNavigation: true } : {}),
  };
}

function resolveCommandTargetContents(
  request: { command: { command: string; args?: unknown } },
  hostWebContentsId: number,
): number | null {
  if (request.command.command === "stream_stop") {
    return null;
  }
  const args = request.command.args;
  const browserId =
    typeof args === "object" && args !== null && "browserId" in args
      ? (args as { browserId?: unknown }).browserId
      : undefined;
  if (typeof browserId !== "string") {
    return null;
  }
  return getPaseoBrowserWebContentsForHostWindow(browserId, hostWebContentsId)?.id ?? null;
}

function readRequestId(rawRequest: unknown): string {
  if (typeof rawRequest !== "object" || rawRequest === null || Array.isArray(rawRequest)) {
    return "unknown";
  }
  const requestId = (rawRequest as Record<string, unknown>).requestId;
  return typeof requestId === "string" && requestId.length > 0 ? requestId : "unknown";
}
