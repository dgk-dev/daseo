import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import { compileFunction } from "node:vm";

import type {
  BrowserAutomationCommand,
  BrowserAutomationConsoleLevel,
  BrowserAutomationConsoleLogEntry,
  BrowserAutomationDialogEvent,
  BrowserAutomationErrorCode,
  BrowserAutomationOpenDialog,
  BrowserAutomationExecuteResponse,
  BrowserAutomationExecuteRequest,
  BrowserAutomationFindCommandArgs,
  BrowserAutomationNetworkLogEntry,
  BrowserAutomationPasskeyRequest,
  BrowserAutomationPasskeysCommandArgs,
  BrowserAutomationPasskeyUseCommandArgs,
  BrowserAutomationReadCommandArgs,
  BrowserAutomationResult,
  BrowserAutomationSettleResult,
  BrowserAutomationResizeCommandArgs,
  BrowserAutomationStylesCommandArgs,
  BrowserAutomationTabReportResult,
  BrowserAutomationWaitLoadState,
  BrowserAutomationDownload,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import {
  BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS,
  BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import {
  BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS,
  BROWSER_NAVIGATION_COMMIT_LIMIT_MS,
  BROWSER_NAVIGATION_PAGE_LIMIT_MS,
  BROWSER_PAGE_FUNCTION_LIMIT_MS,
  BROWSER_VIEWPORT_CAPTURE_LIMIT_MS,
  BROWSER_WAIT_DEFAULT_MS,
} from "@getpaseo/protocol/browser-automation/time-limits";
import {
  waitForActionableRefTarget,
  waitForActionableTarget,
  type ActionabilityResult,
  type ActionableTarget,
} from "./actionability.js";
import { summarizeElementStyles, type RawElementStyles } from "./css-styles.js";
import type { DeviceEmulation } from "./device-emulation.js";
import {
  clickElement,
  describePageMadeClick,
  dragWithRealMouse,
  type PageMadeReason,
  readyForPress,
  type RealPress,
} from "./element-press.js";
import {
  describeKeptPicker,
  endPickerGuard,
  pickerValueForm,
  withPickersClosed,
  type FileChoice,
  type FileChooserHold,
  type KeptPicker,
} from "./file-chooser.js";
import { dispatchFocusIsolatedClick, dispatchFocusIsolatedDrag } from "./focus-isolated-input.js";
import type { ScreencastFramePayload, ScreencastOptions } from "./screencast.js";
import { planStreamInputCdpSteps } from "./stream-input.js";
import {
  FullPageCaptureUnsupportedError,
  hasWholeSize,
  TabPartlyDrawnError,
  type FullPageCapture,
} from "./full-page-capture.js";
import type { TabLoadingInfo } from "./load-tracker.js";
import type { NetworkCaptureControl } from "./network-capture.js";
import {
  exportNetworkCapture,
  NetworkExportRefusal,
  type NetworkExportEnvironment,
} from "./network-export.js";
import { CdpQueueTimeoutError } from "./cdp-session-queue.js";
import { serializeEvaluateValue } from "./evaluate-serialize.js";
import { PageNotRespondingError } from "./renderer-health.js";
import { askAgainWhenReplaced, DocumentReplacedError } from "./replaced-document.js";
import type { HeldPageDialog, PageDialogController, PageDialogPreArm } from "./page-dialogs.js";
import {
  getPaseoBrowserPasskeys,
  getPaseoBrowserPasskeysUnavailableReason,
  hostOf,
  maskAccountName,
  type WaitingPasskeyRequest,
} from "./passkeys.js";
import { capReadContent, parseReadScriptResult } from "./read.js";
import { buildReadScript } from "./read-script.js";
import {
  describeInputEffect,
  observeInputEffect,
  type HostInputEffect,
  type InputEffect,
  type InputEffectHostSignals,
  type NavigationEnd,
} from "./input-effect.js";
import { watchPageSettle, type PageSettleWatch } from "./page-settle.js";
import {
  PENDING_FILES_SCRIPT,
  readPendingFiles,
  runRequestedNavigation,
  type RequestedNavigationOutcome,
} from "./requested-navigation.js";
import {
  type BrowserFillResult,
  type BrowserSelectFailure,
  BrowserSnapshotEngine,
  type BrowserRefTarget,
  type ScriptPage,
} from "./snapshot-engine.js";
import { FIELD_WRITES_SOURCE } from "./aria-snapshot-script.js";
import {
  armTypedValueScript,
  EDITOR_WAIT_MS,
  KEYS_WAIT_MS,
  readEditorScript,
  readTypedOutcome,
  characterWithoutKey,
  FOCUS_WITHOUT_TEXT_SCRIPT,
  takesTextScript,
  TEXT_WAIT_MS,
  type TypedOutcome,
} from "./typed-value.js";
import {
  FOCUSED_FRAME_SCRIPT,
  FRAME_SCRIPT_TIMEOUT_MS,
  FrameLocator,
  runFrameScript,
  type FrameInput,
  type TabFrame,
} from "./frames.js";
import {
  dispatchTrustedClick,
  dispatchTrustedDrag,
  dispatchTrustedHover,
  dispatchTrustedKey,
  isActivationKey,
  KEY_NAME_HELP,
  readKeyName,
  dispatchTrustedScroll,
  planHover,
  type CdpInputStep,
  type ClickInputOptions,
  type IsolatedKeyboardInputEvent,
} from "./trusted-input.js";

export interface TabContents {
  readonly id: number;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  isLoading(): boolean;
  /** How long the current load has run, and its URL; null when not loading. */
  getLoadingInfo?(): TabLoadingInfo | null;
  isDestroyed(): boolean;
  /** Rejects with DocumentReplacedError when the page's document is replaced before the answer. */
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  /** Delta 191: changes whenever the main frame commits another document. */
  documentNumber?(): number;
  insertText(text: string): Promise<void>;
  loadURL(url: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  capturePage(options?: TabCapturePageOptions): Promise<TabImage>;
  captureFullPage?(options?: {
    signal?: AbortSignal;
    budgetMs?: number;
  }): Promise<TabFullPageCapture>;
  /**
   * Delta 190: ends the page's process when the page does not answer, so that it can be loaded
   * again. `shared` names what else lives in that process, and nothing was ended.
   */
  restartIfStuck?(): Promise<
    { kind: "answering" | "restarted" } | { kind: "shared"; with: string }
  >;
  /** Delta 190: whether the page answers a trivial script in time. */
  answers?(timeoutMs: number): Promise<boolean>;
  /** The page's zoom, as the person set it; 1 when absent. */
  getZoomFactor?(): number;
  invalidate(): void;
  /** Runs a pixel capture with the tab producing frames (upstream #4646). */
  withFrameProduction<T>(capture: () => Promise<T>): Promise<T>;
  sendInputEvent(event: IsolatedKeyboardInputEvent): void;
  startScreencast?(
    options: ScreencastOptions,
    onFrame: (frame: ScreencastFramePayload) => void,
  ): Promise<void>;
  stopScreencast?(): Promise<void>;
  getConsoleMessages?(): BrowserAutomationConsoleLogEntry[];
  /** Delta 190: older messages the tab's list no longer holds. */
  getDroppedConsoleCount?(): number;
  /** Daseo delta 93: the tab's page-dialog owner (page-dialogs.ts). */
  pageDialogs?: TabPageDialogs;
  sendDebugCommand?(command: string, params?: Record<string, unknown>): Promise<unknown>;
  /** Daseo delta 187: real mouse input with the person's keyboard kept (element-press.ts). */
  realPress?: RealPress;
  /** Daseo delta 187: presses a control and answers the file chooser it opens. */
  chooseFiles?(files: string[], press: () => Promise<boolean>): Promise<FileChoice>;
  /** Daseo delta 190: file choosers are handed over instead of shown until the hold is released. */
  holdFileChoosers?(): Promise<FileChooserHold>;
  /** Daseo delta 187: input steps into a frame of another process, in its own coordinates. */
  sendFrameSteps?(frameId: number, steps: CdpInputStep[]): Promise<void>;
  /**
   * Calls `listener` when the main frame commits a cross-document navigation, with the HTTP
   * response that committed it when there was one; returns an unsubscribe.
   */
  onMainFrameNavigated?(
    listener: (url: string, response?: MainFrameNavigationResponse) => void,
  ): () => void;
  /**
   * Daseo delta 100: calls `listener` when a main-frame navigation starts (same-document moves
   * included), and when the tab opens a popup, a tab, or a download; each returns an unsubscribe.
   */
  onMainFrameNavigationStarted?(listener: (url: string, sameDocument: boolean) => void): () => void;
  /** Daseo delta 190: a server redirect of the main frame's navigation; returns an unsubscribe. */
  onMainFrameRedirected?(listener: (url: string) => void): () => void;
  /** Daseo delta 123: main-frame did-fail-load (URL, net error code, its name); returns an unsubscribe. */
  onMainFrameLoadFailed?(
    listener: (url: string, errorCode: number, errorDescription: string) => void,
  ): () => void;
  /** Daseo delta 123: dom-ready of the main frame's document; returns an unsubscribe. */
  onMainFrameDomReady?(listener: () => void): () => void;
  /** Daseo delta 123: did-stop-loading; returns an unsubscribe. */
  onStopLoading?(listener: () => void): () => void;
  /** Daseo delta 123: one main.log line for a stage of a tab command (URLs as origin and path). */
  logBrowserStage?(
    scope: string,
    stage: string,
    fields: Record<string, string | number | boolean | null | undefined>,
  ): void;
  onTargetOpened?(listener: (event: TabOpenedTarget) => void): () => void;
  /** The tab's opt-in request capture; one per tab, idle until started. */
  getNetworkCapture?(): NetworkCaptureControl;
  /**
   * Delta 92: the tab's pending or next agent download, once it is done; null at the deadline.
   */
  waitForDownload?(timeoutMs: number): Promise<BrowserAutomationDownload | null>;
  /**
   * Turns device emulation on, changes it, or (all fields absent) clears it; returns what the
   * tab now emulates, null for none.
   */
  setDeviceEmulation?(request: {
    mobile?: boolean;
    userAgent?: string;
    deviceScaleFactor?: number;
  }): Promise<DeviceEmulation | null>;
  /** Matched CSS rules and computed style of the element the expression returns. */
  collectElementStyles?(elementExpression: string): Promise<RawElementStyles | "stale_ref">;
  /** Daseo delta 110: every frame below the main frame, as it is at the call. */
  listFrames?(): TabFrame[];
  /**
   * Daseo delta 110: text or one key into an out-of-process frame (see TabFrame.outOfProcess),
   * through that frame's own DevTools target.
   */
  sendFrameInput?(frameId: number, input: FrameInput): Promise<void>;
}

export type TabPageDialogs = Pick<
  PageDialogController,
  "current" | "whenClosed" | "runCommand" | "answer" | "refuseCommand" | "dismissForNavigation"
> &
  Partial<Pick<PageDialogController, "onOpening">>;

export type TabOpenedTarget = Extract<HostInputEffect, { kind: "opened" }>;

export interface MainFrameNavigationResponse {
  httpStatus: number;
  httpStatusText: string;
}

export interface TabImage {
  toPNG(): Uint8Array;
  getSize(): { width: number; height: number };
}

export type TabFullPageCapture = Pick<FullPageCapture, "pageCut" | "encodePng"> & {
  image: TabImage;
};

export interface TabCapturePageOptions {
  stayHidden?: boolean;
  /** Area of the viewport to capture, in window pixels; the whole viewport when absent. */
  rect?: { x: number; y: number; width: number; height: number };
}

export interface BrowserRegistry {
  listRegisteredBrowserIds(): string[];
  listRegisteredBrowserIdsForWorkspace(workspaceId: string): string[];
  getTabContents(browserId: string): TabContents | null;
  getBrowserWorkspaceId(browserId: string): string | null;
  getWorkspaceActiveBrowserId(workspaceId: string): string | null;
  isBrowserInputFocused(browserId: string): boolean;
  /** Daseo delta 60: whether the Mac app window itself has keyboard focus (the owner is at the Mac). */
  isHostWindowFocused?(): boolean;
  getBrowserTargetMetadata?(browserId: string): {
    kind: "tab" | "popup";
    rootBrowserId?: string;
    openerBrowserId?: string;
  };
  /** Daseo delta 97: every resident tab's lifecycle state and renderer memory, read-only. */
  reportTabs?(): Promise<Omit<BrowserAutomationTabReportResult, "command">>;
  /** Daseo delta 99: the app version and default folder a network export uses. */
  networkExportEnvironment?(): Pick<NetworkExportEnvironment, "appVersion" | "defaultDirectory">;
}

export type AutomationCommandPayload = BrowserAutomationExecuteResponse["payload"];
type FailurePayload = Extract<AutomationCommandPayload, { ok: false }>;

const defaultSnapshotEngine = new BrowserSnapshotEngine();
const WAIT_POLL_INTERVAL_MS = 25;
// Delta 175: shorter for a click or key, which may have waited for its element first; together they
// must stay inside the broker's 15 s, or an input that went through would be reported as failed.
const INPUT_NAVIGATION_COMMIT_WAIT_MS = 5_000;
const ERR_ABORTED = -3;
const PIXEL_CAPTURE_RETRY_INTERVAL_MS = 200;
// A tab just woken from frozen or throttled may still show its last surface. Waiting for two
// animation frames lets pending DOM updates paint first. Best effort: a page whose frames never
// arrive (a hidden window) still gets the invalidate-and-retry capture it always had.
const PIXEL_CAPTURE_PAINT_WAIT_MS = 1_000;
const VIEWPORT_SIZE_SOURCE =
  "[innerWidth, innerHeight, visualViewport ? visualViewport.scale : 1, devicePixelRatio]";
const WAIT_FOR_PAINT_SCRIPT = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(${VIEWPORT_SIZE_SOURCE}))))`;
// How long a picture may stay cut before it fails: the app draws a tab larger than its window whole
// from the moment the picture is asked for (delta 190).
const WHOLE_PICTURE_WAIT_MS = 2_000;
const WHOLE_PICTURE_RETRY_MS = 30;
const SCREENSHOT_NO_FRAME_MESSAGE = "The tab has not painted yet. Retry the screenshot.";
const ALLOWED_PAGE_URL_PROTOCOLS = new Set(["http:", "https:"]);
const MAX_EVALUATE_RESULT_JSON_LENGTH = 80_000;
const MAX_EVALUATE_RESULT_PREVIEW_LENGTH = 79_000;
const MAX_EVALUATE_ERROR_MESSAGE_LENGTH = 2_000;
// Captures of one tab run one after another: a full-page capture scrolls the page it reads. Daseo
// delta 182: one queue per tab. A single queue for all of them came from the time a capture changed
// the shared host surface; a tab that did not paint then held every other agent's for 5 s.
const pixelCaptureQueues = new Map<number, Promise<void>>();

function fail(
  requestId: string,
  code: BrowserAutomationErrorCode,
  message: string,
  retryable = false,
): FailurePayload {
  return { requestId, ok: false, error: { code, message, retryable } };
}

// Daseo delta 93. Commands that run while a confirm or prompt holds the page: they do not need the
// page's script thread, or they take the page away (which dismisses the dialog first).
const COMMANDS_PAST_OPEN_DIALOG: ReadonlySet<BrowserAutomationCommand["command"]> = new Set([
  "handle_dialog",
  "navigate",
  "back",
  "forward",
  "reload",
  "close_tab",
  "list_tabs",
  "new_tab",
  "logs",
  "network",
  "network_export",
  "resize",
  "stream_start",
  "stream_stop",
  "passkeys",
  "passkey_use",
]);
const NAVIGATION_COMMANDS: ReadonlySet<BrowserAutomationCommand["command"]> = new Set([
  "navigate",
  "back",
  "forward",
  "reload",
]);
// Daseo delta 104: actions that take `snapshot` and answer with the settled page's snapshot.
const SNAPSHOT_AFTER_COMMANDS: ReadonlySet<BrowserAutomationCommand["command"]> = new Set([
  "click",
  "fill",
  "type",
  "keypress",
  "select",
  "hover",
  "scroll",
  "navigate",
  "back",
  "forward",
  "reload",
  "handle_dialog",
]);
// After an answer the page runs on; a follow-up dialog it opens synchronously (a confirm is often
// followed by an alert) is caught within this window.
const DIALOG_FOLLOW_UP_SETTLE_MS = 1_500;

/**
 * Daseo delta 93: every command on a tab runs under the tab's dialog owner. Dialogs answered while
 * it ran (and queued since the tab's last command) come back with its result; a confirm or prompt
 * it leaves open ends the command at once with `openDialog`, since the page is blocked until
 * someone answers. A command that needs the page while a dialog holds it is refused at once.
 */
async function runWithPageDialogs(
  request: BrowserAutomationExecuteRequest,
  browserId: string,
  dialogs: TabPageDialogs,
  run: () => AutomationCommandPayload | Promise<AutomationCommandPayload>,
): Promise<AutomationCommandPayload> {
  const { requestId, command } = request;
  if (!COMMANDS_PAST_OPEN_DIALOG.has(command.command)) {
    const refused = dialogs.refuseCommand();
    if (refused) {
      return withDialogFields(
        fail(requestId, "browser_denied", dialogOpenMessage(browserId, refused.dialog), true),
        refused.dialogs,
        openDialogInfo(browserId, refused.dialog),
      );
    }
  }
  // A held dialog blocks the page's navigation until it is answered (measured with Electron
  // 44.10.2: loadURL waited 8 s and more), so an agent that navigates dismisses it first.
  if (NAVIGATION_COMMANDS.has(command.command)) dialogs.dismissForNavigation();
  // Commands that do not need the page (logs, network, handle_dialog itself) run to their end;
  // the others, navigations included, end at once when the page holds a dialog.
  const returnWhenHeld =
    !COMMANDS_PAST_OPEN_DIALOG.has(command.command) || NAVIGATION_COMMANDS.has(command.command);
  const outcome = await dialogs.runCommand(
    { preArm: readDialogPreArm(command), returnWhenHeld },
    async () => run(),
  );
  if (outcome.kind === "done") {
    const open = dialogs.current();
    return withDialogFields(
      outcome.result,
      outcome.dialogs,
      open ? openDialogInfo(browserId, open) : undefined,
    );
  }
  const openDialog = openDialogInfo(browserId, outcome.dialog);
  const result = resultWhileDialogHeld(command, browserId);
  if (result) {
    return withDialogFields({ requestId, ok: true, result }, outcome.dialogs, openDialog);
  }
  return withDialogFields(
    fail(
      requestId,
      "browser_denied",
      `The page opened a ${outcome.dialog.type} dialog while ${toolNameFor(command)} ran, so this command has no result. ${dialogOpenMessage(browserId, outcome.dialog)}`,
    ),
    outcome.dialogs,
    openDialog,
  );
}

function toolNameFor(command: BrowserAutomationCommand): string {
  // The settle command is browser_wait settled, or the page snapshot of browser_new_tab.
  return command.command === "settle" ? "browser_wait" : `browser_${command.command}`;
}

function withDialogFields(
  payload: AutomationCommandPayload,
  dialogs: BrowserAutomationDialogEvent[],
  openDialog: BrowserAutomationOpenDialog | undefined,
): AutomationCommandPayload {
  const merged = [...dialogs, ...(payload.dialogs ?? [])];
  return {
    ...payload,
    ...(merged.length > 0 ? { dialogs: merged } : {}),
    ...(openDialog ? { openDialog } : {}),
  };
}

function openDialogInfo(browserId: string, dialog: HeldPageDialog): BrowserAutomationOpenDialog {
  return {
    browserId,
    type: dialog.type,
    message: dialog.message,
    ...(dialog.defaultValue !== undefined ? { defaultValue: dialog.defaultValue } : {}),
    ...(dialog.url !== undefined ? { url: dialog.url } : {}),
    openedAt: dialog.openedAt,
    ...(dialog.expiresAt !== undefined ? { expiresAt: dialog.expiresAt } : {}),
  };
}

function dialogOpenMessage(browserId: string, dialog: HeldPageDialog): string {
  const defaultText =
    dialog.type === "prompt" && dialog.defaultValue !== undefined
      ? ` (default ${JSON.stringify(dialog.defaultValue)})`
      : "";
  const answer =
    dialog.type === "prompt"
      ? "browser_handle_dialog with accept true and promptText, or accept false"
      : "browser_handle_dialog with accept true or false";
  return `A ${dialog.type} dialog is open on tab ${browserId}: ${JSON.stringify(dialog.message)}${defaultText}. The page waits until it is answered: call ${answer}, or navigate away.`;
}

function readDialogPreArm(command: BrowserAutomationCommand): PageDialogPreArm | undefined {
  if (
    command.command !== "click" &&
    command.command !== "keypress" &&
    command.command !== "evaluate"
  ) {
    return undefined;
  }
  const { dialog, promptText } = command.args;
  if (!dialog) return undefined;
  return { action: dialog, ...(promptText !== undefined ? { promptText } : {}) };
}

/** The result of an action that did its part before the page opened a dialog and blocked. */
function resultWhileDialogHeld(
  command: BrowserAutomationCommand,
  browserId: string,
): BrowserAutomationResult | null {
  switch (command.command) {
    case "click":
      return { command: "click", browserId, ref: command.args.ref };
    case "fill":
      return { command: "fill", browserId, ref: command.args.ref };
    case "type":
      return { command: "type", browserId, ...(command.args.ref ? { ref: command.args.ref } : {}) };
    case "keypress":
      return {
        command: "keypress",
        browserId,
        key: command.args.key,
        ...(command.args.ref ? { ref: command.args.ref } : {}),
      };
    case "select":
      return { command: "select", browserId, ref: command.args.ref, value: command.args.value };
    case "hover":
      return { command: "hover", browserId, ref: command.args.ref };
    case "drag":
      return {
        command: "drag",
        browserId,
        sourceRef: command.args.sourceRef,
        targetRef: command.args.targetRef,
      };
    case "scroll":
      return {
        command: "scroll",
        browserId,
        deltaX: command.args.deltaX,
        deltaY: command.args.deltaY,
        ...(command.args.ref ? { ref: command.args.ref } : {}),
      };
    case "upload":
      return {
        command: "upload",
        browserId,
        ref: command.args.ref,
        filePaths: command.args.filePaths,
      };
    case "navigate":
      return { command: "navigate", browserId, url: command.args.url };
    case "back":
      return { command: "back", browserId };
    case "forward":
      return { command: "forward", browserId };
    case "reload":
      return { command: "reload", browserId };
    default:
      return null;
  }
}

class ScreenshotNoFrameError extends Error {
  public constructor(message = SCREENSHOT_NO_FRAME_MESSAGE) {
    super(message);
    this.name = "ScreenshotNoFrameError";
  }
}

class ScreenshotCaptureTimeoutError extends Error {
  public constructor() {
    super("Full-page screenshot exceeded the 30-second capture budget.");
    this.name = "ScreenshotCaptureTimeoutError";
  }
}

function isScreenshotNoFrameError(error: unknown): error is ScreenshotNoFrameError {
  return error instanceof ScreenshotNoFrameError;
}

function screenshotNoFrameFailure(
  requestId: string,
  error: ScreenshotNoFrameError,
): FailurePayload {
  return fail(requestId, "screenshot_no_frame", error.message, true);
}

interface PixelCaptureOptions {
  timeoutMs?: number;
  createTimeoutError?: () => Error;
  waitForCaptureAfterTimeout?: boolean;
}

async function withPixelCaptureTimeout<T>(input: {
  capture: Promise<T>;
  timeoutMs: number;
  abort: (reason: Error) => void;
  createTimeoutError: () => Error;
  waitForCaptureAfterTimeout: boolean;
}): Promise<T> {
  if (input.timeoutMs <= 0) {
    const error = input.createTimeoutError();
    input.abort(error);
    if (input.waitForCaptureAfterTimeout) {
      await input.capture.catch(() => undefined);
    }
    throw error;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timeoutError: Error | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      timeoutError = input.createTimeoutError();
      input.abort(timeoutError);
      reject(timeoutError);
    }, input.timeoutMs);
  });

  try {
    return await Promise.race([input.capture, timeout]);
  } catch (error) {
    if (error === timeoutError && input.waitForCaptureAfterTimeout) {
      await input.capture.catch(() => undefined);
    }
    throw error;
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function runSerializedPixelCapture<T>(
  contentsId: number,
  capture: () => Promise<T>,
): Promise<T> {
  const previous = pixelCaptureQueues.get(contentsId) ?? Promise.resolve();
  let releaseCurrent = () => {};
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.catch(() => {}).then(() => current);
  pixelCaptureQueues.set(contentsId, tail);

  await previous.catch(() => {});
  try {
    return await capture();
  } finally {
    releaseCurrent();
    if (pixelCaptureQueues.get(contentsId) === tail) {
      pixelCaptureQueues.delete(contentsId);
    }
  }
}

async function capturePixelFrameWithRetry<T>(
  contents: TabContents,
  capture: (signal: AbortSignal) => Promise<T>,
  deadline: number,
  options: PixelCaptureOptions = {},
): Promise<T> {
  const createTimeoutError = options.createTimeoutError ?? (() => new ScreenshotNoFrameError());
  while (Date.now() < deadline) {
    const controller = new AbortController();
    try {
      contents.invalidate();
      return await withPixelCaptureTimeout({
        capture: capture(controller.signal),
        timeoutMs: deadline - Date.now(),
        abort: (reason) => controller.abort(reason),
        createTimeoutError,
        waitForCaptureAfterTimeout: options.waitForCaptureAfterTimeout ?? false,
      });
    } catch (error) {
      if (isScreenshotNoFrameError(error) || error instanceof ScreenshotCaptureTimeoutError) {
        throw error;
      }
      if (!isKnownNoFrameCaptureError(error)) {
        throw error;
      }
      await delay(Math.min(PIXEL_CAPTURE_RETRY_INTERVAL_MS, Math.max(0, deadline - Date.now())));
    }
  }
  throw createTimeoutError();
}

function isKnownNoFrameCaptureError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("UnknownVizError") ||
    message.includes("No frame") ||
    message.includes("no painted frame")
  );
}

/** The tab's viewport: its size in window pixels, and how many a picture may have for each. */
interface TabViewport {
  width: number;
  height: number;
  zoom: number;
  pixelRatio: number;
}

function readTabViewport(contents: TabContents, value: unknown): TabViewport | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "number" && entry > 0)) {
    return null;
  }
  const [innerWidth, innerHeight, pageScale, devicePixelRatio] = value as number[];
  if (!innerWidth || !innerHeight || !pageScale || !devicePixelRatio) return null;
  const zoom = contents.getZoomFactor?.() ?? 1;
  return {
    width: innerWidth * pageScale * zoom,
    height: innerHeight * pageScale * zoom,
    zoom,
    pixelRatio: devicePixelRatio / zoom,
  };
}

/** Waits for a painted frame, and says how large the viewport is; null when the page did not. */
async function waitForPaint(contents: TabContents, deadline: number): Promise<TabViewport | null> {
  const waitMs = Math.min(PIXEL_CAPTURE_PAINT_WAIT_MS, deadline - Date.now());
  if (waitMs <= 0) {
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const painted = await Promise.race([
      contents.executeJavaScript(WAIT_FOR_PAINT_SCRIPT).catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs);
      }),
    ]);
    if (painted !== undefined) return readTabViewport(contents, painted);
    // No frame came; the size can still be asked for.
    const asked = await pollBeforeDeadline(
      contents.executeJavaScript(VIEWPORT_SIZE_SOURCE).catch(() => undefined),
      Math.min(deadline, Date.now() + PIXEL_CAPTURE_PAINT_WAIT_MS),
    );
    return asked.kind === "value" ? readTabViewport(contents, asked.value) : null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Paint and pixel capture share one deadline, so the paint wait never extends the budget.
async function runPaintedPixelCapture<T>(
  contents: TabContents,
  capture: (signal: AbortSignal, viewport: TabViewport | null) => Promise<T>,
  options?: PixelCaptureOptions,
): Promise<T> {
  return runSerializedPixelCapture(contents.id, () =>
    contents.withFrameProduction(async () => {
      const deadline = Date.now() + (options?.timeoutMs ?? BROWSER_VIEWPORT_CAPTURE_LIMIT_MS);
      const viewport = await waitForPaint(contents, deadline);
      return capturePixelFrameWithRetry(
        contents,
        (signal) => capture(signal, viewport),
        deadline,
        options,
      );
    }),
  );
}

async function capturePaintedViewport(contents: TabContents): Promise<TabImage> {
  return runPaintedPixelCapture(contents, (signal, viewport) =>
    captureWhole(() => contents.capturePage({ stayHidden: false }), viewport, viewport, signal),
  );
}

/**
 * Delta 190: takes the picture until it has every pixel of `area` (window pixels). Chromium copies
 * only what it has drawn of a tab, and its answer says nothing about the rest.
 */
async function captureWhole(
  capture: () => Promise<TabImage>,
  area: { width: number; height: number } | null,
  viewport: TabViewport | null,
  signal: AbortSignal,
): Promise<TabImage> {
  const deadline = Date.now() + WHOLE_PICTURE_WAIT_MS;
  for (;;) {
    const image = await capture();
    if (!area || !viewport) return image;
    const size = image.getSize();
    // A picture comes in window pixels, or in the display's on a high-density one.
    const whole = [1, viewport.pixelRatio].some((scale) =>
      hasWholeSize(size, { width: area.width * scale, height: area.height * scale }),
    );
    if (whole) return image;
    if (Date.now() >= deadline || signal.aborted) {
      throw new TabPartlyDrawnError(size, {
        width: Math.round(area.width),
        height: Math.round(area.height),
      });
    }
    await delay(WHOLE_PICTURE_RETRY_MS);
  }
}

function tabInfoFromContents(
  browserId: string,
  contents: TabContents,
  activeBrowserId: string | null,
  workspaceId: string | null,
  metadata?: {
    kind: "tab" | "popup";
    rootBrowserId?: string;
    openerBrowserId?: string;
  },
) {
  const isLoading = contents.isLoading();
  const loading = isLoading ? (contents.getLoadingInfo?.() ?? null) : null;
  return {
    browserId,
    ...(workspaceId ? { workspaceId } : {}),
    ...(metadata?.kind === "popup"
      ? {
          kind: "popup" as const,
          ...(metadata.rootBrowserId ? { rootBrowserId: metadata.rootBrowserId } : {}),
          ...(metadata.openerBrowserId ? { openerBrowserId: metadata.openerBrowserId } : {}),
        }
      : {}),
    // A tab whose first navigation has not committed has no URL yet; report
    // the one it is loading.
    url: contents.getURL() || loading?.url || "",
    title: contents.getTitle(),
    isActive: activeBrowserId === browserId,
    isLoading,
    ...(loading ? { loadingForMs: loading.loadingForMs } : {}),
    canGoBack: contents.canGoBack(),
    canGoForward: contents.canGoForward(),
  };
}

export interface BrowserStreamSink {
  sendFrame(frame: ScreencastFramePayload & { browserId: string }): void;
}

export function executeAutomationCommand(
  request: BrowserAutomationExecuteRequest,
  registry: BrowserRegistry,
  options?: { snapshotEngine?: BrowserSnapshotEngine; streamSink?: BrowserStreamSink },
): AutomationCommandPayload | Promise<AutomationCommandPayload> {
  const { requestId, command } = request;
  const workspaceId = request.workspaceId;
  const snapshotEngine = options?.snapshotEngine ?? defaultSnapshotEngine;
  const handler = commandHandlers[command.command];

  let inputEffect: InputEffect | null = null;
  const run = () =>
    handler({
      request,
      command,
      requestId,
      workspaceId,
      registry,
      snapshotEngine,
      streamSink: options?.streamSink,
      onInputEffect: (effect) => {
        inputEffect = effect;
      },
    });
  const tabDialogs = resolveTabPageDialogs(command, workspaceId, registry);
  const runCommand = () =>
    tabDialogs ? runWithPageDialogs(request, tabDialogs.browserId, tabDialogs.dialogs, run) : run();
  const payload = requestsPageAfter(command)
    ? runWithPageAfter({
        request,
        registry,
        snapshotEngine,
        dialogs: tabDialogs?.dialogs ?? null,
        runCommand,
        inputEffect: () => inputEffect,
      })
    : runCommand();
  if (!(payload instanceof Promise)) {
    return payload;
  }
  // Delta 92: a tab whose DevTools session stopped answering is a retryable timeout that names
  // the CDP method, not an unknown error.
  return payload.catch((error: unknown) => {
    if (error instanceof CdpQueueTimeoutError || error instanceof PageNotRespondingError) {
      return fail(requestId, "browser_timeout", error.message, true);
    }
    // Delta 191: never run again here. What acts may have done its part before the page went.
    if (error instanceof DocumentReplacedError) {
      return fail(
        requestId,
        "browser_timeout",
        `${toolNameFor(command)} has no answer: the ${error.owner} went to another document while it ran. It may still have taken effect. Look at the page before you retry.`,
        true,
      );
    }
    throw error;
  });
}

function requestsPageAfter(command: BrowserAutomationCommand): boolean {
  return (
    SNAPSHOT_AFTER_COMMANDS.has(command.command) &&
    (command.args as { snapshot?: unknown }).snapshot === true
  );
}

/**
 * Daseo delta 104: an action sent with `snapshot`. The tab's requests are watched from before the
 * action, so what the action itself sends (a fetch behind a button) keeps the page from counting
 * as settled; then the page settles and its snapshot rides on the result as `pageAfter`. A failed
 * action, or one that left a confirm or prompt open, returns as it would without `snapshot`.
 */
async function runWithPageAfter(input: {
  request: BrowserAutomationExecuteRequest;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
  dialogs: TabPageDialogs | null;
  runCommand: () => AutomationCommandPayload | Promise<AutomationCommandPayload>;
  /** What the click or activation key was seen to do, once `runCommand` answered. */
  inputEffect: () => InputEffect | null;
}): Promise<AutomationCommandPayload> {
  const { request, registry, snapshotEngine, dialogs } = input;
  const { requestId, workspaceId, command } = request;
  const browserId = (command.args as { browserId: string }).browserId;
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return input.runCommand();
  }
  // A navigation replaces the document the observer would sit in, and a page held by a dialog
  // runs no script until it is answered.
  const navigates = NAVIGATION_COMMANDS.has(command.command);
  const pageBlocked = dialogs?.current() != null;
  const watch = await watchPageSettle(target.contents, {
    observeDom: !navigates && !pageBlocked,
    beforeAction: !navigates,
    pageBlocked,
  });
  try {
    const payload = await input.runCommand();
    if (!payload.ok || payload.openDialog) {
      return payload;
    }
    const settle = (signal?: AbortSignal) =>
      settleTab({
        requestId,
        workspaceId,
        target,
        watch,
        timeoutMs: BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS,
        expectFirstSign: awaitsFirstSign(command, input.inputEffect()),
        snapshot: true,
        registry,
        snapshotEngine,
        ...(signal ? { signal } : {}),
      });
    if (!dialogs) {
      return { ...payload, pageAfter: await settle() };
    }
    // A dialog the page opens while it settles is answered or held as during any command.
    const abort = new AbortController();
    const outcome = await dialogs.runCommand({ returnWhenHeld: true }, () => settle(abort.signal));
    const merged = [...(payload.dialogs ?? []), ...outcome.dialogs];
    const withDialogs = { ...payload, ...(merged.length > 0 ? { dialogs: merged } : {}) };
    if (outcome.kind === "held") {
      abort.abort();
      return { ...withDialogs, openDialog: openDialogInfo(target.browserId, outcome.dialog) };
    }
    const open = dialogs.current();
    return {
      ...withDialogs,
      pageAfter: outcome.result,
      ...(open ? { openDialog: openDialogInfo(target.browserId, open) } : {}),
    };
  } finally {
    releaseSettleWatch(watch, dialogs);
  }
}

/**
 * Daseo delta 182. Ending the watch sends Network.disable, which a page blocked by its own confirm
 * does not answer: awaiting it held the click that opened the dialog for the CDP queue's 10 s. The
 * answer never waits for it, and while a dialog is open the watch stays, so the browser_handle_dialog
 * that answers it sees the requests the page sends at that moment.
 */
function releaseSettleWatch(watch: PageSettleWatch, dialogs: TabPageDialogs | null): void {
  void (dialogs?.whenClosed() ?? Promise.resolve()).then(() => watch.release());
}

// A submit the page took over has nothing to show for it yet either.
const UNSEEN_EFFECTS: ReadonlySet<InputEffect["kind"]> = new Set([
  "none",
  "focus",
  "submit-cancelled",
  "submitted",
]);

/**
 * A click or key after which nothing happened yet, or a confirm just accepted: the page may start
 * its request a second later, and until then it looks finished with the old content.
 */
function awaitsFirstSign(command: BrowserAutomationCommand, effect: InputEffect | null): boolean {
  if (command.command === "handle_dialog") return command.args.accept;
  return effect !== null && UNSEEN_EFFECTS.has(effect.kind);
}

// Daseo delta 104: browser_wait settled, and the snapshot of a tab browser_new_tab opened.
async function executeSettle(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "settle" }>["args"],
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const watch = await watchPageSettle(target.contents, { observeDom: true });
  try {
    return {
      requestId,
      ok: true,
      result: await settleTab({
        requestId,
        workspaceId,
        target,
        watch,
        timeoutMs: args.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS,
        snapshot: args.snapshot === true,
        registry,
        snapshotEngine,
      }),
    };
  } finally {
    releaseSettleWatch(watch, target.contents.pageDialogs ?? null);
  }
}

async function settleTab(input: {
  requestId: string;
  workspaceId: string | undefined;
  target: ResolvedTabTarget;
  watch: PageSettleWatch;
  timeoutMs: number;
  expectFirstSign?: boolean;
  snapshot: boolean;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
  signal?: AbortSignal;
}): Promise<BrowserAutomationSettleResult> {
  const { target } = input;
  const outcome = await input.watch.settle({
    deadline: Date.now() + input.timeoutMs,
    ...(input.expectFirstSign ? { expectFirstSign: true } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const result: BrowserAutomationSettleResult = {
    command: "settle",
    browserId: target.browserId,
    ...outcome,
    ...(outcome.loading ? { stillLoading: await readStillLoading(target.contents) } : {}),
  };
  if (!input.snapshot || input.signal?.aborted) {
    return result;
  }
  if (target.contents.pageDialogs?.current()) {
    return { ...result, snapshotError: "A page dialog is open, so the page cannot be read." };
  }
  try {
    const polled = await pollBeforeDeadline(
      executeSnapshot(
        input.requestId,
        input.workspaceId,
        target.browserId,
        {},
        input.registry,
        input.snapshotEngine,
      ),
      Date.now() + BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS,
    );
    if (polled.kind === "deadline") {
      return {
        ...result,
        snapshotError: `The page did not answer the snapshot within ${BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS / 1000}s.`,
      };
    }
    const payload = polled.value;
    if (!payload.ok) {
      return { ...result, snapshotError: payload.error.message };
    }
    return payload.result.command === "snapshot" ? { ...result, snapshot: payload.result } : result;
  } catch (error) {
    return { ...result, snapshotError: `The snapshot failed: ${evaluateErrorMessage(error)}` };
  }
}

function resolveTabPageDialogs(
  command: BrowserAutomationCommand,
  workspaceId: string | undefined,
  registry: BrowserRegistry,
): { browserId: string; dialogs: TabPageDialogs } | null {
  const args = command.args as { browserId?: unknown };
  const browserId = typeof args.browserId === "string" ? args.browserId : null;
  if (!browserId || (workspaceId && registry.getBrowserWorkspaceId(browserId) !== workspaceId)) {
    return null;
  }
  const contents = registry.getTabContents(browserId);
  if (!contents || contents.isDestroyed() || !contents.pageDialogs) return null;
  return { browserId, dialogs: contents.pageDialogs };
}

interface CommandHandlerContext {
  request: BrowserAutomationExecuteRequest;
  command: BrowserAutomationCommand;
  requestId: string;
  workspaceId: string | undefined;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
  streamSink: BrowserStreamSink | undefined;
  /** Told what an observed click or activation key did (delta 182). */
  onInputEffect: (effect: InputEffect | null) => void;
}

type CommandHandler = (
  context: CommandHandlerContext,
) => AutomationCommandPayload | Promise<AutomationCommandPayload>;

const commandHandlers: Record<BrowserAutomationCommand["command"], CommandHandler> = {
  list_tabs: ({ requestId, workspaceId, registry }) =>
    executeListTabs(requestId, workspaceId, registry),
  new_tab: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_new_tab is handled by the app runtime."),
  keep_tab: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_keep_tab is handled by the app runtime."),
  snapshot: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const snapshotCommand = command as Extract<BrowserAutomationCommand, { command: "snapshot" }>;
    return executeSnapshot(
      requestId,
      workspaceId,
      snapshotCommand.args.browserId,
      { scopeRef: snapshotCommand.args.ref, interactiveOnly: snapshotCommand.args.interactive },
      registry,
      snapshotEngine,
    );
  },
  click: ({ command, requestId, workspaceId, registry, snapshotEngine, onInputEffect }) => {
    const clickCommand = command as Extract<BrowserAutomationCommand, { command: "click" }>;
    return executeClick(
      requestId,
      workspaceId,
      clickCommand.args.browserId,
      clickCommand.args.ref,
      {
        button: clickCommand.args.button,
        doubleClick: clickCommand.args.doubleClick,
        modifiers: clickCommand.args.modifiers,
      },
      registry,
      snapshotEngine,
      onInputEffect,
    );
  },
  fill: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const fillCommand = command as Extract<BrowserAutomationCommand, { command: "fill" }>;
    return executeFill(
      requestId,
      workspaceId,
      fillCommand.args.browserId,
      fillCommand.args.ref,
      fillCommand.args.value,
      fillCommand.args.valueVisible === true,
      registry,
      snapshotEngine,
    );
  },
  wait: ({ command, requestId, workspaceId, registry }) => {
    const waitCommand = command as Extract<BrowserAutomationCommand, { command: "wait" }>;
    return executeWait(
      requestId,
      workspaceId,
      waitCommand.args.browserId,
      {
        text: waitCommand.args.text,
        url: waitCommand.args.url,
        selector: waitCommand.args.selector,
        script: waitCommand.args.script,
        load: waitCommand.args.load,
        download: waitCommand.args.download,
        timeoutMs: waitCommand.args.timeoutMs,
      },
      registry,
    );
  },
  type: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const typeCommand = command as Extract<BrowserAutomationCommand, { command: "type" }>;
    return executeType(
      requestId,
      workspaceId,
      typeCommand.args.browserId,
      typeCommand.args.ref,
      typeCommand.args.text,
      typeCommand.args.valueVisible === true,
      registry,
      snapshotEngine,
    );
  },
  keypress: ({ command, requestId, workspaceId, registry, snapshotEngine, onInputEffect }) => {
    const keypressCommand = command as Extract<BrowserAutomationCommand, { command: "keypress" }>;
    return executeKeypress(
      requestId,
      workspaceId,
      keypressCommand.args.browserId,
      keypressCommand.args.ref,
      keypressCommand.args.key,
      registry,
      snapshotEngine,
      onInputEffect,
    );
  },
  navigate: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const navigateCommand = command as Extract<BrowserAutomationCommand, { command: "navigate" }>;
    return executeNavigate(
      requestId,
      workspaceId,
      navigateCommand.args.browserId,
      navigateCommand.args.url,
      registry,
      snapshotEngine,
    );
  },
  back: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const backCommand = command as Extract<BrowserAutomationCommand, { command: "back" }>;
    return executeNavigationAction(
      requestId,
      workspaceId,
      backCommand.args.browserId,
      "back",
      registry,
      snapshotEngine,
    );
  },
  forward: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const forwardCommand = command as Extract<BrowserAutomationCommand, { command: "forward" }>;
    return executeNavigationAction(
      requestId,
      workspaceId,
      forwardCommand.args.browserId,
      "forward",
      registry,
      snapshotEngine,
    );
  },
  reload: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const reloadCommand = command as Extract<BrowserAutomationCommand, { command: "reload" }>;
    return executeNavigationAction(
      requestId,
      workspaceId,
      reloadCommand.args.browserId,
      "reload",
      registry,
      snapshotEngine,
    );
  },
  screenshot: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const screenshotCommand = command as Extract<
      BrowserAutomationCommand,
      { command: "screenshot" }
    >;
    if (screenshotCommand.args.ref) {
      return executeElementScreenshot(
        requestId,
        workspaceId,
        screenshotCommand.args.browserId,
        screenshotCommand.args.ref,
        registry,
        snapshotEngine,
      );
    }
    return executeScreenshot(
      requestId,
      workspaceId,
      screenshotCommand.args.browserId,
      screenshotCommand.args.fullPage,
      registry,
    );
  },
  upload: ({ request, command, requestId, workspaceId, registry, snapshotEngine }) => {
    const uploadCommand = command as Extract<BrowserAutomationCommand, { command: "upload" }>;
    return executeUpload(
      requestId,
      request.cwd,
      workspaceId,
      uploadCommand.args.browserId,
      { ref: uploadCommand.args.ref, filePaths: uploadCommand.args.filePaths },
      registry,
      snapshotEngine,
    );
  },
  select: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const selectCommand = command as Extract<BrowserAutomationCommand, { command: "select" }>;
    return executeSelect(
      requestId,
      workspaceId,
      selectCommand.args.browserId,
      selectCommand.args.ref,
      selectCommand.args.value,
      selectCommand.args.valueVisible === true,
      registry,
      snapshotEngine,
    );
  },
  hover: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const hoverCommand = command as Extract<BrowserAutomationCommand, { command: "hover" }>;
    return executeHover(
      requestId,
      workspaceId,
      hoverCommand.args.browserId,
      hoverCommand.args.ref,
      registry,
      snapshotEngine,
    );
  },
  drag: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const dragCommand = command as Extract<BrowserAutomationCommand, { command: "drag" }>;
    return executeDrag(
      requestId,
      workspaceId,
      dragCommand.args.browserId,
      dragCommand.args.sourceRef,
      dragCommand.args.targetRef,
      registry,
      snapshotEngine,
    );
  },
  logs: ({ command, requestId, workspaceId, registry }) => {
    const logsCommand = command as Extract<BrowserAutomationCommand, { command: "logs" }>;
    return executeLogs(
      requestId,
      workspaceId,
      logsCommand.args.browserId,
      logsCommand.args.maxEntries,
      logsCommand.args.level,
      registry,
    );
  },
  evaluate: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const evaluateCommand = command as Extract<BrowserAutomationCommand, { command: "evaluate" }>;
    return executeEvaluate(
      requestId,
      workspaceId,
      evaluateCommand.args.browserId,
      evaluateCommand.args.function,
      evaluateCommand.args.ref,
      registry,
      snapshotEngine,
    );
  },
  scroll: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const scrollCommand = command as Extract<BrowserAutomationCommand, { command: "scroll" }>;
    return executeScroll(
      requestId,
      workspaceId,
      scrollCommand.args.browserId,
      scrollCommand.args.ref,
      scrollCommand.args.deltaX,
      scrollCommand.args.deltaY,
      registry,
      snapshotEngine,
    );
  },
  // The app runtime sizes the webview, then sends resize here for the device emulation.
  resize: ({ command, requestId, workspaceId, registry }) => {
    const resizeCommand = command as Extract<BrowserAutomationCommand, { command: "resize" }>;
    return executeResizeEmulation(requestId, workspaceId, resizeCommand.args, registry);
  },
  close_tab: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_close_tab is handled by the app runtime."),
  stream_start: ({ command, requestId, workspaceId, registry, streamSink }) => {
    const streamCommand = command as Extract<BrowserAutomationCommand, { command: "stream_start" }>;
    return executeStreamStart(requestId, workspaceId, streamCommand.args, registry, streamSink);
  },
  stream_stop: ({ command, requestId, workspaceId, registry }) => {
    const streamCommand = command as Extract<BrowserAutomationCommand, { command: "stream_stop" }>;
    return executeStreamStop(requestId, workspaceId, streamCommand.args.browserId, registry);
  },
  stream_input: ({ command, requestId, workspaceId, registry }) => {
    const streamCommand = command as Extract<BrowserAutomationCommand, { command: "stream_input" }>;
    return executeStreamInput(requestId, workspaceId, streamCommand.args, registry);
  },
  network: ({ request, command, requestId, workspaceId, registry }) => {
    const networkCommand = command as Extract<BrowserAutomationCommand, { command: "network" }>;
    return executeNetwork(requestId, workspaceId, networkCommand.args, request.agentId, registry);
  },
  read: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const readCommand = command as Extract<BrowserAutomationCommand, { command: "read" }>;
    return executeRead(requestId, workspaceId, readCommand.args, registry, snapshotEngine);
  },
  find: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const findCommand = command as Extract<BrowserAutomationCommand, { command: "find" }>;
    return executeFind(requestId, workspaceId, findCommand.args, registry, snapshotEngine);
  },
  styles: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const stylesCommand = command as Extract<BrowserAutomationCommand, { command: "styles" }>;
    return executeStyles(requestId, workspaceId, stylesCommand.args, registry, snapshotEngine);
  },
  passkeys: ({ command, requestId, workspaceId, registry }) => {
    const passkeysCommand = command as Extract<BrowserAutomationCommand, { command: "passkeys" }>;
    return executePasskeys(requestId, workspaceId, passkeysCommand.args, registry);
  },
  passkey_use: ({ command, requestId, workspaceId, registry }) => {
    const useCommand = command as Extract<BrowserAutomationCommand, { command: "passkey_use" }>;
    return executePasskeyUse(requestId, workspaceId, useCommand.args, registry);
  },
  handle_dialog: ({ command, requestId, workspaceId, registry }) => {
    const dialogCommand = command as Extract<
      BrowserAutomationCommand,
      { command: "handle_dialog" }
    >;
    return executeHandleDialog(requestId, workspaceId, dialogCommand.args, registry);
  },
  settle: ({ command, requestId, workspaceId, registry, snapshotEngine }) => {
    const settleCommand = command as Extract<BrowserAutomationCommand, { command: "settle" }>;
    return executeSettle(requestId, workspaceId, settleCommand.args, registry, snapshotEngine);
  },
  network_export: ({ command, requestId, workspaceId, registry }) => {
    const exportCommand = command as Extract<
      BrowserAutomationCommand,
      { command: "network_export" }
    >;
    return executeNetworkExport(requestId, workspaceId, exportCommand.args, registry);
  },
  tab_report: async ({ requestId, registry }) => {
    if (!registry.reportTabs) {
      return fail(requestId, "browser_unsupported", "This browser host has no tab report.");
    }
    return {
      requestId,
      ok: true,
      result: { command: "tab_report", ...(await registry.reportTabs()) },
    };
  },
};

// Daseo delta 93: answers the confirm or prompt the page holds open.
async function executeHandleDialog(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "handle_dialog" }>["args"],
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const dialogs = target.contents.pageDialogs;
  if (!dialogs) {
    return fail(requestId, "browser_unsupported", "This tab does not report page dialogs.");
  }
  const answered = dialogs.answer({
    accept: args.accept,
    ...(args.promptText !== undefined ? { promptText: args.promptText } : {}),
    by: "agent",
  });
  if (!answered) {
    return fail(
      requestId,
      "browser_unknown_error",
      `No dialog is open on tab ${target.browserId}. Alerts are accepted on their own and reported with each result; a confirm or prompt left unanswered for 60 seconds is dismissed and reported on the tab's next result.`,
    );
  }
  await settleAfterDialogAnswer(target.contents, dialogs);
  return {
    requestId,
    ok: true,
    result: { command: "handle_dialog", browserId: target.browserId, answered },
  };
}

/**
 * Waits until the page's script thread is free again (it ran on from the dialog) or the page
 * opened the next dialog, whichever comes first, within DIALOG_FOLLOW_UP_SETTLE_MS.
 */
async function settleAfterDialogAnswer(
  contents: TabContents,
  dialogs: TabPageDialogs,
): Promise<void> {
  const deadline = Date.now() + DIALOG_FOLLOW_UP_SETTLE_MS;
  const pageFree = { done: false };
  void markWhenSettled(contents.executeJavaScript("0", false), pageFree);
  while (!pageFree.done && dialogs.current() === null && Date.now() < deadline) {
    await delay(WAIT_POLL_INTERVAL_MS);
  }
}

async function markWhenSettled(work: Promise<unknown>, flag: { done: boolean }): Promise<void> {
  try {
    await work;
  } catch {
    // A page that went away is free too.
  } finally {
    flag.done = true;
  }
}

function passkeysUnavailable(requestId: string): FailurePayload {
  const reason = getPaseoBrowserPasskeysUnavailableReason();
  return fail(
    requestId,
    "browser_unsupported",
    reason
      ? `Browser passkeys are off for this run: ${reason}.`
      : "Browser passkeys are not available in this browser host.",
  );
}

/** Delta 102: a waiting passkey request as results show it (account names masked). */
function toPasskeyRequestInfo(request: WaitingPasskeyRequest): BrowserAutomationPasskeyRequest {
  return {
    rpId: request.rpId,
    reason: request.reason,
    since: new Date(request.since).toISOString(),
    accounts: request.accounts.map((account) => ({
      credentialId: account.credentialId,
      account: maskAccountName(account.userName ?? account.userDisplayName),
    })),
  };
}

// Daseo delta 102: answers the passkey request the tab's page waits on with a stored passkey.
async function executePasskeyUse(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationPasskeyUseCommandArgs,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const hub = getPaseoBrowserPasskeys();
  if (!hub) return passkeysUnavailable(requestId);
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) return target;
  const outcome = hub.use(target.contents.id, args.account);
  const base = { command: "passkey_use" as const, browserId: target.browserId };
  if (outcome.kind === "none") {
    return { requestId, ok: true, result: { ...base, outcome: "none" } };
  }
  if (outcome.kind === "choose") {
    return {
      requestId,
      ok: true,
      result: {
        ...base,
        outcome: "choose",
        request: toPasskeyRequestInfo(outcome.request),
        ...(outcome.unmatchedAccount !== undefined
          ? { unmatchedAccount: outcome.unmatchedAccount }
          : {}),
      },
    };
  }
  return {
    requestId,
    ok: true,
    result: {
      ...base,
      outcome: "used",
      used: {
        rpId: outcome.request.rpId,
        credentialId: outcome.account.credentialId,
        account: maskAccountName(outcome.account.userName ?? outcome.account.userDisplayName),
      },
    },
  };
}

// Daseo delta 78: the browser's agent-owned software passkeys.
async function executePasskeys(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationPasskeysCommandArgs,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const hub = getPaseoBrowserPasskeys();
  if (!hub) return passkeysUnavailable(requestId);
  if (args.action === "delete") {
    if (!args.credentialId) {
      return fail(requestId, "browser_unsupported", "browser_passkeys delete needs credentialId.");
    }
    const deleted = await hub.delete(args.credentialId);
    return {
      requestId,
      ok: true,
      result: {
        command: "passkeys",
        action: "delete",
        passkeys: hub.listInfo(),
        deleted,
        storage: hub.storage(),
      },
    };
  }
  if (args.action === "status") {
    if (!args.browserId) {
      return fail(requestId, "browser_unsupported", "browser_passkeys status needs browserId.");
    }
    const target = resolveTabTarget({
      requestId,
      workspaceId,
      browserId: args.browserId,
      registry,
    });
    if ("ok" in target) {
      return target;
    }
    await hub.settle(target.contents.id);
    const host = hostOf(target.contents.getURL());
    const waiting = hub.waitingRequest(target.contents.id);
    return {
      requestId,
      ok: true,
      result: {
        command: "passkeys",
        action: "status",
        passkeys: host ? hub.listInfo(host) : [],
        tab: {
          browserId: target.browserId,
          ...(host ? { host } : {}),
          installed: hub.isInstalled(target.contents.id),
          ...(waiting ? { request: toPasskeyRequestInfo(waiting) } : {}),
        },
        storage: hub.storage(),
      },
    };
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "passkeys",
      action: "list",
      passkeys: hub.listInfo(args.rpId),
      storage: hub.storage(),
    },
  };
}

async function executeResizeEmulation(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationResizeCommandArgs,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const requested = {
    ...(args.mobile !== undefined ? { mobile: args.mobile } : {}),
    ...(args.userAgent ? { userAgent: args.userAgent } : {}),
    ...(args.deviceScaleFactor !== undefined ? { deviceScaleFactor: args.deviceScaleFactor } : {}),
  };
  if (!target.contents.setDeviceEmulation) {
    return Object.keys(requested).length > 0
      ? fail(requestId, "browser_unsupported", "browser_resize device emulation requires CDP")
      : resizeSuccess(requestId, target.browserId, args, null);
  }
  const emulation = await target.contents.setDeviceEmulation(requested);
  return resizeSuccess(requestId, target.browserId, args, emulation);
}

function resizeSuccess(
  requestId: string,
  browserId: string,
  args: BrowserAutomationResizeCommandArgs,
  emulation: DeviceEmulation | null,
): AutomationCommandPayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "resize",
      browserId,
      width: args.width,
      height: args.height,
      ...(emulation ? { emulation } : {}),
    },
  };
}

async function executeStyles(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationStylesCommandArgs,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (!target.contents.collectElementStyles) {
    return fail(requestId, "browser_unsupported", "browser_styles requires CDP");
  }
  const refTarget = resolveRef(target, args.ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, args.ref);
  }
  if (refTarget.frame) {
    return frameRefUnsupported(requestId, "browser_styles", args.ref);
  }
  const raw = await target.contents.collectElementStyles(refTarget.elementExpression);
  if (raw === "stale_ref") {
    return staleRefFailure(requestId, args.ref);
  }
  return {
    requestId,
    ok: true,
    result: summarizeElementStyles(raw, {
      browserId: target.browserId,
      ref: args.ref,
      ...(args.properties ? { properties: args.properties } : {}),
      maxRules: args.maxRules,
    }),
  };
}

async function executeRead(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationReadCommandArgs,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  let elementExpression: string | undefined;
  let scriptPage: ScriptPage = target.contents;
  if (args.ref) {
    const refTarget = resolveRef(target, args.ref, snapshotEngine);
    if (!refTarget) {
      return staleRefFailure(requestId, args.ref);
    }
    elementExpression = refTarget.elementExpression;
    scriptPage = refTarget.page;
  }

  let settled: EvaluateSettlement;
  try {
    const script = buildReadScript({
      scope: args.scope,
      links: args.links,
      ...(elementExpression ? { elementExpression } : {}),
    });
    settled = await settleEvaluate(target.contents, scriptPage.executeJavaScript(script));
  } catch (error) {
    if (error instanceof PageNotRespondingError) {
      return fail(requestId, "browser_timeout", error.message, true);
    }
    return fail(
      requestId,
      "browser_unknown_error",
      `Reading the page failed: ${evaluateErrorMessage(error)}`,
    );
  }
  if (settled.kind === "navigated") {
    return fail(
      requestId,
      "browser_unknown_error",
      `The ${settled.owner} navigated to ${settled.url} while it was being read. Read it again.`,
    );
  }
  if (settled.kind === "timeout") {
    return readTimeoutFailure(requestId, target);
  }

  const outcome = parseReadScriptResult(settled.value);
  if (!outcome) {
    return fail(requestId, "browser_unknown_error", "The page returned no readable content.");
  }
  if (outcome.kind === "stale_ref") {
    return staleRefFailure(requestId, args.ref ?? "unknown");
  }
  const { page } = outcome;
  const capped = capReadContent(page.content, args.maxChars);
  return {
    requestId,
    ok: true,
    result: {
      command: "read",
      browserId: target.browserId,
      url: target.contents.getURL(),
      title: target.contents.getTitle(),
      format: "markdown",
      scope: page.scope,
      ...(page.mainFallback ? { mainFallback: page.mainFallback } : {}),
      content: capped.content,
      truncated: capped.truncated,
      stats: {
        chars: page.content.length,
        links: page.links,
        structuredDataFound: page.structuredDataFound,
      },
      ...stillLoading(target.contents),
    },
  };
}

/**
 * Delta 92: page scripts run through the main frame, which does not wait for a load to stop, so
 * a still-loading page answers; the result says so because its DOM may be partial.
 */
function stillLoading(contents: TabContents): { loading: true } | Record<string, never> {
  return !contents.isDestroyed() && contents.isLoading() ? { loading: true } : {};
}

// Scripts no longer wait for a load to stop, so a read that times out on a loading page has a
// page whose own script is busy; name the loading state the way the broker does.
function readTimeoutFailure(requestId: string, target: ResolvedTabTarget): FailurePayload {
  if (!target.contents.isDestroyed() && target.contents.isLoading()) {
    const loading = target.contents.getLoadingInfo?.() ?? null;
    const duration = loading
      ? `has been loading ${Math.round(loading.loadingForMs / 1000)}s`
      : "is still loading";
    const url = loading?.url ?? target.contents.getURL();
    return fail(
      requestId,
      "browser_timeout",
      `Tab ${target.browserId} ${duration}${url ? ` (url: ${url})` : ""}. The page has not finished loading; try browser_reload, a different URL, or wait.`,
      true,
    );
  }
  return fail(
    requestId,
    "browser_timeout",
    `Reading the page did not finish within ${BROWSER_PAGE_FUNCTION_LIMIT_MS / 1000}s. Read one element with a ref from browser_snapshot instead.`,
    true,
  );
}

// `/pattern/flags` asks for a regular expression; g and y would make test() stateful.
const FIND_NAME_PATTERN = /^\/(.+)\/([a-z]*)$/s;

async function executeFind(
  requestId: string,
  workspaceId: string | undefined,
  args: BrowserAutomationFindCommandArgs,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  let pattern: { source: string; flags: string } | null = null;
  const patternMatch = args.name ? FIND_NAME_PATTERN.exec(args.name) : null;
  if (patternMatch) {
    try {
      const compiled = new RegExp(
        patternMatch[1] ?? "",
        (patternMatch[2] ?? "").replace(/[gy]/g, ""),
      );
      pattern = { source: compiled.source, flags: compiled.flags };
    } catch (error) {
      return fail(
        requestId,
        "browser_unknown_error",
        `browser_find name is not a valid regular expression: ${evaluateErrorMessage(error)}`,
      );
    }
  }
  const found = await snapshotEngine.find({
    browserId: target.browserId,
    page: target.contents,
    query: {
      role: args.role ?? null,
      name: pattern ? null : (args.name ?? null),
      exact: args.exact,
      pattern,
      limit: args.limit,
    },
  });
  return {
    requestId,
    ok: true,
    result: {
      command: "find",
      browserId: target.browserId,
      matches: found.matches,
      total: found.total,
    },
  };
}

async function executeNetwork(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "network" }>["args"],
  agentId: string | undefined,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const capture = target.contents.getNetworkCapture?.();
  if (!capture) {
    return fail(requestId, "browser_unsupported", "Network capture is not available for this tab.");
  }
  const result = { command: "network" as const, browserId: target.browserId, action: args.action };
  try {
    if (args.action === "start") {
      const owner = capture.startedBy;
      if (owner && agentId && owner !== agentId) {
        return fail(
          requestId,
          "browser_denied",
          `Agent ${owner} is capturing the network on tab ${target.browserId}; starting again would wipe its requests, so nothing was changed. Use action list to read that capture, open a tab of your own, or call action stop first if it is no longer needed.`,
        );
      }
      const clearedCount = await capture.start(agentId);
      return {
        requestId,
        ok: true,
        result: {
          ...result,
          capturing: true,
          ...(typeof clearedCount === "number" ? { clearedCount } : {}),
        },
      };
    }
    if (args.action === "stop") {
      await capture.stop();
      return { requestId, ok: true, result: { ...result, capturing: false } };
    }
    if (!capture.capturing) {
      return fail(
        requestId,
        "browser_unsupported",
        `Network capture is not running on tab ${target.browserId}. Call browser_network with action "start", trigger the requests, then list them.`,
      );
    }
    const listing = await capture.list({
      ...(args.urlIncludes ? { urlIncludes: args.urlIncludes } : {}),
      ...(args.method ? { method: args.method } : {}),
      ...(args.resourceType ? { resourceType: args.resourceType } : {}),
      ...(args.since !== undefined ? { since: args.since } : {}),
      maxEntries: args.maxEntries,
      includeBodies: args.includeBodies,
      includeRequestBodies: args.includeRequestBodies,
      ...(args.includeResponseHeaders ? { includeResponseHeaders: true } : {}),
    });
    return { requestId, ok: true, result: { ...result, capturing: true, ...listing } };
  } catch (error) {
    return fail(
      requestId,
      "browser_unknown_error",
      `Network capture ${args.action} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function executeNetworkExport(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "network_export" }>["args"],
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const capture = target.contents.getNetworkCapture?.();
  if (!capture) {
    return fail(requestId, "browser_unsupported", "Network capture is not available for this tab.");
  }
  if (!capture.capturing) {
    return fail(
      requestId,
      "browser_unsupported",
      `Network capture is not running on tab ${target.browserId}. Call browser_network with action "start", trigger the requests, then export them.`,
    );
  }
  if (args.path !== undefined && !isAbsolute(args.path)) {
    return fail(
      requestId,
      "browser_denied",
      `The export path must be absolute on the desktop host: ${args.path}`,
    );
  }
  const environment = registry.networkExportEnvironment?.();
  try {
    const summary = await exportNetworkCapture({
      capture,
      args,
      pageUrl: target.contents.getURL(),
      environment: {
        appVersion: environment?.appVersion ?? "unknown",
        browserVersion: process.versions.chrome ?? "",
        defaultDirectory: environment?.defaultDirectory ?? join(homedir(), "Downloads", "Daseo"),
        now: () => new Date(),
      },
    });
    return {
      requestId,
      ok: true,
      result: { command: "network_export", browserId: target.browserId, ...summary },
    };
  } catch (error) {
    if (error instanceof NetworkExportRefusal) {
      return fail(requestId, "browser_denied", error.message);
    }
    if (error instanceof CdpQueueTimeoutError) throw error;
    return fail(
      requestId,
      "browser_unknown_error",
      `Network export failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function executeStreamStart(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "stream_start" }>["args"],
  registry: BrowserRegistry,
  streamSink: BrowserStreamSink | undefined,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const { browserId, contents } = target;
  if (!contents.startScreencast || !streamSink) {
    return fail(requestId, "browser_unsupported", "Live streaming is not available for this tab.");
  }
  const viewport = await readViewportSize(contents);
  if (!viewport) {
    return fail(requestId, "browser_unknown_error", "Could not read the tab viewport size.");
  }
  try {
    await contents.startScreencast(
      {
        ...(args.maxWidth !== undefined ? { maxWidth: args.maxWidth } : {}),
        ...(args.maxHeight !== undefined ? { maxHeight: args.maxHeight } : {}),
        ...(args.quality !== undefined ? { quality: args.quality } : {}),
        ...(args.minFrameIntervalMs !== undefined
          ? { minFrameIntervalMs: args.minFrameIntervalMs }
          : {}),
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
      },
      (frame) => streamSink.sendFrame({ browserId, ...frame }),
    );
  } catch (error) {
    return fail(
      requestId,
      "browser_unknown_error",
      `Could not start the tab stream: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "stream_start",
      browserId,
      width: viewport.width,
      height: viewport.height,
    },
  };
}

async function executeStreamStop(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if (!("ok" in target)) {
    await target.contents.stopScreencast?.();
  }
  return {
    requestId,
    ok: true,
    result: { command: "stream_stop", browserId },
  };
}

async function executeStreamInput(
  requestId: string,
  workspaceId: string | undefined,
  args: Extract<BrowserAutomationCommand, { command: "stream_input" }>["args"],
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId: args.browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const { browserId, contents } = target;
  const input = args.input;
  const ok: AutomationCommandPayload = {
    requestId,
    ok: true,
    result: { command: "stream_input", browserId },
  };

  if (input.kind === "back") {
    contents.goBack();
    return ok;
  }
  if (input.kind === "forward") {
    contents.goForward();
    return ok;
  }
  if (input.kind === "reload") {
    contents.reload();
    return ok;
  }
  if (input.kind === "navigate") {
    try {
      await contents.loadURL(input.url);
    } catch {
      // Navigation errors surface in the streamed page itself.
    }
    return ok;
  }

  // Daseo delta 60: the phone learns what the page focused so it can raise or drop its keyboard.
  const withFocus = async (): Promise<AutomationCommandPayload> => {
    const focus = await readStreamFocus(contents);
    return focus
      ? { requestId, ok: true, result: { command: "stream_input", browserId, focus } }
      : ok;
  };

  try {
    // Daseo delta 110: text and keys follow the page's focus into an out-of-process frame (a card
    // field the phone tapped), where the tab's own text input crashed the renderer.
    if (input.kind === "text" || input.kind === "key") {
      const delivered = await deliverStreamKeyboardInput(contents, input);
      return delivered ? withFocus() : unreachableFocusFailure(requestId, "Remote input");
    }
    // A phone tap is trusted Chromium input unless the owner is at the Mac with focus on
    // something other than this browser (the Composer, say): only then does a synthetic click
    // keep the tap from stealing that focus (delta 14). Synthetic clicks cannot open native
    // selects, date pickers, or file dialogs, and sites that check `isTrusted` ignore them,
    // which is why phone taps "did nothing" on many pages before delta 60.
    if (input.kind === "tap" && shouldIsolateRemoteTap(registry, browserId)) {
      const point = { x: input.x, y: input.y };
      const clicked = await dispatchFocusIsolatedClick(
        contents,
        `document.elementFromPoint(${input.x}, ${input.y})`,
        point,
        {
          ...(input.button ? { button: input.button } : {}),
          ...(input.doubleTap ? { doubleClick: true } : {}),
        },
      );
      if (!clicked) {
        return fail(
          requestId,
          "browser_timeout",
          "Remote tap target is no longer available.",
          true,
        );
      }
      return withFocus();
    }

    if (!contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "Remote input is not available for this tab.");
    }
    const steps = planStreamInputCdpSteps(input);
    for (const step of steps) {
      await contents.sendDebugCommand(step.command, step.params);
    }
    return input.kind === "tap" ? withFocus() : ok;
  } catch (error) {
    return fail(
      requestId,
      "browser_unknown_error",
      `Remote input failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// False when focus is inside a cross-origin iframe that could not be reached.
async function deliverStreamKeyboardInput(
  contents: TabContents,
  input: { kind: "text"; text: string } | { kind: "key"; key: string },
): Promise<boolean> {
  const route = await keyboardRoute(contents, undefined);
  if (route.kind === "unreachable") return false;
  if (input.kind === "text") await sendTextAlong(contents, route, input.text);
  else await sendKeyAlong(contents, route, input.key);
  return true;
}

// Daseo delta 60. A synthetic click only while the owner is at the Mac with focus elsewhere.
function shouldIsolateRemoteTap(registry: BrowserRegistry, browserId: string): boolean {
  const ownerAtMac = registry.isHostWindowFocused?.() ?? true;
  return ownerAtMac && !registry.isBrowserInputFocused(browserId);
}

// Daseo delta 60. The focused element after an input, following same-origin iframes.
// Run with a user gesture so a page that opens its own keyboard-only UI on focus still can.
const STREAM_FOCUS_SCRIPT = String.raw`(() => {
  const __DASEO_STREAM_FOCUS__ = true;
  let doc = document;
  let el = doc.activeElement;
  for (let depth = 0; depth < 4 && el && el.tagName === 'IFRAME'; depth += 1) {
    let inner = null;
    try { inner = el.contentDocument; } catch { inner = null; }
    if (!inner) break;
    doc = inner;
    el = inner.activeElement;
  }
  if (!el || el === doc.body || el === doc.documentElement) return { editable: false };
  const tag = String(el.tagName || '').toLowerCase();
  if (tag === 'textarea') {
    return { editable: !el.disabled && !el.readOnly, multiline: true, inputType: 'textarea' };
  }
  if (tag === 'input') {
    const type = String(el.type || 'text').toLowerCase();
    const textual = ['text', 'search', 'url', 'email', 'password', 'tel', 'number'].includes(type);
    return { editable: textual && !el.disabled && !el.readOnly, multiline: false, inputType: type };
  }
  if (el.isContentEditable) return { editable: true, multiline: true, inputType: 'contenteditable' };
  return { editable: false };
})()`;

async function readStreamFocus(
  contents: TabContents,
): Promise<{ editable: boolean; multiline?: boolean; inputType?: string } | null> {
  try {
    // Daseo delta 110: a field focused inside a cross-origin iframe (a card form the phone tapped)
    // answers for itself, so the phone keeps its keyboard up.
    const frames = contents.listFrames?.() ?? [];
    const focusFrame =
      frames.length > 0 ? await findFocusedFrame(contents, new FrameLocator(frames)) : null;
    const raw =
      focusFrame && focusFrame !== "unreachable"
        ? await runFrameScript(focusFrame, STREAM_FOCUS_SCRIPT)
        : await contents.executeJavaScript(STREAM_FOCUS_SCRIPT);
    if (typeof raw !== "object" || raw === null) {
      return null;
    }
    const record = raw as { editable?: unknown; multiline?: unknown; inputType?: unknown };
    if (typeof record.editable !== "boolean") {
      return null;
    }
    return {
      editable: record.editable,
      ...(typeof record.multiline === "boolean" ? { multiline: record.multiline } : {}),
      ...(typeof record.inputType === "string" ? { inputType: record.inputType.slice(0, 64) } : {}),
    };
  } catch {
    return null;
  }
}

async function readViewportSize(
  contents: TabContents,
): Promise<{ width: number; height: number } | null> {
  try {
    const raw = await contents.executeJavaScript(
      "({ width: window.innerWidth, height: window.innerHeight })",
    );
    if (
      typeof raw === "object" &&
      raw !== null &&
      typeof (raw as { width?: unknown }).width === "number" &&
      typeof (raw as { height?: unknown }).height === "number"
    ) {
      const width = Math.round((raw as { width: number }).width);
      const height = Math.round((raw as { height: number }).height);
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
    return null;
  } catch {
    return null;
  }
}

interface ResolvedTabTarget {
  browserId: string;
  contents: TabContents;
}

function executeListTabs(
  requestId: string,
  workspaceId: string | undefined,
  registry: BrowserRegistry,
): AutomationCommandPayload {
  const browserIds = workspaceId
    ? registry.listRegisteredBrowserIdsForWorkspace(workspaceId)
    : registry.listRegisteredBrowserIds();
  const activeBrowserId = workspaceId ? registry.getWorkspaceActiveBrowserId(workspaceId) : null;
  const tabs: Array<ReturnType<typeof tabInfoFromContents>> = [];

  for (const browserId of browserIds) {
    const contents = registry.getTabContents(browserId);
    if (contents && !contents.isDestroyed()) {
      tabs.push(
        tabInfoFromContents(
          browserId,
          contents,
          activeBrowserId,
          registry.getBrowserWorkspaceId(browserId),
          registry.getBrowserTargetMetadata?.(browserId),
        ),
      );
    }
  }

  return { requestId, ok: true, result: { command: "list_tabs", tabs } };
}

async function executeSnapshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  scope: { scopeRef?: string; interactiveOnly?: boolean },
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({
    requestId,
    workspaceId,
    browserId,
    registry,
  });
  if ("ok" in target) {
    return target;
  }

  const snapshot = await snapshotEngine.snapshotScoped({
    browserId: target.browserId,
    page: target.contents,
    ...(scope.scopeRef ? { scopeRef: scope.scopeRef } : {}),
    ...(scope.interactiveOnly ? { interactiveOnly: true } : {}),
  });
  if ("ok" in snapshot) {
    return staleRefFailure(requestId, scope.scopeRef ?? "unknown");
  }

  return {
    requestId,
    ok: true,
    result: {
      command: "snapshot",
      browserId: target.browserId,
      ...(registry.getBrowserWorkspaceId(target.browserId)
        ? { workspaceId: registry.getBrowserWorkspaceId(target.browserId) ?? undefined }
        : {}),
      url: target.contents.getURL(),
      title: target.contents.getTitle(),
      ...snapshot,
      ...stillLoading(target.contents),
    },
  };
}

async function executeClick(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  options: ClickInputOptions,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
  onInputEffect: CommandHandlerContext["onInputEffect"],
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const refTarget = resolveRef(target, ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, ref);
  }
  const { elementExpression } = refTarget;
  // With real presses off, only a tab the person is in gets them, as before delta 187.
  const trustedInput =
    !target.contents.realPress && registry.isBrowserInputFocused(target.browserId);
  const actionable = trustedInput
    ? await waitForActionableRefTarget({ tab: target.contents, refTarget, pointerDelivered: true })
    : await readyForPress({ contents: target.contents, refTarget });
  if (!actionable.ok) {
    return actionabilityFailure(requestId, ref, actionable);
  }
  const sendDebugCommand = target.contents.sendDebugCommand;
  if (trustedInput && !sendDebugCommand) {
    return fail(requestId, "browser_unsupported", "browser_click requires trusted browser input");
  }
  let pageMade: PageMadeReason | null = null;
  // Daseo delta 100: the result names what the click caused.
  const { value: observed, kept } = await withPickersClosed(target.contents, refTarget.page, () =>
    observeInputEffectToCommit(target.contents, {
      page: refTarget.page,
      elementExpression,
      signals: inputEffectSignals(target.contents),
      dispatch: async () => {
        if (trustedInput) {
          await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point, options);
          return true;
        }
        const clicked = await clickElement({
          contents: target.contents,
          refTarget,
          target: actionable.target,
          options,
        });
        pageMade = clicked.pageMade;
        return clicked.dispatched;
      },
    }),
  );
  if (!observed.dispatched) {
    return staleRefFailure(requestId, ref);
  }
  if (kept?.kind === "file") {
    return fileChooserFailure(requestId, `Clicking ${ref}`, ref);
  }
  onInputEffect(observed.effect);
  const effect = [
    actionable.note,
    kept && describeKeptPicker(kept),
    observed.effect && describeInputEffect(observed.effect, "click"),
    target.contents.realPress && describePageMadeClick(pageMade, observed.effect),
  ]
    .filter(Boolean)
    .join("; ");
  target.contents.logBrowserStage?.("browser-press", pageMade ? "page-made" : "real", {
    browserId: target.browserId,
    ...(pageMade ? { reason: pageMade } : {}),
  });
  return {
    requestId,
    ok: true,
    result: {
      command: "click",
      browserId: target.browserId,
      ref,
      x: actionable.target.point.x,
      y: actionable.target.point.y,
      ...(effect ? { effect } : {}),
    },
  };
}

/** Delta 190: the input meant to open the system's dialog on the owner's screen. */
function fileChooserFailure(requestId: string, action: string, ref?: string): FailurePayload {
  return fail(
    requestId,
    "browser_denied",
    `${action} opens a file chooser, which was kept off the owner's screen; no file was chosen. Use browser_upload with ${ref ? `ref ${ref}` : "the ref of the upload control"} and filePaths.`,
  );
}

/**
 * Delta 175: an input that starts a navigation answers when the new document commits, as back,
 * forward, and reload do. Answering at the start left the old page in place for as long as the
 * server took, so the read an agent sent behind the click read the page it had just left. A
 * navigation that never commits (a download, a 204) ends the wait when the tab stops loading.
 * Delta 176: the effect says how it ended, since the old page stays up unless it committed.
 */
async function observeInputEffectToCommit(
  contents: TabContents,
  input: Parameters<typeof observeInputEffect>[0],
): ReturnType<typeof observeInputEffect> {
  const commits = watchMainFrameCommits(contents);
  const dispatch = async () => {
    // Delta 191: another page came while the watch was armed; the input was not meant for it.
    const replacedBy = commits.latest();
    if (replacedBy) throw new DocumentReplacedError(replacedBy.url);
    return input.dispatch();
  };
  try {
    const observed = await observeInputEffect({ ...input, dispatch });
    const { effect } = observed;
    if (effect?.kind !== "navigation" || effect.sameDocument) return observed;
    const end = await followNavigation(contents, commits, INPUT_NAVIGATION_COMMIT_WAIT_MS);
    return { ...observed, effect: { ...effect, end } };
  } finally {
    commits.stop();
  }
}

function inputEffectSignals(contents: TabContents): InputEffectHostSignals {
  return {
    ...(contents.onMainFrameNavigationStarted
      ? { onNavigationStarted: (listener) => contents.onMainFrameNavigationStarted!(listener) }
      : {}),
    ...(contents.onTargetOpened
      ? { onTargetOpened: (listener) => contents.onTargetOpened!(listener) }
      : {}),
    ...(contents.pageDialogs?.onOpening
      ? { onPageDialog: (listener) => contents.pageDialogs!.onOpening!(listener) }
      : {}),
  };
}

// The element a key without a ref goes to, for the effect it reports; a cross-origin frame's inside
// is out of reach here, and its own frame element stands for it.
const FOCUSED_ELEMENT_EXPRESSION = String.raw`(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
  return element;
})()`;

async function executeFill(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  value: string,
  valueVisible: boolean,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  // Rich-text editors (Lexical, ProseMirror, Slate) keep their own model and
  // update it from real input events; rewriting textContent showed the text
  // while the editor still held the old value. Replace the contents with
  // trusted input instead, as browser_type does.
  const editor = await contentEditableRef(target, ref, snapshotEngine);
  if (editor) {
    const before = await editor.page.executeJavaScript(
      `String((${editor.elementExpression})?.innerText ?? "")`,
    );
    const typed = await typeIntoTarget({
      requestId,
      target,
      ref,
      text: value,
      registry,
      snapshotEngine,
      valueVisible,
      replaceContents: true,
    });
    if ("failure" in typed) {
      return typed.failure;
    }
    const outcome = readEditorOutcome(
      await editor.page.executeJavaScript(
        readEditorScript(editor.elementExpression, {
          text: value,
          before: typeof before === "string" ? before : "",
          waitMs: EDITOR_WAIT_MS,
        }),
      ),
    );
    if (!outcome.took) {
      return fillFailure(requestId, ref, {
        ok: false,
        reason: "rejected",
        ...(valueVisible ? { holds: outcome.holds } : {}),
      });
    }
    return { requestId, ok: true, result: { command: "fill", browserId: target.browserId, ref } };
  }
  const result = await snapshotEngine.fill({
    browserId: target.browserId,
    page: target.contents,
    ref,
    value,
    valueVisible,
  });
  if (!result.ok) {
    return fillFailure(requestId, ref, result);
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "fill",
      browserId: target.browserId,
      ref,
      ...(result.holds !== undefined ? { holds: result.holds } : {}),
    },
  };
}

/**
 * Delta 190: why the field does not hold the value. The requested text is never repeated: it can be
 * a stored secret. The words "read-only" and "at most N" are read by pi-local's credential tools.
 */
function fillFailure(
  requestId: string,
  ref: string,
  failure: Extract<BrowserFillResult, { ok: false }>,
): FailurePayload {
  const now = failure.holds === undefined ? "" : ` It now holds ${JSON.stringify(failure.holds)}.`;
  switch (failure.reason) {
    case "stale":
      return staleRefFailure(requestId, ref);
    case "read_only":
      return fail(
        requestId,
        "browser_denied",
        `Field ${ref} is read-only, so nothing was filled in.${now} Use the page's own control for it (a calendar or search button beside it).`,
      );
    case "too_long":
      return fail(
        requestId,
        "browser_denied",
        `Field ${ref} takes at most ${failure.limit ?? "a few"} characters and the text is longer, so nothing was filled in.${now}`,
      );
    case "rejected":
      return fail(
        requestId,
        "browser_denied",
        `Field ${ref} did not take the value.${now} Use the form the field expects (a date like 2026-12-31, a time like 14:30, a colour like #1a2b3c, a number within its limits), or the page's own control.`,
      );
  }
}

function readEditorOutcome(value: unknown): { took: boolean; holds: string } {
  const record = (value ?? {}) as { took?: unknown; holds?: unknown };
  return {
    took: record.took !== false,
    holds: typeof record.holds === "string" ? record.holds : "",
  };
}

/** The ref when it is an editor (contenteditable), else null. */
async function contentEditableRef(
  target: ResolvedTabTarget,
  ref: string,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<BrowserRefTarget | null> {
  const refTarget = resolveRef(target, ref, snapshotEngine);
  if (!refTarget) {
    return null;
  }
  const result = await refTarget.page.executeJavaScript(String.raw`(() => {
    const element = ${refTarget.elementExpression};
    return Boolean(element && element.isContentEditable && !('value' in element));
  })()`);
  return result === true ? refTarget : null;
}

async function executeSelect(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  value: string,
  valueVisible: boolean,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const result = await snapshotEngine.select({
    browserId: target.browserId,
    page: target.contents,
    ref,
    value,
    valueVisible,
  });
  if (!result.ok) {
    return "optionCount" in result
      ? fail(requestId, "browser_denied", describeSelectFailure(ref, result))
      : staleRefFailure(requestId, ref);
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "select",
      browserId: target.browserId,
      ref,
      value: result.value,
      ...(result.label !== undefined ? { label: result.label } : {}),
      ...(result.changedAfterwards ? { changedAfterwards: result.changedAfterwards } : {}),
    },
  };
}

/** Delta 175. The requested text is left out on purpose: it can be a stored secret. */
function describeSelectFailure(ref: string, failure: BrowserSelectFailure): string {
  const list = () => {
    const lines = failure.options.map(
      (option) =>
        `- ${JSON.stringify(option.label)} value=${JSON.stringify(option.value)}${option.disabled ? " (disabled)" : ""}`,
    );
    const more = failure.optionCount - failure.options.length;
    return [...lines, ...(more > 0 ? [`(${more} more)`] : [])].join("\n");
  };
  switch (failure.reason) {
    case "not_a_select":
      return `${ref} is not a select element, so nothing was chosen. Click it, then click the option in the list that opens.`;
    case "select_disabled":
      return `The select ${ref} is disabled, so nothing was chosen.`;
    case "option_disabled":
      return `That option of ${ref} is disabled, so nothing was chosen. Options:\n${list()}`;
    case "ambiguous_label":
      return `${failure.optionCount} options of ${ref} have that label, so nothing was chosen. Pass the value of one:\n${list()}`;
    case "no_match":
      return failure.optionCount === 0
        ? `The select ${ref} has no options yet, so nothing was chosen.`
        : `No option of ${ref} has that value or label, so nothing was chosen. Options:\n${list()}`;
  }
}

async function executeHover(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (!target.contents.sendDebugCommand) {
    return fail(requestId, "browser_unsupported", "browser_hover requires trusted browser input");
  }
  const refTarget = resolveRef(target, ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, ref);
  }
  const actionable = await waitForActionableRefTarget({
    tab: target.contents,
    refTarget,
    pointerDelivered: true,
  });
  if (!actionable.ok) {
    return actionabilityFailure(requestId, ref, actionable);
  }
  const { pressFrame } = actionable.target;
  if (pressFrame && target.contents.sendFrameSteps) {
    await target.contents.sendFrameSteps(pressFrame.frameId, planHover(pressFrame.point));
  } else {
    await dispatchTrustedHover(cdpSender(target.contents), actionable.target.point);
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "hover",
      browserId: target.browserId,
      ref,
      x: actionable.target.point.x,
      y: actionable.target.point.y,
    },
  };
}

async function executeDrag(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  sourceRef: string,
  targetRef: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const sourceTarget = resolveRef(target, sourceRef, snapshotEngine);
  const dropRefTarget = resolveRef(target, targetRef, snapshotEngine);
  if (!sourceTarget || !dropRefTarget) {
    return staleRefFailure(requestId, `${sourceRef}/${targetRef}`);
  }
  const dragged = await dragWithRealMouse({
    contents: target.contents,
    source: sourceTarget,
    target: dropRefTarget,
  });
  if (dragged) {
    return dragSuccess(requestId, target.browserId, { sourceRef, targetRef }, dragged);
  }
  if (sourceTarget.frame || dropRefTarget.frame) {
    return frameRefUnsupported(
      requestId,
      "browser_drag",
      sourceTarget.frame ? sourceRef : targetRef,
    );
  }
  const sourceExpression = sourceTarget.elementExpression;
  const targetExpression = dropRefTarget.elementExpression;
  const trustedInput =
    !target.contents.realPress && registry.isBrowserInputFocused(target.browserId);
  const source = await waitForActionableTarget({
    page: target.contents,
    elementExpression: sourceExpression,
    pointerDelivered: trustedInput,
  });
  if (!source.ok) {
    return actionabilityFailure(requestId, sourceRef, source);
  }
  const dropTarget = await waitForActionableTarget({
    page: target.contents,
    elementExpression: targetExpression,
    pointerDelivered: trustedInput,
  });
  if (!dropTarget.ok) {
    return actionabilityFailure(requestId, targetRef, dropTarget);
  }
  if (trustedInput) {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_drag requires trusted browser input");
    }
    await dispatchTrustedDrag(
      cdpSender(target.contents),
      source.target.point,
      dropTarget.target.point,
    );
  } else {
    const dropped = await dispatchFocusIsolatedDrag(
      target.contents,
      sourceExpression,
      targetExpression,
      source.target.framePoint,
      dropTarget.target.framePoint,
    );
    if (!dropped) {
      return staleRefFailure(requestId, `${sourceRef}/${targetRef}`);
    }
  }
  return dragSuccess(
    requestId,
    target.browserId,
    { sourceRef, targetRef },
    { source: source.target, target: dropTarget.target },
  );
}

function dragSuccess(
  requestId: string,
  browserId: string,
  refs: { sourceRef: string; targetRef: string },
  ends: { source: ActionableTarget; target: ActionableTarget },
): AutomationCommandPayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "drag",
      browserId,
      ...refs,
      sourceX: ends.source.point.x,
      sourceY: ends.source.point.y,
      targetX: ends.target.point.x,
      targetY: ends.target.point.y,
    },
  };
}

async function executeLogs(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  maxEntries: number,
  level: BrowserAutomationConsoleLevel | undefined,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const droppedConsoleCount = target.contents.getDroppedConsoleCount?.() ?? 0;
  const consoleMessages = filterConsoleByLevel(target.contents.getConsoleMessages?.() ?? [], level);
  const networkEntries = parseNetworkEntries(
    await askAgainWhenReplaced(() => target.contents.executeJavaScript(NETWORK_PERFORMANCE_SCRIPT)),
  );
  return {
    requestId,
    ok: true,
    result: {
      command: "logs",
      browserId: target.browserId,
      console: consoleMessages.slice(-maxEntries),
      network: networkEntries.slice(-maxEntries),
      ...(droppedConsoleCount > 0 ? { droppedConsoleCount } : {}),
    },
  };
}

// Chromium names: verbose/log/info/warning/error; Electron reports log-level
// messages as info. A level keeps itself and everything more severe.
const CONSOLE_LEVEL_RANK: Record<string, number> = {
  verbose: 0,
  debug: 0,
  log: 1,
  info: 1,
  warning: 2,
  warn: 2,
  error: 3,
};

function filterConsoleByLevel(
  entries: BrowserAutomationConsoleLogEntry[],
  level: BrowserAutomationConsoleLevel | undefined,
): BrowserAutomationConsoleLogEntry[] {
  if (!level) {
    return entries;
  }
  const minimum = CONSOLE_LEVEL_RANK[level] ?? 0;
  return entries.filter((entry) => (CONSOLE_LEVEL_RANK[entry.level] ?? 1) >= minimum);
}

async function executeEvaluate(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  functionSource: string,
  ref: string | undefined,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  // Daseo delta 110: with a ref inside a cross-origin frame the function runs in that frame;
  // without a ref it runs in the main frame, as before.
  let elementExpression: string | undefined;
  let page: ScriptPage = target.contents;
  if (ref) {
    const refTarget = resolveRef(target, ref, snapshotEngine);
    if (!refTarget) {
      return staleRefFailure(requestId, ref);
    }
    elementExpression = refTarget.elementExpression;
    page = refTarget.page;
  }

  const syntaxError = evaluateFunctionSyntaxError(functionSource);
  if (syntaxError) {
    return fail(requestId, "browser_unknown_error", `browser_evaluate function ${syntaxError}`);
  }

  let settled: EvaluateSettlement;
  let kept: KeptPicker | null = null;
  try {
    const guarded = await withPickersClosed(
      target.contents,
      page,
      () =>
        settleEvaluate(
          target.contents,
          page.executeJavaScript(buildEvaluateScript(functionSource, elementExpression)),
        ),
      { personMayOpen: true },
    );
    settled = guarded.value;
    kept = guarded.kept;
  } catch (error) {
    if (error instanceof PageNotRespondingError) {
      return fail(requestId, "browser_timeout", error.message, true);
    }
    return fail(requestId, "browser_unknown_error", evaluateErrorMessage(error));
  }
  if (settled.kind === "navigated") {
    return fail(
      requestId,
      "browser_unknown_error",
      `The ${settled.owner} navigated to ${settled.url} before the function returned, so its return value is lost. The navigation itself happened; take a new snapshot.`,
    );
  }
  if (settled.kind === "timeout") {
    return fail(
      requestId,
      "browser_timeout",
      `The page function did not return within ${BROWSER_PAGE_FUNCTION_LIMIT_MS / 1000}s and may still be running in the page. To wait for the page, use browser_wait with selector or script (a function polled until it returns truthy) instead of a loop inside browser_evaluate.`,
      true,
    );
  }

  const result = readEvaluateScriptResult(settled.value);
  if (result.status === "stale_ref") {
    return staleRefFailure(requestId, ref ?? "unknown");
  }
  if (result.status === "error") {
    return fail(requestId, "browser_unknown_error", capEvaluateErrorMessage(result.message));
  }

  const capped = capEvaluateResultJson(result.resultJson);
  return {
    requestId,
    ok: true,
    result: {
      command: "evaluate",
      browserId: target.browserId,
      resultJson: capped.resultJson,
      truncated: result.truncated || capped.truncated,
      ...(kept ? { note: describeKeptByCode(kept) } : {}),
      ...stillLoading(target.contents),
    },
  };
}

function describeKeptByCode(kept: KeptPicker): string {
  return kept.kind === "file"
    ? "The function opened a file chooser, which was kept off the owner's screen; no file was chosen. Use browser_upload with the ref of the upload control."
    : `The function opened a picker: ${describeKeptPicker(kept)}.`;
}

async function executeScroll(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  deltaX: number,
  deltaY: number,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (!target.contents.sendDebugCommand) {
    return fail(requestId, "browser_unsupported", "browser_scroll requires trusted browser input");
  }

  let point: { x: number; y: number };
  if (ref) {
    const refTarget = resolveRef(target, ref, snapshotEngine);
    if (!refTarget) {
      return staleRefFailure(requestId, ref);
    }
    const actionable = await waitForActionableRefTarget({ tab: target.contents, refTarget });
    if (!actionable.ok) {
      return actionabilityFailure(requestId, ref, actionable);
    }
    point = actionable.target.point;
  } else {
    point = await readViewportCenter(target.contents);
  }

  await dispatchTrustedScroll(cdpSender(target.contents), point, deltaX, deltaY);
  return {
    requestId,
    ok: true,
    result: {
      command: "scroll",
      browserId: target.browserId,
      ...(ref ? { ref } : {}),
      deltaX,
      deltaY,
      x: point.x,
      y: point.y,
    },
  };
}

async function readViewportCenter(contents: TabContents): Promise<{ x: number; y: number }> {
  const value = await contents.executeJavaScript(
    "({ x: Math.max(0, (window.innerWidth || 1) / 2), y: Math.max(0, (window.innerHeight || 1) / 2) })",
  );
  if (!value || typeof value !== "object") {
    return { x: 0, y: 0 };
  }
  const record = value as Record<string, unknown>;
  return {
    x: readNumber(record.x) ?? 0,
    y: readNumber(record.y) ?? 0,
  };
}

function staleRefFailure(requestId: string, ref: string): FailurePayload {
  return fail(
    requestId,
    "browser_stale_ref",
    `Browser element reference ${ref} is stale. Take a new snapshot and try again.`,
  );
}

function actionabilityFailure(
  requestId: string,
  ref: string,
  result: Exclude<ActionabilityResult, { ok: true }>,
): FailurePayload {
  if (result.reason === "stale_ref") {
    return staleRefFailure(requestId, ref);
  }
  const reason = result.detail ? ` (last check: ${result.detail})` : "";
  let hint = "";
  if (result.detail?.startsWith("covered by")) {
    hint = " Dismiss or interact with the covering element first, then take a new snapshot.";
  } else if (result.detail?.startsWith("inert:")) {
    hint = " Close the dialog in front of it first, then take a new snapshot.";
  }
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for browser element ${ref} to become actionable${reason}.${hint}`,
    true,
  );
}

function cdpSender(contents: TabContents): NonNullable<TabContents["sendDebugCommand"]> {
  return contents.sendDebugCommand?.bind(contents) as NonNullable<TabContents["sendDebugCommand"]>;
}

interface WaitCondition {
  text?: string;
  url?: string;
  selector?: string;
  script?: string;
  load?: BrowserAutomationWaitLoadState;
  download?: boolean;
  timeoutMs?: number;
}

async function waitForDownload(
  requestId: string,
  target: ResolvedTabTarget,
  deadline: number,
): Promise<AutomationCommandPayload> {
  const wait = target.contents.waitForDownload?.bind(target.contents);
  if (!wait) {
    return fail(requestId, "browser_unsupported", "browser_wait download needs the desktop app.");
  }
  const download = await wait(Math.max(0, deadline - Date.now()));
  if (!download) {
    return fail(
      requestId,
      "browser_timeout",
      `No download from tab ${target.browserId} finished before the wait ended. Downloads count only when an agent used the tab within the last minute.`,
      true,
    );
  }
  if (download.state !== "completed") {
    return fail(
      requestId,
      "browser_unknown_error",
      `The download of ${download.fileName} ended ${download.state} after ${download.receivedBytes} bytes (${download.path}).`,
    );
  }
  return {
    requestId,
    ok: true,
    result: { command: "wait", browserId: target.browserId, matched: "download", download },
  };
}

async function executeWait(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  condition: WaitCondition,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const deadline = Date.now() + (condition.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS);
  if (condition.selector) {
    return waitForSelector(requestId, target, condition.selector, deadline);
  }
  if (condition.script) {
    return waitForScript(requestId, target, condition.script, deadline);
  }
  if (condition.load === "load") {
    return waitForLoad(requestId, target, deadline);
  }
  if (condition.load === "networkidle") {
    return waitForNetworkIdle(requestId, target, deadline);
  }
  if (condition.download) {
    return waitForDownload(requestId, target, deadline);
  }
  if (condition.text) {
    return waitForText(requestId, target, { text: condition.text, url: condition.url }, deadline);
  }
  if (condition.url) {
    return waitForUrl(requestId, target, condition.url, deadline);
  }
  return fail(
    requestId,
    "browser_unsupported",
    "browser_wait requires text, url, selector, script, load, or download",
  );
}

async function waitForUrl(
  requestId: string,
  target: ResolvedTabTarget,
  url: string,
  deadline: number,
): Promise<AutomationCommandPayload> {
  do {
    if (target.contents.getURL().includes(url)) {
      return waitMatched(requestId, target.browserId, "url");
    }
    await delay(WAIT_POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  return fail(requestId, "browser_timeout", `Timed out waiting for browser URL: ${url}`, true);
}

/** Text in the page or in any of its frames, or the URL when one was asked for too. */
async function waitForText(
  requestId: string,
  target: ResolvedTabTarget,
  wanted: { text: string; url: string | undefined },
  deadline: number,
): Promise<AutomationCommandPayload> {
  const { contents, browserId } = target;
  const frames = new FrameTextLook(contents, pageTextIncludesScript(wanted.text), deadline);
  // Even the shortest wait looks at the page once.
  let answerDue = Math.max(deadline, Date.now() + FIRST_TEXT_LOOK_MS);
  try {
    do {
      if (wanted.url && contents.getURL().includes(wanted.url)) {
        return waitMatched(requestId, browserId, "url");
      }
      const inPage = askPage(
        contents.executeJavaScript(pageTextIncludesScript(wanted.text)),
        answerDue,
      ).then((asked) => asked.kind === "value" && asked.value === true);
      if (await Promise.race([inPage, frames.found])) {
        return waitMatched(requestId, browserId, "text");
      }
      answerDue = deadline;
      await Promise.race([delay(WAIT_POLL_INTERVAL_MS), frames.found]);
    } while (Date.now() < deadline);
    if (frames.hit) return waitMatched(requestId, browserId, "text");
  } finally {
    frames.stop();
  }
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for browser text: ${wanted.text}`,
    true,
  );
}

function waitMatched(
  requestId: string,
  browserId: string,
  matched: "text" | "url" | "selector" | "script" | "load" | "networkidle",
): AutomationCommandPayload {
  return { requestId, ok: true, result: { command: "wait", browserId, matched } };
}

type PolledValue<T> = { kind: "value"; value: T } | { kind: "deadline" };

// executeJavaScript waits while the tab loads and never settles for a promise
// that never resolves, so one poll must not outlive the wait's own deadline.
async function pollBeforeDeadline<T>(
  evaluation: Promise<T>,
  deadline: number,
): Promise<PolledValue<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      evaluation.then((value): PolledValue<T> => ({ kind: "value", value })),
      new Promise<PolledValue<T>>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "deadline" }), Math.max(0, deadline - Date.now()));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type AskedPage<T> = PolledValue<T> | { kind: "replaced" };

/** One look of a wait. "replaced": the page went to another document, which the next look asks. */
async function askPage<T>(question: Promise<T>, deadline: number): Promise<AskedPage<T>> {
  try {
    return await pollBeforeDeadline(question, deadline);
  } catch (error) {
    if (error instanceof DocumentReplacedError) return { kind: "replaced" };
    throw error;
  }
}

// Existence only, as Playwright's state "attached": visibility is a separate
// question the snapshot answers. Same reach as the text wait: the document,
// same-origin frames, and open shadow roots.
async function waitForSelector(
  requestId: string,
  target: ResolvedTabTarget,
  selector: string,
  deadline: number,
): Promise<AutomationCommandPayload> {
  do {
    const polled = await askPage(
      target.contents.executeJavaScript(selectorExistsScript(selector)),
      deadline,
    );
    if (polled.kind === "value") {
      const value = polled.value as { found?: unknown; error?: unknown } | null;
      if (typeof value?.error === "string") {
        return fail(requestId, "browser_unknown_error", value.error);
      }
      if (value?.found === true) {
        return waitMatched(requestId, target.browserId, "selector");
      }
    }
    await delay(WAIT_POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for browser selector: ${selector}`,
    true,
  );
}

function selectorExistsScript(selector: string): string {
  return String.raw`(() => {
    const selector = ${JSON.stringify(selector)};
    try {
      document.createDocumentFragment().querySelector(selector);
    } catch {
      return { error: 'Invalid CSS selector: ' + selector };
    }
    if (document.querySelector(selector)) return { found: true };
    const frameDocument = (element) => {
      try {
        const doc = element.contentDocument;
        return doc && doc.defaultView ? doc : null;
      } catch {
        return null;
      }
    };
    const roots = [document];
    while (roots.length > 0) {
      const root = roots.pop();
      if (root !== document && root.querySelector(selector)) return { found: true };
      for (const element of root.querySelectorAll('*')) {
        if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
          const doc = frameDocument(element);
          if (doc) roots.push(doc);
          continue;
        }
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    return { found: false };
  })()`;
}

// Playwright waitForFunction semantics: the expression (or a function it
// evaluates to) is polled until truthy, a returned promise is awaited, and a
// throw fails the wait at once instead of turning a typo into a timeout. Delta
// 191: except while the document is still being parsed, when a throw only says
// that what the condition looks at has not come yet.
async function waitForScript(
  requestId: string,
  target: ResolvedTabTarget,
  script: string,
  deadline: number,
): Promise<AutomationCommandPayload> {
  const syntaxError = waitScriptSyntaxError(script);
  if (syntaxError) {
    return fail(requestId, "browser_unknown_error", `browser_wait script ${syntaxError}`);
  }
  const pageScript = waitScriptPageScript(script);
  let threwWhileLoading = "";
  do {
    let polled: AskedPage<unknown>;
    try {
      polled = await askPage(target.contents.executeJavaScript(pageScript), deadline);
    } catch (error) {
      return fail(
        requestId,
        "browser_unknown_error",
        `browser_wait script threw: ${evaluateErrorMessage(error)}`,
      );
    }
    if (polled.kind === "value") {
      const value = polled.value as {
        truthy?: unknown;
        error?: unknown;
        documentPending?: unknown;
      } | null;
      threwWhileLoading = "";
      if (typeof value?.error === "string" && value.documentPending === true) {
        threwWhileLoading = ` (while the document was still loading, it last threw: ${capEvaluateErrorMessage(value.error)})`;
      } else if (typeof value?.error === "string") {
        return fail(
          requestId,
          "browser_unknown_error",
          `browser_wait script threw: ${capEvaluateErrorMessage(value.error)}`,
        );
      }
      if (value?.truthy === true) {
        return waitMatched(requestId, target.browserId, "script");
      }
    }
    await delay(WAIT_POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for browser script to return a truthy value: ${script}${threwWhileLoading}`,
    true,
  );
}

// The expression is compiled here, never run, so a syntax error names itself
// instead of failing inside the page as a generic script error. It compiles in
// an async body, as the page runs it, so `await` is allowed.
function waitScriptSyntaxError(script: string): string | null {
  try {
    compileFunction(`return async () => (${script}\n);`);
    return null;
  } catch (error) {
    return `has a syntax error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// Inlined rather than passed to eval, so a page whose CSP forbids eval can
// still be waited on.
function waitScriptPageScript(script: string): string {
  return String.raw`(async () => {
    const __PASEO_BROWSER_WAIT_SCRIPT__ = true;
    const documentPending = () => !document.body || document.readyState === 'loading';
    // Asked before too: a condition that waits may throw over what it read at its start.
    const pendingAtStart = documentPending();
    try {
      let value = (${script}
      );
      if (typeof value === 'function') value = value();
      value = await value;
      return { truthy: Boolean(value) };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error),
        documentPending: pendingAtStart || documentPending(),
      };
    }
  })()`;
}

/**
 * Delta 176: a navigation still waiting for its server when the wait begins. The tab stops loading
 * without it too (a download, a 204), and that is not the load of the page the caller waits for.
 */
async function waitForPendingNavigation(
  contents: TabContents,
  deadline: number,
): Promise<{ url: string; end: NavigationEnd } | null> {
  const url = contents.getLoadingInfo?.()?.pendingUrl;
  if (url === undefined) return null;
  const commits = watchMainFrameCommits(contents);
  try {
    return { url, end: await followNavigation(contents, commits, deadline - Date.now()) };
  } finally {
    commits.stop();
  }
}

async function waitForLoad(
  requestId: string,
  target: ResolvedTabTarget,
  deadline: number,
): Promise<AutomationCommandPayload> {
  const navigation = await waitForPendingNavigation(target.contents, deadline);
  if (navigation?.end.kind === "no-page" || navigation?.end.kind === "failed") {
    return fail(
      requestId,
      "browser_unknown_error",
      navigation.end.kind === "failed"
        ? `The navigation to ${navigation.url} failed: ${navigation.end.reason}; the tab shows the browser's error page.`
        : `The navigation to ${navigation.url} ended without a new page (a download or an empty answer); the tab still shows the previous page.`,
    );
  }
  do {
    if (!target.contents.isLoading()) {
      return waitMatched(requestId, target.browserId, "load");
    }
    await delay(WAIT_POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  const loading = target.contents.getLoadingInfo?.() ?? null;
  const detail = loading
    ? ` It has been loading ${Math.round(loading.loadingForMs / 1000)}s${loading.url ? ` (url: ${loading.url})` : ""}.`
    : "";
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for the page to finish loading.${detail}`,
    true,
  );
}

/** Playwright's networkidle: no request in flight for this long. */
const NETWORK_IDLE_QUIET_MS = 500;

// The CDP Network domain counts requests from the moment the wait starts;
// requests sent before it are covered by also requiring the load to be done.
async function waitForNetworkIdle(
  requestId: string,
  target: ResolvedTabTarget,
  deadline: number,
): Promise<AutomationCommandPayload> {
  const capture = target.contents.getNetworkCapture?.();
  if (!capture) {
    return fail(
      requestId,
      "browser_unsupported",
      "Waiting for network idle is not available for this tab.",
    );
  }
  let tracker: Awaited<ReturnType<typeof capture.trackInflightRequests>>;
  try {
    tracker = await capture.trackInflightRequests();
  } catch (error) {
    return fail(
      requestId,
      "browser_unknown_error",
      `Could not watch the tab's network: ${evaluateErrorMessage(error)}`,
    );
  }
  try {
    let quietSince: number | null = null;
    do {
      if (tracker.lost()) {
        return fail(
          requestId,
          "browser_unknown_error",
          "The browser debugger detached while waiting for network idle (DevTools may have opened). Try again.",
        );
      }
      if (!target.contents.isLoading() && tracker.inflight() === 0) {
        quietSince ??= Date.now();
        if (Date.now() - quietSince >= NETWORK_IDLE_QUIET_MS) {
          return waitMatched(requestId, target.browserId, "networkidle");
        }
      } else {
        quietSince = null;
      }
      await delay(WAIT_POLL_INTERVAL_MS);
    } while (Date.now() < deadline);
    const inflight = tracker.inflight();
    const pending = target.contents.isLoading()
      ? "the page is still loading"
      : `${inflight} request${inflight === 1 ? " is" : "s are"} still in flight`;
    return fail(
      requestId,
      "browser_timeout",
      `Timed out waiting for network idle: ${pending}. Long polling, streaming responses, and analytics beacons can keep a page from ever going idle; wait for text, a selector, or a script instead.`,
      true,
    );
  } finally {
    await tracker.release().catch(() => undefined);
  }
}

// body.innerText stops at shadow roots and iframes, so text rendered inside a
// web component or a same-origin frame never matched. The walk only runs when
// the cheap light-DOM check misses, keeping ordinary pages as fast as before.
// Cross-origin frames stay out of reach (contentDocument is null), as they do
// for the snapshot.
// Daseo delta 110: text inside cross-origin iframes counts too. Each frame runs its own copy of the
// script, so frames are asked about every 200 ms, not every 25 ms.
const FRAME_TEXT_LOOK_INTERVAL_MS = 200;
const FIRST_TEXT_LOOK_MS = 250;

/**
 * Delta 191: looks for a text in the tab's frames beside the page, each frame at its own pace: a
 * frame that is slow to answer holds neither the page nor a hit in another frame. A frame has one
 * question at a time.
 */
class FrameTextLook {
  /** Resolves true at the first hit, and never otherwise. */
  public readonly found: Promise<true>;
  public hit = false;
  private stopped = false;
  private markFound: () => void = () => {};
  private readonly asked = new Set<number>();

  public constructor(
    private readonly contents: TabContents,
    private readonly script: string,
    private readonly deadline: number,
  ) {
    this.found = new Promise((resolve) => {
      this.markFound = () => {
        this.hit = true;
        resolve(true);
      };
    });
    if (contents.listFrames) void this.look();
  }

  public stop(): void {
    this.stopped = true;
  }

  private async look(): Promise<void> {
    do {
      for (const frame of this.listFrames()) {
        if (!this.asked.has(frame.id)) void this.ask(frame);
      }
      await delay(FRAME_TEXT_LOOK_INTERVAL_MS);
    } while (!this.stopped && !this.hit && Date.now() < this.deadline);
  }

  private listFrames(): TabFrame[] {
    try {
      return this.contents.listFrames?.() ?? [];
    } catch {
      // The tab went away; the look at its page reports that.
      return [];
    }
  }

  private async ask(frame: TabFrame): Promise<void> {
    this.asked.add(frame.id);
    const limitMs = Math.min(FRAME_SCRIPT_TIMEOUT_MS, Math.max(0, this.deadline - Date.now()));
    const answer = await runFrameScript(frame, this.script, false, limitMs);
    this.asked.delete(frame.id);
    if (answer === true && !this.stopped) this.markFound();
  }
}

function pageTextIncludesScript(text: string): string {
  return String.raw`(() => {
    const needle = ${JSON.stringify(text)};
    if (((document.body && document.body.innerText) || '').includes(needle)) return true;
    const skipped = new Set(['STYLE', 'SCRIPT', 'TEMPLATE']);
    const frameDocument = (element) => {
      try {
        const doc = element.contentDocument;
        return doc && doc.defaultView ? doc : null;
      } catch {
        return null;
      }
    };
    const roots = [document];
    while (roots.length > 0) {
      const root = roots.pop();
      for (const element of root.querySelectorAll('*')) {
        if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
          const doc = frameDocument(element);
          if (!doc) continue;
          if (((doc.body && doc.body.innerText) || '').includes(needle)) return true;
          roots.push(doc);
          continue;
        }
        const shadow = element.shadowRoot;
        if (!shadow) continue;
        for (const child of shadow.children) {
          if (!skipped.has(child.tagName) && (child.innerText || '').includes(needle)) return true;
        }
        roots.push(shadow);
      }
    }
    return false;
  })()`;
}

async function executeType(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  text: string,
  valueVisible: boolean,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const typed = await typeIntoTarget({
    requestId,
    target,
    ref,
    text,
    registry,
    snapshotEngine,
    valueVisible,
  });
  if ("failure" in typed) {
    return typed.failure;
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "type",
      browserId: target.browserId,
      ...(ref ? { ref } : {}),
      ...(typed.point ? { x: typed.point.x, y: typed.point.y } : {}),
      ...(typed.keysTo ? { keysTo: typed.keysTo } : {}),
    },
  };
}

function selectContents(refTarget: BrowserRefTarget): Promise<unknown> {
  return refTarget.page.executeJavaScript(String.raw`(() => {
    const element = ${refTarget.elementExpression};
    if (!element) return false;
    const doc = element.ownerDocument;
    const range = doc.createRange();
    range.selectNodeContents(element);
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })()`);
}

async function typeIntoTarget(input: {
  requestId: string;
  target: ResolvedTabTarget;
  ref: string | undefined;
  text: string;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
  valueVisible: boolean;
  replaceContents?: boolean;
}): Promise<{ failure: FailurePayload } | { point?: { x: number; y: number }; keysTo?: string }> {
  const { requestId, target, ref, text, registry, snapshotEngine } = input;
  // The trusted click before typing goes with a tab the person is in; real presses replace it.
  const clicksFirst =
    !target.contents.realPress && registry.isBrowserInputFocused(target.browserId);
  let place: TextPlace = { kind: "text" };
  let actionable: ActionabilityResult | null = null;
  let refTarget: BrowserRefTarget | null = null;
  if (ref) {
    refTarget = resolveRef(target, ref, snapshotEngine);
    if (!refTarget) {
      return { failure: staleRefFailure(requestId, ref) };
    }
    // Daseo delta 187: a focusable box that is no text input listens to keys.
    place = await readRefTextPlace(refTarget, ref);
    actionable = await waitForActionableRefTarget({
      tab: target.contents,
      refTarget,
      editable: place.kind !== "keys",
      pointerDelivered: clicksFirst,
    });
    if (!actionable.ok) {
      return { failure: actionabilityFailure(requestId, ref, actionable) };
    }
    const focused = await focusAutomationTarget(refTarget.page, refTarget.elementExpression, {
      caretToEnd: true,
    });
    if (focused === "stale_ref") {
      return { failure: staleRefFailure(requestId, ref) };
    }
    if (clicksFirst) {
      if (!target.contents.sendDebugCommand) {
        return {
          failure: fail(
            requestId,
            "browser_unsupported",
            "browser_type requires trusted browser input",
          ),
        };
      }
      await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point);
    }
  }
  if (input.replaceContents && refTarget) {
    // Select after focusing and any trusted click, both of which move the caret.
    await selectContents(refTarget);
  }
  const route = await keyboardRoute(target.contents, refTarget ? refTarget.frame : undefined);
  if (route.kind === "unreachable") {
    return { failure: unreachableFocusFailure(requestId, "browser_type") };
  }
  if (!ref) place = await readFocusedTextPlace(target.contents);
  const refusal = refusedByTextPlace(place, text);
  if (refusal) {
    return { failure: fail(requestId, "browser_denied", `Nothing was typed: ${refusal}`) };
  }
  // Before the text goes in, so no snapshot can catch a credential tool's text unmarked.
  await recordTypedField(target.contents, refTarget, text, input.valueVisible);
  const typed = await typeAndCheck({
    contents: target.contents,
    route,
    refTarget,
    text,
    keysOnly: place.kind === "keys",
  });
  if (typed === "refused") {
    return {
      failure: fail(
        requestId,
        "browser_unknown_error",
        `${ref ?? "The focused field"} did not keep the text: the page put its old value back, also when it was typed key by key. Look at the field and use the page's own control for it.`,
      ),
    };
  }
  return {
    ...(actionable?.ok ? { point: actionable.target.point } : {}),
    ...(place.kind === "keys" ? { keysTo: place.name } : {}),
  };
}

/**
 * What typed text meets: a field that takes it, something that only hears keys (named for the
 * answer), or a date box, which takes neither.
 */
type TextPlace =
  | { kind: "text" }
  | { kind: "keys"; name: string }
  | { kind: "date"; name: string; type: string };

async function readRefTextPlace(refTarget: BrowserRefTarget, ref: string): Promise<TextPlace> {
  const answer = await refTarget.page.executeJavaScript(
    takesTextScript(refTarget.elementExpression),
  );
  if (answer === false) return { kind: "keys", name: ref };
  return typeof answer === "string" ? { kind: "date", name: ref, type: answer } : { kind: "text" };
}

async function readFocusedTextPlace(contents: TabContents): Promise<TextPlace> {
  const frame = await findFocusedFrame(contents, new FrameLocator(contents.listFrames?.() ?? []));
  if (frame === "unreachable") return { kind: "text" };
  const answer = await (frame
    ? runFrameScript(frame, FOCUS_WITHOUT_TEXT_SCRIPT)
    : contents.executeJavaScript(FOCUS_WITHOUT_TEXT_SCRIPT));
  if (typeof answer === "string") {
    const name = answer ? `the focused ${answer}` : "the page (no field has the focus)";
    return { kind: "keys", name };
  }
  const dateType = (answer as { dateType?: unknown } | null)?.dateType;
  return typeof dateType === "string"
    ? { kind: "date", name: "the focused field", type: dateType }
    : { kind: "text" };
}

function refusedByTextPlace(place: TextPlace, text: string): string | null {
  if (place.kind === "date") {
    return `${place.name} is a ${place.type} field, which takes no text; set it with browser_fill (value like ${pickerValueForm(place.type)}).`;
  }
  const keyless = place.kind === "keys" ? characterWithoutKey(text) : null;
  return keyless === null || place.kind !== "keys"
    ? null
    : `${place.name} takes no text, and no key types ${JSON.stringify(keyless)}. Pass the ref of a text field.`;
}

/**
 * Delta 187: types the text in one piece, and key by key when the field did not take it (nothing
 * on the page changed). "refused" when it still holds what it held before.
 */
async function typeAndCheck(input: TypedInput & { keysOnly: boolean }): Promise<TypedOutcome> {
  const { contents, route, refTarget, text, keysOnly } = input;
  const page = refTarget?.page ?? contents;
  const { value } = await withPickersClosed(contents, page, async (): Promise<TypedOutcome> => {
    if (!keysOnly) return typeTextOrKeys(input);
    await sendKeysAlong(contents, route, text);
    return "taken";
  });
  return value;
}

interface TypedInput {
  contents: TabContents;
  route: Exclude<KeyboardRoute, { kind: "unreachable" }>;
  refTarget: BrowserRefTarget | null;
  text: string;
}

async function typeTextOrKeys(input: TypedInput): Promise<TypedOutcome> {
  const { contents, route, refTarget, text } = input;
  const page = refTarget?.page ?? contents;
  // Only a field that is named is checked: without a ref the text follows the page's focus, which
  // may be a terminal or an editor that keeps no value.
  const arm = async () =>
    refTarget !== null &&
    text.length > 0 &&
    (await page.executeJavaScript(armTypedValueScript(refTarget.elementExpression))) === true;
  const watched = await arm();
  await sendTextAlong(contents, route, text);
  if (!watched || (await readTypedOutcome(page, { waitMs: TEXT_WAIT_MS })) === "taken") {
    return "taken";
  }
  const watchedAgain = await arm();
  await sendKeysAlong(contents, route, text);
  return watchedAgain ? readTypedOutcome(page, { waitMs: KEYS_WAIT_MS, settled: true }) : "taken";
}

/**
 * Delta 175: notes which field the text goes into. Text the agent typed counts as written by it
 * when the field was empty or already held only its own text; the snapshot compares the note with
 * what the field really holds. Without a ref the field is the focused one, looked up in the main
 * document and in cross-origin frames.
 */
async function recordTypedField(
  contents: TabContents,
  refTarget: BrowserRefTarget | null,
  text: string,
  visible: boolean,
): Promise<void> {
  const focusFrame = refTarget
    ? null
    : await findFocusedFrame(contents, new FrameLocator(contents.listFrames?.() ?? []));
  if (focusFrame === "unreachable") return;
  const page = refTarget?.page ?? focusFrame ?? contents;
  await page.executeJavaScript(String.raw`(() => {
    ${FIELD_WRITES_SOURCE}
    let element = ${refTarget ? refTarget.elementExpression : "document.activeElement"};
    while (element) {
      const inner = element.shadowRoot || (element.tagName === 'IFRAME' && element.contentDocument);
      if (!inner || !inner.activeElement || inner.activeElement === inner.body) break;
      element = inner.activeElement;
    }
    if (!element) return;
    const text = ${JSON.stringify(text)};
    if (!${visible}) {
      recordFieldWrite(element, '', false);
      return;
    }
    // Text added to a field a credential tool filled does not make the field the agent's.
    if (fieldWrites().hidden.has(element) && (element.value || element.textContent)) return;
    const before = 'value' in element ? element.value : '';
    const start = element.selectionStart ?? before.length;
    const end = element.selectionEnd ?? before.length;
    const replacesAll = start === 0 && end === before.length;
    if (!replacesAll && !holdsOwnText(element)) return;
    recordFieldWrite(element, before.slice(0, start) + text + before.slice(end), true);
  })()`);
}

/**
 * Daseo delta 100: a key that activates the focused element reports its effect like a click. The
 * watch is armed after focusing, so moving focus is not counted. Delta 182: also without a ref,
 * since Enter submits the focused field's form and must answer once the new page is in.
 */
async function pressActivationKey(input: {
  requestId: string;
  target: ResolvedTabTarget;
  route: Exclude<KeyboardRoute, { kind: "unreachable" }>;
  key: string;
  page: BrowserRefTarget["page"];
  elementExpression: string;
  aimedAt?: { ref: string; x: number; y: number };
  onInputEffect: CommandHandlerContext["onInputEffect"];
}): Promise<AutomationCommandPayload> {
  const { contents, browserId } = input.target;
  const { value: observed, kept } = await withPickersClosed(contents, input.page, () =>
    observeInputEffectToCommit(contents, {
      page: input.page,
      elementExpression: input.elementExpression,
      signals: inputEffectSignals(contents),
      dispatch: async () => {
        await sendKeyAlong(contents, input.route, input.key);
        return true;
      },
    }),
  );
  if (kept?.kind === "file") {
    return fileChooserFailure(input.requestId, `Pressing ${input.key}`, input.aimedAt?.ref);
  }
  const { effect } = observed;
  input.onInputEffect(effect);
  const seen = [kept && describeKeptPicker(kept), effect && describeInputEffect(effect, "key")]
    .filter(Boolean)
    .join("; ");
  return {
    requestId: input.requestId,
    ok: true,
    result: {
      command: "keypress",
      browserId,
      key: input.key,
      ...input.aimedAt,
      ...(seen ? { effect: seen } : {}),
    },
  };
}

async function executeKeypress(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  requestedKey: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
  onInputEffect: CommandHandlerContext["onInputEffect"],
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const named = readKeyName(requestedKey);
  if (named.kind === "unknown") {
    return fail(
      requestId,
      "browser_denied",
      `Unknown key ${JSON.stringify(requestedKey)}; nothing was pressed. Valid: ${KEY_NAME_HELP}. For text use browser_type.`,
    );
  }
  if (named.kind === "text") {
    return typeCharacter({ requestId, target, ref, text: named.text, registry, snapshotEngine });
  }
  const press = { requestId, target, key: named.name, registry, snapshotEngine, onInputEffect };
  return ref ? pressKeyOnRef({ ...press, ref }) : pressKeyOnFocus(press);
}

interface KeyPressInput {
  requestId: string;
  target: ResolvedTabTarget;
  key: string;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
  onInputEffect: CommandHandlerContext["onInputEffect"];
}

async function pressKeyOnRef(
  input: KeyPressInput & { ref: string },
): Promise<AutomationCommandPayload> {
  const { requestId, target, key, ref, registry, snapshotEngine, onInputEffect } = input;
  const refTarget = resolveRef(target, ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, ref);
  }
  const { elementExpression } = refTarget;
  if (await opensSelectList(refTarget.page, elementExpression, key)) {
    return selectKeyFailure(requestId, key, ref);
  }
  const actionable = await waitForActionableRefTarget({ tab: target.contents, refTarget });
  if (!actionable.ok) {
    return actionabilityFailure(requestId, ref, actionable);
  }
  const focused = await focusAutomationTarget(refTarget.page, elementExpression);
  if (focused === "stale_ref") {
    return staleRefFailure(requestId, ref);
  }
  if (
    focused === "editable" &&
    !target.contents.realPress &&
    registry.isBrowserInputFocused(target.browserId)
  ) {
    if (!target.contents.sendDebugCommand) {
      return fail(
        requestId,
        "browser_unsupported",
        "browser_keypress requires trusted browser input",
      );
    }
    await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point);
  }
  const route = await keyboardRoute(target.contents, refTarget.frame);
  if (route.kind === "unreachable") {
    return unreachableFocusFailure(requestId, "browser_keypress");
  }
  const aimedAt = { ref, x: actionable.target.point.x, y: actionable.target.point.y };
  if (isActivationKey(key)) {
    return pressActivationKey({
      requestId,
      target,
      route,
      key,
      page: refTarget.page,
      elementExpression,
      aimedAt,
      onInputEffect,
    });
  }
  await withPickersClosed(target.contents, refTarget.page, () =>
    sendKeyAlong(target.contents, route, key),
  );
  return keyPressed(requestId, target.browserId, key, aimedAt);
}

async function pressKeyOnFocus(input: KeyPressInput): Promise<AutomationCommandPayload> {
  const { requestId, target, key, onInputEffect } = input;
  const { contents } = target;
  const focusFrame = await findFocusedFrame(
    contents,
    new FrameLocator(contents.listFrames?.() ?? []),
  );
  const page = focusFrame && focusFrame !== "unreachable" ? focusFrame : contents;
  if (await opensSelectList(page, FOCUSED_ELEMENT_EXPRESSION, key)) {
    return selectKeyFailure(requestId, key);
  }
  const route = await keyboardRoute(contents, undefined);
  if (route.kind === "unreachable") {
    return unreachableFocusFailure(requestId, "browser_keypress");
  }
  if (isActivationKey(key) && route.kind === "tab") {
    return pressActivationKey({
      requestId,
      target,
      route,
      key,
      page: contents,
      elementExpression: FOCUSED_ELEMENT_EXPRESSION,
      onInputEffect,
    });
  }
  const { kept } = await withPickersClosed(contents, page, () =>
    sendKeyAlong(contents, route, key),
  );
  if (kept?.kind === "file") return fileChooserFailure(requestId, `Pressing ${key}`);
  return keyPressed(requestId, target.browserId, key);
}

function keyPressed(
  requestId: string,
  browserId: string,
  key: string,
  aimedAt?: { ref: string; x: number; y: number },
): AutomationCommandPayload {
  return {
    requestId,
    ok: true,
    result: {
      command: "keypress",
      browserId,
      key,
      ...aimedAt,
      ...(RELOAD_KEYS.has(key.toLowerCase())
        ? { effect: "the page got the key, but it does not reload the tab; use browser_reload" }
        : {}),
    },
  };
}

const RELOAD_KEYS = new Set(["f5", "meta+r", "control+r", "meta+shift+r", "control+shift+r"]);

/** Delta 190: a character without a key of its own is put in as text. */
async function typeCharacter(input: {
  requestId: string;
  target: ResolvedTabTarget;
  ref: string | undefined;
  text: string;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
}): Promise<AutomationCommandPayload> {
  const typed = await typeIntoTarget({ ...input, valueVisible: false });
  if ("failure" in typed) return typed.failure;
  return {
    requestId: input.requestId,
    ok: true,
    result: {
      command: "keypress",
      browserId: input.target.browserId,
      key: input.text,
      ...(input.ref ? { ref: input.ref } : {}),
      effect: "no key types this character, so it was put in as text",
    },
  };
}

const SELECT_LIST_KEYS =
  /^(?:.+\+)?(?:Arrow(?:Up|Down|Left|Right)|Up|Down|Left|Right|Enter|Return|NumpadEnter|Space| )$/;

/** Delta 190: whether the key would open a select's own list, a window on the owner's screen. */
async function opensSelectList(
  page: ScriptPage,
  elementExpression: string,
  key: string,
): Promise<boolean> {
  if (!SELECT_LIST_KEYS.test(key)) return false;
  const answer = await page.executeJavaScript(String.raw`(() => {
    let element = ${elementExpression};
    while (element && element.tagName === 'IFRAME' && element.contentDocument) element = element.contentDocument.activeElement;
    return element && element.tagName === 'SELECT' && !element.multiple && element.size <= 1 ? 'opens-list' : '';
  })()`);
  return answer === "opens-list";
}

function selectKeyFailure(requestId: string, key: string, ref?: string): FailurePayload {
  return fail(
    requestId,
    "browser_denied",
    `${key} on a select opens its list on the owner's screen, so it was not pressed. Choose the option with browser_select${ref ? ` (ref ${ref})` : ""}.`,
  );
}

async function executeNavigate(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  url: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (!isAllowedPageUrl(url)) {
    return fail(
      requestId,
      "browser_denied",
      "Browser navigation only supports http and https URLs.",
    );
  }
  const contents = target.contents;
  const restart = await restartStuckPage(target);
  snapshotEngine.clearBrowser(browserId);
  // Delta 123: the navigate follows its own main-frame commit (requested-navigation.ts).
  const outcome = await runRequestedNavigation({
    contents,
    url,
    load: () => contents.loadURL(url),
    limits: {
      pageMs: BROWSER_NAVIGATION_PAGE_LIMIT_MS,
      commitMs: BROWSER_NAVIGATION_COMMIT_LIMIT_MS,
    },
    log: (stage, fields) =>
      contents.logBrowserStage?.("browser-nav", stage, {
        browserId: target.browserId,
        requestId,
        ...fields,
      }),
  });
  const { sharedWith } = restart;
  if (sharedWith && !outcome.commit && !(await pageAnswers(contents))) {
    return sharedProcessFailure(requestId, target.browserId, sharedWith);
  }
  if (outcome.kind === "unanswered") {
    return unansweredNavigation(requestId, target, url, outcome.waitedMs);
  }
  if (outcome.kind === "committed" || outcome.kind === "loaded") {
    return arrivedNavigation({
      requestId,
      target,
      url: outcome.commit?.url || url,
      commit: outcome.commit,
      waiting: outcome.kind === "committed" && outcome.waiting === true,
      restart,
    });
  }
  if (outcome.kind === "superseded" && outcome.commit && !contents.isDestroyed()) {
    // A redirect or a script navigation that took over: report the page the tab holds now.
    const current = contents.getURL() || outcome.commit.url;
    return {
      requestId,
      ok: true,
      result: {
        command: "navigate",
        browserId: target.browserId,
        url: current,
        ...(current === outcome.commit.url ? navigationStatusFields(outcome.commit) : {}),
      },
    };
  }
  return navigationFailure(requestId, url, contents, navigationError(outcome, url), outcome.commit);
}

function navigationError(
  outcome: Extract<RequestedNavigationOutcome, { kind: "failed" | "superseded" }>,
  url: string,
): unknown {
  if (outcome.kind === "failed" && outcome.netError && outcome.netError.code !== ERR_ABORTED) {
    const { code, description } = outcome.netError;
    return new Error(`${description || "net error"} (${code}) loading '${url}'`);
  }
  return outcome.error ?? new Error("ERR_ABORTED (-3)");
}

async function arrivedNavigation(input: {
  requestId: string;
  target: ResolvedTabTarget;
  url: string;
  commit: MainFrameCommit | null;
  /** The document still waits for a file of its own. */
  waiting: boolean;
  restart: StuckPageOutcome;
}): Promise<AutomationCommandPayload> {
  const { requestId, target, url, commit, waiting, restart } = input;
  if (waiting && !(await pageAnswers(target.contents))) {
    return busyPageFailure(requestId, target.browserId, url);
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "navigate",
      browserId: target.browserId,
      url,
      ...navigationStatusFields(commit),
      ...(waiting ? { stillLoading: await readStillLoading(target.contents) } : {}),
      ...(restart.restarted ? { restarted: true } : {}),
    },
  };
}

async function executeNavigationAction(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  action: "back" | "forward" | "reload",
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (action === "back" && !target.contents.canGoBack()) {
    return fail(requestId, "browser_denied", "There is nothing to go back to.");
  }
  if (action === "forward" && !target.contents.canGoForward()) {
    return fail(requestId, "browser_denied", "There is nothing to go forward to.");
  }
  const restart = await restartStuckPage(target);
  snapshotEngine.clearBrowser(browserId);
  const commits = watchMainFrameCommits(target.contents);
  const startedAt = Date.now();
  let commit: MainFrameCommit | null;
  try {
    if (action === "back") {
      target.contents.goBack();
    } else if (action === "forward") {
      target.contents.goForward();
    } else {
      target.contents.reload();
    }
    // A busy page takes the navigation only when its script ends.
    if (restart.sharedWith && !(await pageAnswers(target.contents, STUCK_PAGE_WAIT_MS))) {
      return sharedProcessFailure(requestId, target.browserId, restart.sharedWith);
    }
    const waitedMs = Date.now() - startedAt;
    commit = await waitForMainFrameCommit(
      target.contents,
      commits,
      Math.max(BROWSER_NAVIGATION_COMMIT_LIMIT_MS - waitedMs, PAGE_ANSWER_MIN_MS),
    );
  } finally {
    commits.stop();
  }
  if (!commit && target.contents.getLoadingInfo?.()?.pendingUrl !== undefined) {
    const { pendingUrl } = target.contents.getLoadingInfo()!;
    return unansweredNavigation(
      requestId,
      target,
      pendingUrl ?? "",
      BROWSER_NAVIGATION_COMMIT_LIMIT_MS,
    );
  }
  const answerBy = startedAt + BROWSER_NAVIGATION_PAGE_LIMIT_MS;
  if (commit && !(await pageAnswers(target.contents, answerBy - Date.now()))) {
    return busyPageFailure(requestId, target.browserId, commit.url);
  }
  return {
    requestId,
    ok: true,
    result: {
      command: action,
      browserId: target.browserId,
      ...(commit ? { url: commit.url, ...navigationStatusFields(commit) } : {}),
      ...(restart.restarted ? { restarted: true } : {}),
    },
  };
}

interface StuckPageOutcome {
  /** The page's process was ended, so that it can load again. */
  restarted: boolean;
  /** What else runs in the process, which was therefore left alone: the page may still come back. */
  sharedWith?: string;
}

/**
 * Delta 190: a page whose script never ends takes no navigation: the reload said "complete" and the
 * tab stayed dead. Its process is ended first, unless another page lives in it. Then the navigation
 * is sent as usual, since a page that is only busy takes it once its script ends.
 */
async function restartStuckPage(target: ResolvedTabTarget): Promise<StuckPageOutcome> {
  const outcome = await target.contents.restartIfStuck?.();
  if (outcome?.kind === "shared") return { restarted: false, sharedWith: outcome.with };
  return { restarted: outcome?.kind === "restarted" };
}

/** With the check before it and the page's own load behind it, inside the command's limit. */
const STUCK_PAGE_WAIT_MS = 11_000;

function sharedProcessFailure(
  requestId: string,
  browserId: string,
  sharedWith: string,
): FailurePayload {
  return fail(
    requestId,
    "browser_timeout",
    `The page in tab ${browserId} does not answer: its script has not ended, so the tab cannot load anything. Its process also runs ${sharedWith}, so it was not ended and nothing is lost there. Close this tab with browser_close_tab and open the address in a new one.`,
  );
}

const PAGE_ANSWER_MIN_MS = 3_000;

function pageAnswers(contents: TabContents, timeoutMs = 0): Promise<boolean> {
  return contents.answers?.(Math.max(timeoutMs, PAGE_ANSWER_MIN_MS)) ?? Promise.resolve(true);
}

function busyPageFailure(requestId: string, browserId: string, url: string): FailurePayload {
  return fail(
    requestId,
    "browser_timeout",
    `${url} loaded in tab ${browserId}, but the page does not answer: its script has been busy since. Wait and take a browser_snapshot, or call browser_reload, which ends the page's process and loads it again.`,
    true,
  );
}

function unansweredNavigation(
  requestId: string,
  target: ResolvedTabTarget,
  url: string,
  waitedMs: number,
): FailurePayload {
  const current = target.contents.isDestroyed() ? "" : target.contents.getURL();
  const where = current ? ` The tab still shows ${current}.` : "";
  return fail(
    requestId,
    "browser_timeout",
    `No page came from ${url} within ${waitedMs / 1000}s; the tab is still loading it.${where} Wait for it with browser_wait load "load", or try another URL.`,
    true,
  );
}

const PENDING_FILES_ANSWER_MS = 1_000;

/** Delta 190: what a document that is still loading waits for; empty when the page cannot tell. */
async function readStillLoading(contents: TabContents): Promise<string[]> {
  try {
    const asked = await pollBeforeDeadline(
      contents.executeJavaScript(PENDING_FILES_SCRIPT),
      Date.now() + PENDING_FILES_ANSWER_MS,
    );
    return asked.kind === "value" ? readPendingFiles(asked.value) : [];
  } catch {
    return [];
  }
}

interface MainFrameCommit {
  url: string;
  response?: MainFrameNavigationResponse;
}

interface MainFrameCommitWatch {
  latest(): MainFrameCommit | null;
  /** The net error of a navigation that ended on the browser's error page. */
  failure(): string | null;
  stop(): void;
}

// Electron reports the response code of the main-frame commit only on did-navigate, so the
// listener goes up before the navigation starts. Same-document moves never commit here.
function watchMainFrameCommits(contents: TabContents): MainFrameCommitWatch {
  let latest: MainFrameCommit | null = null;
  const unsubscribe = contents.onMainFrameNavigated?.((url, response) => {
    latest = { url, ...(response ? { response } : {}) };
  });
  let failure: string | null = null;
  const unsubscribeFailed = contents.onMainFrameLoadFailed?.((_url, code, description) => {
    // Chromium also reports an abort for a download, a 204, and a load a new navigation replaced.
    if (code !== ERR_ABORTED) failure = description || `net error ${code}`;
  });
  return {
    latest: () => latest,
    failure: () => failure,
    stop: () => {
      unsubscribe?.();
      unsubscribeFailed?.();
    },
  };
}

/** Delta 176: follows a cross-document navigation that has started, for at most `waitMs`. */
async function followNavigation(
  contents: TabContents,
  commits: MainFrameCommitWatch,
  waitMs: number,
): Promise<NavigationEnd> {
  const deadline = Date.now() + waitMs;
  let stoppedBefore = false;
  for (;;) {
    await delay(WAIT_POLL_INTERVAL_MS);
    if (commits.latest() || contents.isDestroyed()) return { kind: "committed" };
    const loading = contents.isLoading();
    // Seen twice: a navigation that replaces this one stops the tab for a moment.
    if (!loading && stoppedBefore) {
      const reason = commits.failure();
      return reason === null ? { kind: "no-page" } : { kind: "failed", reason };
    }
    if (loading && Date.now() >= deadline) return { kind: "pending", waitedMs: waitMs };
    stoppedBefore = !loading;
  }
}

// A history move or reload returns once its document commits; it does not wait for the load,
// as before. A navigation that ends without a commit (same-document, failed, or a download)
// stops loading, which ends the wait without a status.
async function waitForMainFrameCommit(
  contents: TabContents,
  commits: MainFrameCommitWatch,
  waitMs = BROWSER_NAVIGATION_COMMIT_LIMIT_MS,
): Promise<MainFrameCommit | null> {
  const deadline = Date.now() + waitMs;
  do {
    if (commits.latest()) {
      break;
    }
    await delay(WAIT_POLL_INTERVAL_MS);
  } while (
    !commits.latest() &&
    !contents.isDestroyed() &&
    contents.isLoading() &&
    Date.now() < deadline
  );
  return commits.latest();
}

function navigationStatusFields(commit: MainFrameCommit | null): {
  httpStatus?: number;
  httpStatusText?: string;
} {
  if (!commit?.response) {
    return {};
  }
  return {
    httpStatus: commit.response.httpStatus,
    ...(commit.response.httpStatusText ? { httpStatusText: commit.response.httpStatusText } : {}),
  };
}

async function executeScreenshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  fullPage: boolean,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  if (fullPage) {
    return executeFullPageScreenshot(requestId, workspaceId, browserId, registry);
  }

  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  let image: TabImage;
  try {
    image = await capturePaintedViewport(target.contents);
  } catch (error) {
    return pictureFailure(requestId, error);
  }
  return pictureResult(requestId, target.browserId, {
    size: image.getSize(),
    png: image.toPNG(),
  });
}

/** Why there is no picture, for the failures a capture knows; others are thrown on. */
function pictureFailure(requestId: string, error: unknown): FailurePayload {
  if (isScreenshotNoFrameError(error)) {
    return screenshotNoFrameFailure(requestId, error);
  }
  if (error instanceof ScreenshotCaptureTimeoutError) {
    return fail(requestId, "browser_timeout", error.message, true);
  }
  if (error instanceof TabPartlyDrawnError) {
    return fail(requestId, "screenshot_no_frame", error.message, true);
  }
  if (error instanceof FullPageCaptureUnsupportedError) {
    return fail(requestId, "browser_unsupported", error.message);
  }
  throw error;
}

function pictureResult(
  requestId: string,
  browserId: string,
  picture: {
    size: { width: number; height: number };
    png: Uint8Array;
    pageCut?: TabFullPageCapture["pageCut"];
  },
): AutomationCommandPayload {
  const { size, png, pageCut } = picture;
  if (png.length === 0) {
    return fail(requestId, "browser_unsupported", "browser_screenshot returned no data");
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "screenshot",
      browserId,
      mimeType: "image/png",
      dataBase64: Buffer.from(png).toString("base64"),
      width: size.width,
      height: size.height,
      ...(pageCut ? { pageCut } : {}),
    },
  };
}

// The element's box in the top document's viewport, after scrolling it into
// view. Boxes inside same-origin iframes add each frame's content-box offset.
function elementViewportRectScript(elementExpression: string): string {
  return String.raw`(() => {
    const element = ${elementExpression};
    if (!element) return { staleRef: true };
    element.scrollIntoView({ block: 'center', inline: 'center' });
    let { left, top, width, height } = element.getBoundingClientRect();
    let view = element.ownerDocument.defaultView;
    while (view && view !== window && view.frameElement) {
      const frame = view.frameElement;
      const frameRect = frame.getBoundingClientRect();
      left += frameRect.left + frame.clientLeft;
      top += frameRect.top + frame.clientTop;
      view = frame.ownerDocument.defaultView;
    }
    return { left, top, width, height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight };
  })()`;
}

interface ElementViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

function readElementViewportRect(value: unknown): ElementViewportRect | "stale_ref" | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.staleRef === true) {
    return "stale_ref";
  }
  const keys = ["left", "top", "width", "height", "viewportWidth", "viewportHeight"] as const;
  if (!keys.every((key) => typeof record[key] === "number" && Number.isFinite(record[key]))) {
    return null;
  }
  return record as unknown as ElementViewportRect;
}

/** Clips the element box to the viewport, in whole CSS pixels; null when nothing is visible. */
export function clipElementRectToViewport(
  rect: ElementViewportRect,
): { x: number; y: number; width: number; height: number } | null {
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(rect.viewportWidth, Math.ceil(rect.left + rect.width));
  const bottom = Math.min(rect.viewportHeight, Math.ceil(rect.top + rect.height));
  if (right - left < 1 || bottom - top < 1) {
    return null;
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

async function executeElementScreenshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const refTarget = resolveRef(target, ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, ref);
  }
  if (refTarget.frame) {
    return frameRefUnsupported(requestId, "browser_screenshot with ref", ref);
  }
  const { elementExpression } = refTarget;
  const rect = readElementViewportRect(
    await target.contents.executeJavaScript(elementViewportRectScript(elementExpression)),
  );
  if (rect === "stale_ref") {
    return staleRefFailure(requestId, ref);
  }
  const clip = rect ? clipElementRectToViewport(rect) : null;
  if (!clip) {
    return fail(
      requestId,
      "browser_unknown_error",
      `Browser element ${ref} has no visible area to capture (hidden, zero-sized, or outside the viewport).`,
    );
  }
  let image: TabImage;
  try {
    image = await runPaintedPixelCapture(target.contents, (signal, viewport) => {
      const zoom = viewport?.zoom ?? 1;
      const area = {
        x: Math.round(clip.x * zoom),
        y: Math.round(clip.y * zoom),
        width: Math.round(clip.width * zoom),
        height: Math.round(clip.height * zoom),
      };
      return captureWhole(
        () => target.contents.capturePage({ stayHidden: false, rect: area }),
        area,
        viewport,
        signal,
      );
    });
  } catch (error) {
    return pictureFailure(requestId, error);
  }
  return pictureResult(requestId, target.browserId, {
    size: image.getSize(),
    png: image.toPNG(),
  });
}

interface CdpRuntimeEvaluateResult {
  result?: {
    objectId?: string;
    subtype?: string;
  };
}

interface CdpDescribeNodeResult {
  node?: {
    backendNodeId?: number;
    nodeId?: number;
    nodeName?: string;
  };
}

async function executeFullPageScreenshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  const captureFullPage = target.contents.captureFullPage?.bind(target.contents);
  if (!captureFullPage) {
    return fail(requestId, "browser_unsupported", "browser_screenshot fullPage requires CDP");
  }
  let capture: TabFullPageCapture;
  try {
    capture = await runPaintedPixelCapture(
      target.contents,
      (signal) => captureFullPage({ signal, budgetMs: BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS }),
      {
        timeoutMs: BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS,
        createTimeoutError: () => new ScreenshotCaptureTimeoutError(),
        waitForCaptureAfterTimeout: true,
      },
    );
  } catch (error) {
    return pictureFailure(requestId, error);
  }
  return pictureResult(requestId, target.browserId, {
    size: capture.image.getSize(),
    png: await capture.encodePng(),
    ...(capture.pageCut ? { pageCut: capture.pageCut } : {}),
  });
}

function isAllowedPageUrl(value: string): boolean {
  try {
    return ALLOWED_PAGE_URL_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

async function executeUpload(
  requestId: string,
  cwd: string | undefined,
  workspaceId: string | undefined,
  browserId: string,
  input: { ref: string; filePaths: string[] },
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget({ requestId, workspaceId, browserId, registry });
  if ("ok" in target) {
    return target;
  }
  if (!target.contents.sendDebugCommand) {
    return fail(requestId, "browser_unsupported", "browser_upload requires CDP");
  }
  const refTarget = resolveRef(target, input.ref, snapshotEngine);
  if (!refTarget) {
    return staleRefFailure(requestId, input.ref);
  }
  if (refTarget.frame) {
    return frameRefUnsupported(requestId, "browser_upload", input.ref);
  }
  const expression = refTarget.elementExpression;
  const evaluated = (await target.contents.sendDebugCommand("Runtime.evaluate", {
    expression: fileInputTargetExpression(expression),
    objectGroup: "paseo-browser-automation",
    returnByValue: false,
  })) as CdpRuntimeEvaluateResult;
  const objectId = evaluated.result?.objectId;
  if (!objectId || evaluated.result?.subtype === "null") {
    return staleRefFailure(requestId, input.ref);
  }
  const described = (await target.contents.sendDebugCommand("DOM.describeNode", {
    objectId,
  })) as CdpDescribeNodeResult;
  const backendNodeId = described.node?.backendNodeId;
  if (typeof backendNodeId !== "number" || backendNodeId <= 0) {
    return staleRefFailure(requestId, input.ref);
  }
  const workspaceRoot = resolveUploadWorkspaceRoot(cwd);
  if (!workspaceRoot) {
    return fail(requestId, "browser_unsupported", "browser_upload requires request cwd");
  }
  const files = await resolveWorkspaceFilePaths(input.filePaths, workspaceRoot);
  if ("refused" in files) {
    return fail(requestId, "browser_unsupported", files.refused);
  }
  const { filePaths } = files;

  try {
    await target.contents.sendDebugCommand("DOM.setFileInputFiles", {
      backendNodeId,
      files: filePaths,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("not a file input")) {
      throw error;
    }
    const refused = await uploadThroughChooser(requestId, target.contents, refTarget, {
      ref: input.ref,
      filePaths,
    });
    if (refused) return refused;
  }
  return {
    requestId,
    ok: true,
    result: {
      command: "upload",
      browserId: target.browserId,
      ref: input.ref,
      filePaths,
    },
  };
}

/** Delta 187: an upload button without a file input of its own is pressed and its chooser answered. */
async function uploadThroughChooser(
  requestId: string,
  contents: TabContents,
  refTarget: BrowserRefTarget,
  input: { ref: string; filePaths: string[] },
): Promise<FailurePayload | null> {
  const notAnUpload = `Browser element ${input.ref} is not a file input and neither labels nor contains exactly one`;
  if (!contents.chooseFiles) {
    return fail(requestId, "browser_unsupported", `${notAnUpload}.`);
  }
  const actionable = await readyForPress({ contents, refTarget });
  if (!actionable.ok) return actionabilityFailure(requestId, input.ref, actionable);
  // This press is meant to open the chooser.
  await endPickerGuard(refTarget.page);
  const choice = await contents.chooseFiles(input.filePaths, async () => {
    const clicked = await clickElement({
      contents,
      refTarget,
      target: actionable.target,
      options: {},
    });
    return clicked.dispatched;
  });
  if (choice === "chosen") return null;
  return fail(
    requestId,
    "browser_unsupported",
    choice === "single-file-only"
      ? `The file chooser behind ${input.ref} takes one file; no file was chosen.`
      : `${notAnUpload}, and pressing it opened no file chooser. Pass the ref of the upload control's file input, or of the button that opens the chooser.`,
  );
}

function resolveUploadWorkspaceRoot(cwd: string | undefined): string | null {
  return cwd ? resolvePath(cwd) : null;
}

/** Delta 190: by the real path, so a link in the workspace does not carry a file from outside. */
async function resolveWorkspaceFilePaths(
  filePaths: string[],
  workspaceRoot: string,
): Promise<{ filePaths: string[] } | { refused: string }> {
  const outside = "browser_upload only accepts files inside the agent workspace.";
  const root = await realpath(workspaceRoot).catch(() => workspaceRoot);
  const resolved: string[] = [];
  for (const filePath of filePaths) {
    const named = isAbsolute(filePath)
      ? resolvePath(filePath)
      : resolvePath(workspaceRoot, filePath);
    const real = await realpath(named).catch(() => null);
    // Not said of a path outside, which would tell whether that file exists.
    if (!isPathInsideDirectory(real ?? named, real ? root : workspaceRoot))
      return { refused: outside };
    if (!real) return { refused: `browser_upload found no file at ${filePath}.` };
    resolved.push(named);
  }
  return { filePaths: resolved };
}

function isPathInsideDirectory(filePath: string, directory: string): boolean {
  const relativePath = relative(directory, filePath);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseNetworkEntries(value: unknown): BrowserAutomationNetworkLogEntry[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.flatMap((entry): BrowserAutomationNetworkLogEntry[] => {
    if (!entry || typeof entry !== "object") {
      return [];
    }
    const record = entry as Record<string, unknown>;
    const url = readString(record.url);
    const startTime = readNumber(record.startTime);
    const duration = readNumber(record.duration);
    if (!url || startTime === null || duration === null) {
      return [];
    }
    return [
      {
        url,
        ...(readString(record.method) ? { method: readString(record.method) ?? undefined } : {}),
        ...(readNumber(record.status) !== null
          ? { status: readNumber(record.status) ?? undefined }
          : {}),
        ...(readString(record.type) ? { type: readString(record.type) ?? undefined } : {}),
        startTime,
        duration,
        ...(readNumber(record.transferSize) !== null
          ? { transferSize: readNumber(record.transferSize) ?? undefined }
          : {}),
      },
    ];
  });
}

type EvaluateScriptResult =
  | { status: "ok"; resultJson: string; truncated: boolean }
  | { status: "stale_ref" }
  | { status: "error"; message: string };

function readEvaluateScriptResult(value: unknown): EvaluateScriptResult {
  if (!value || typeof value !== "object") {
    return { status: "error", message: "Browser evaluate returned an invalid result." };
  }
  const record = value as Record<string, unknown>;
  if (record.ok === true && typeof record.resultJson === "string") {
    return { status: "ok", resultJson: record.resultJson, truncated: record.truncated === true };
  }
  if (record.staleRef === true) {
    return { status: "stale_ref" };
  }
  if (typeof record.error === "string") {
    return { status: "error", message: record.error };
  }
  return { status: "error", message: "Browser evaluate returned an invalid result." };
}

function capEvaluateResultJson(resultJson: string): { resultJson: string; truncated: boolean } {
  if (resultJson.length <= MAX_EVALUATE_RESULT_JSON_LENGTH) {
    return { resultJson, truncated: false };
  }
  return {
    resultJson: JSON.stringify(resultJson.slice(0, MAX_EVALUATE_RESULT_PREVIEW_LENGTH)),
    truncated: true,
  };
}

// File inputs are usually hidden, so snapshots offer the visible upload button,
// label, or dropzone instead. Follow only unambiguous links to the real input:
// the single file input inside the element, its label's control, or the single
// file input inside that label.
function fileInputTargetExpression(elementExpression: string): string {
  return String.raw`(() => {
    const element = ${elementExpression};
    if (!element) return element;
    const isFileInput = (node) =>
      Boolean(node && node.tagName === 'INPUT' && String(node.type).toLowerCase() === 'file');
    if (isFileInput(element)) return element;
    if (isFileInput(element.control)) return element.control;
    const inside = element.querySelectorAll ? element.querySelectorAll('input[type="file"]') : [];
    if (inside.length === 1) return inside[0];
    // A label's control is its first labelable descendant, which is often the
    // visible "Choose file" button rather than the hidden input beside it.
    const label = element.closest ? element.closest('label') : null;
    if (label && isFileInput(label.control)) return label.control;
    const inLabel = label ? label.querySelectorAll('input[type="file"]') : [];
    return inLabel.length === 1 ? inLabel[0] : element;
  })()`;
}

// loadURL rejects with Chromium's net error; unhandled, it reached the agent
// wrapped in Electron's IPC error text with no hint of where the tab ended up.
function navigationFailure(
  requestId: string,
  url: string,
  contents: TabContents,
  error: unknown,
  commit: MainFrameCommit | null,
): FailurePayload {
  const message = error instanceof Error ? error.message : String(error);
  // Electron leaves the name empty for some aborts (" (-3) loading '…'").
  const netError =
    /\b(ERR_[A-Z_]+) \((-?\d+)\)/.exec(message)?.[1] ??
    (/(^|\s)\(-3\)/.test(message) ? "ERR_ABORTED" : undefined);
  const current = contents.isDestroyed() ? "" : contents.getURL();
  const status = commit?.response ? ` (HTTP ${commit.response.httpStatus})` : "";
  const where = current ? ` The tab is now at ${current}${status}.` : "";
  if (netError === "ERR_ABORTED") {
    return fail(
      requestId,
      "browser_unknown_error",
      `Navigation to ${url} was superseded by a redirect, another navigation, or a download (ERR_ABORTED).${where} Take a new snapshot to see the result.`,
    );
  }
  return fail(
    requestId,
    "browser_unknown_error",
    `Navigation to ${url} failed: ${netError ?? capEvaluateErrorMessage(message)}.${where}`,
  );
}

function evaluateErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return capEvaluateErrorMessage(message);
}

function capEvaluateErrorMessage(message: string): string {
  return message.length <= MAX_EVALUATE_ERROR_MESSAGE_LENGTH
    ? message
    : message.slice(0, MAX_EVALUATE_ERROR_MESSAGE_LENGTH);
}

// A result sent just before the old document unloaded can still arrive after
// the navigation commits; the sync `location.href = x; return 1` case relies on it.
const EVALUATE_NAVIGATION_GRACE_MS = 250;

type EvaluateSettlement =
  | { kind: "value"; value: unknown }
  | { kind: "navigated"; url: string; owner: "page" | "frame" }
  | { kind: "timeout" };

// executeJavaScript never settles when the page navigates away from an async
// function (its execution context is destroyed), which used to hold the call
// until the broker gave up after 15s with no hint that the navigation worked.
async function settleEvaluate(
  contents: TabContents,
  execution: Promise<unknown>,
): Promise<EvaluateSettlement> {
  const cleanups: Array<() => void> = [];
  const timedOut = new Promise<EvaluateSettlement>((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), BROWSER_PAGE_FUNCTION_LIMIT_MS);
    cleanups.push(() => clearTimeout(timer));
  });
  const navigated = new Promise<EvaluateSettlement>((resolve) => {
    const unsubscribe = contents.onMainFrameNavigated?.((url) => {
      const grace = setTimeout(
        () => resolve({ kind: "navigated", url, owner: "page" }),
        EVALUATE_NAVIGATION_GRACE_MS,
      );
      cleanups.push(() => clearTimeout(grace));
    });
    if (unsubscribe) cleanups.push(unsubscribe);
  });
  try {
    return await Promise.race([
      execution.then(
        (value): EvaluateSettlement => ({ kind: "value", value }),
        (error: unknown): EvaluateSettlement => {
          if (!(error instanceof DocumentReplacedError)) throw error;
          return { kind: "navigated", url: error.url, owner: error.owner };
        },
      ),
      timedOut,
      navigated,
    ]);
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}

function evaluateFunctionSyntaxError(functionSource: string): string | null {
  try {
    compileFunction(`return (${functionSource}\n);`);
    return null;
  } catch (error) {
    return `has a syntax error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// Delta 92: readable values where JSON would lose them; plain JSON stays byte-identical.
const EVALUATE_SERIALIZER_SOURCE = serializeEvaluateValue.toString();

// The function is inlined rather than passed to eval: pages whose CSP forbids
// unsafe-eval or that require Trusted Types (Meta, Slack, Stripe) rejected the
// eval, while the script Electron injects is not subject to either. The syntax
// is checked first, because a syntax error in an inlined script only comes back
// as a generic injection failure.
function buildEvaluateScript(
  functionSource: string,
  elementExpression: string | undefined,
): string {
  return String.raw`(async () => {
    const __PASEO_BROWSER_EVALUATE__ = true;
    try {
      const userFunction = (${functionSource}
      );
      if (typeof userFunction !== 'function') {
        throw new Error('browser_evaluate input must evaluate to a function.');
      }
      const args = [];
      ${
        elementExpression
          ? `const element = ${elementExpression};
      if (!element) return { staleRef: true };
      args.push(element);`
          : ""
      }
	      const value = await userFunction(...args);
	      const resultJson = (${EVALUATE_SERIALIZER_SOURCE})(value, ${MAX_EVALUATE_RESULT_JSON_LENGTH});
	      if (resultJson.length <= ${MAX_EVALUATE_RESULT_JSON_LENGTH}) {
	        return { ok: true, resultJson, truncated: false };
	      }
	      return {
	        ok: true,
	        resultJson: JSON.stringify(resultJson.slice(0, ${MAX_EVALUATE_RESULT_PREVIEW_LENGTH})),
	        truncated: true
	      };
	    } catch (error) {
	      return { error: error instanceof Error ? error.message : String(error) };
	    }
	  })()`;
}

/**
 * Delta 190: `caretToEnd` puts the caret behind what a field that was not focused holds, so typed
 * text is appended; a caret the agent placed in a focused field stays.
 */
async function focusAutomationTarget(
  page: ScriptPage,
  elementExpression: string,
  options: { caretToEnd?: boolean } = {},
): Promise<"editable" | "focused" | "stale_ref"> {
  const result = await page.executeJavaScript(String.raw`(() => {
    const element = ${elementExpression};
    if (!element) return { staleRef: true };
    const tagName = element.tagName ? element.tagName.toLowerCase() : '';
    const inputType = tagName === 'input' ? String(element.getAttribute('type') || 'text').toLowerCase() : '';
    const editableInput = tagName === 'textarea' ||
      (tagName === 'input' && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(inputType));
    const editable = editableInput || element.isContentEditable === true;
    const wasFocused = element.getRootNode().activeElement === element && element.ownerDocument.hasFocus();
    if (typeof element.focus === 'function') {
      element.focus({ preventScroll: true });
    }
    if (${options.caretToEnd === true} && editable && !wasFocused) {
      // By the selection itself, which every text field has, also one without setSelectionRange
      // (an e-mail or number field), and which finds the last line of an editor.
      const selection = element.ownerDocument.getSelection();
      if (element.isContentEditable) selection.selectAllChildren(element);
      selection.modify('move', 'forward', 'documentboundary');
    }
    return { editable };
  })()`);
  if (!result || typeof result !== "object") {
    return "stale_ref";
  }
  const record = result as Record<string, unknown>;
  if (record.staleRef === true) {
    return "stale_ref";
  }
  return record.editable === true ? "editable" : "focused";
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const NETWORK_PERFORMANCE_SCRIPT = String.raw`(() => {
  const entries = performance.getEntriesByType('resource')
    .concat(performance.getEntriesByType('navigation'))
    .slice(-200)
    .map((entry) => ({
      url: entry.name,
      method: entry.initiatorType === 'navigation' ? 'GET' : undefined,
      type: entry.initiatorType,
      // 0 means no response was received (DNS/connection failure, blocked, or
      // an opaque cross-origin response); a real code shows 4xx/5xx failures.
      status: typeof entry.responseStatus === 'number' ? entry.responseStatus : undefined,
      startTime: entry.startTime,
      duration: entry.duration,
      transferSize: typeof entry.transferSize === 'number' ? entry.transferSize : undefined,
    }));
  return JSON.stringify(entries);
})()`;

function resolveTabTarget(input: {
  requestId: string;
  workspaceId: string | undefined;
  browserId: string;
  registry: BrowserRegistry;
}): ResolvedTabTarget | FailurePayload {
  const { requestId, workspaceId, browserId, registry } = input;
  if (workspaceId && registry.getBrowserWorkspaceId(browserId) !== workspaceId) {
    return fail(requestId, "browser_tab_not_found", `No browser tab found for ID: ${browserId}`);
  }

  const contents = registry.getTabContents(browserId);
  if (!contents) {
    return fail(requestId, "browser_tab_not_found", `No browser tab found for ID: ${browserId}`);
  }

  if (contents.isDestroyed()) {
    return fail(requestId, "browser_tab_closed", `Browser tab ${browserId} has been closed`);
  }

  return { browserId, contents };
}

function resolveRef(
  target: ResolvedTabTarget,
  ref: string,
  snapshotEngine: BrowserSnapshotEngine,
): BrowserRefTarget | null {
  const resolved = snapshotEngine.resolveRefTarget({
    browserId: target.browserId,
    ref,
    page: target.contents,
  });
  return "ok" in resolved ? null : resolved;
}

function frameRefUnsupported(requestId: string, tool: string, ref: string): FailurePayload {
  return fail(
    requestId,
    "browser_unsupported",
    `${tool} does not reach elements inside a cross-origin iframe (${ref}). Click, fill, type, select, hover, keypress, scroll, evaluate, and read do, and drag does while the owner is not typing in the app; or open the iframe's src in its own tab.`,
  );
}

// Daseo delta 110. Where typed text and keys go. The tab's own input (insertText,
// sendInputEvent) reaches the main frame and every frame in its renderer; a frame in another
// renderer process gets nothing from it, and Electron's insertText while such a frame has focus
// crashed the tab's renderer (measured with Electron 44.10.2: exit code 11). Such a frame gets its
// input through its own DevTools target.
type KeyboardRoute = { kind: "tab" } | { kind: "frame"; frameId: number } | { kind: "unreachable" };

const MAX_FOCUSED_FRAME_DEPTH = 8;

/**
 * `frame` is the ref's frame (null for a main-document ref); undefined follows the page's focus.
 */
async function keyboardRoute(
  contents: TabContents,
  frame: TabFrame | null | undefined,
): Promise<KeyboardRoute> {
  const frames = contents.listFrames?.() ?? [];
  if (!contents.sendFrameInput || !frames.some((candidate) => candidate.outOfProcess)) {
    return { kind: "tab" };
  }
  const locator = new FrameLocator(frames);
  const focusFrame = frame === undefined ? await findFocusedFrame(contents, locator) : frame;
  if (focusFrame === "unreachable") {
    return { kind: "unreachable" };
  }
  const known = focusFrame ? locator.get(focusFrame.id) : null;
  if (focusFrame && !known) {
    return { kind: "unreachable" };
  }
  const root = known ? locator.inputRootOf(known) : null;
  return root ? { kind: "frame", frameId: root.id } : { kind: "tab" };
}

/**
 * The cross-origin frame that holds keyboard focus, innermost first found by following focus
 * down from the main frame; null when focus is in reach of the main frame's script.
 */
async function findFocusedFrame(
  contents: TabContents,
  locator: FrameLocator,
): Promise<TabFrame | null | "unreachable"> {
  let focusFrame: TabFrame | null = null;
  for (let depth = 0; depth < MAX_FOCUSED_FRAME_DEPTH; depth += 1) {
    const raw = focusFrame
      ? await runFrameScript(focusFrame, FOCUSED_FRAME_SCRIPT)
      : await contents.executeJavaScript(FOCUSED_FRAME_SCRIPT);
    if (!Array.isArray(raw)) break;
    const next = await locator.byPath(raw as number[]);
    if (!next) return "unreachable";
    focusFrame = next;
  }
  return focusFrame;
}

async function sendTextAlong(
  contents: TabContents,
  route: Exclude<KeyboardRoute, { kind: "unreachable" }>,
  text: string,
): Promise<void> {
  if (route.kind === "frame" && contents.sendFrameInput) {
    await contents.sendFrameInput(route.frameId, { kind: "text", text });
    return;
  }
  await contents.insertText(text);
}

async function sendKeysAlong(
  contents: TabContents,
  route: Exclude<KeyboardRoute, { kind: "unreachable" }>,
  text: string,
): Promise<void> {
  for (const character of text) {
    await sendKeyAlong(contents, route, character === "\n" ? "Enter" : character);
  }
}

async function sendKeyAlong(
  contents: TabContents,
  route: Exclude<KeyboardRoute, { kind: "unreachable" }>,
  key: string,
): Promise<void> {
  if (route.kind === "frame" && contents.sendFrameInput) {
    await contents.sendFrameInput(route.frameId, { kind: "key", key });
    return;
  }
  dispatchTrustedKey((event) => contents.sendInputEvent(event), key);
}

function unreachableFocusFailure(requestId: string, tool: string): FailurePayload {
  return fail(
    requestId,
    "browser_unsupported",
    `${tool}: keyboard focus is inside a cross-origin iframe Daseo could not reach. Take a snapshot and pass the field's ref.`,
  );
}
