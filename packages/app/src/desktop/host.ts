import { Platform } from "react-native";
import { getElectronHost } from "@/desktop/electron/host";
import type { BrowserKeyboardPolicy } from "@/desktop/browser/shortcuts";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;

export type DesktopNotificationPermission = "granted" | "denied" | "default";

export interface DesktopDialogAskOptions {
  title?: string;
  okLabel?: string;
  cancelLabel?: string;
  kind?: "info" | "warning" | "error";
}

export interface DesktopDialogOpenOptions {
  title?: string;
  defaultPath?: string;
  directory?: boolean;
  createDirectory?: boolean;
  multiple?: boolean;
  filters?: Array<{
    name: string;
    extensions: string[];
  }>;
}

export interface DesktopDialogAskWithCheckboxOptions extends DesktopDialogAskOptions {
  checkboxLabel: string;
  checkboxChecked?: boolean;
}

export interface DesktopDialogAskWithCheckboxResult {
  confirmed: boolean;
  dontAskAgain: boolean;
}

export interface DesktopDialogBridge {
  ask?: (message: string, options?: DesktopDialogAskOptions) => Promise<boolean>;
  askWithCheckbox?: (
    message: string,
    options: DesktopDialogAskWithCheckboxOptions,
  ) => Promise<DesktopDialogAskWithCheckboxResult>;
  open?: (options?: DesktopDialogOpenOptions) => Promise<string | string[] | null>;
}

export interface DesktopNotificationBridge {
  isSupported?: () => Promise<boolean>;
  sendNotification?: (
    payload: string | { title: string; body?: string; data?: Record<string, unknown> },
  ) => Promise<boolean>;
}

export interface DesktopOpenerBridge {
  openUrl?: (url: string) => Promise<void>;
  /**
   * Daseo delta 56: folders, pages, and documents open in Finder or their Mac app. `reveal`
   * (a link with a line reference) selects an existing file in Finder instead of opening it.
   */
  openLocalPath?: (
    filePath: string,
    options?: { reveal?: boolean },
  ) => Promise<"opened" | "revealed" | "not-handled">;
}

export interface DesktopEditorTargetDescriptor {
  id: string;
  label: string;
  kind: "editor" | "file-manager";
  icon: { kind: "image"; dataUrl: string } | { kind: "symbol"; name: "folder" | "terminal" };
}

export interface DesktopEditorOpenTargetInput {
  editorId: string;
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
}

export interface DesktopEditorBridge {
  listTargets?: () => Promise<DesktopEditorTargetDescriptor[]>;
  openTarget?: (input: DesktopEditorOpenTargetInput) => Promise<void>;
}

export interface DesktopWebUtilsBridge {
  getPathForFile?: (file: File) => string;
}

export interface DesktopMenuBridge {
  showContextMenu?: (input?: { kind?: "terminal"; hasSelection?: boolean }) => Promise<void>;
  setCapturingShortcut?: (capturing: boolean) => Promise<void>;
}

export interface DesktopWindowControlsOverlayUpdate {
  height?: number;
  backgroundColor?: string;
  foregroundColor?: string;
  trafficLightOffsetY?: number;
}

export interface DesktopWindowBridge {
  label?: string;
  toggleMaximize?: () => Promise<void>;
  setFullscreen?: (fullscreen: boolean) => Promise<void>;
  isFullscreen?: () => Promise<boolean>;
  updateWindowControls?: (update: DesktopWindowControlsOverlayUpdate) => Promise<void>;
  onResized?: <TEvent = unknown>(
    handler: (event: TEvent) => void,
  ) => Promise<() => void> | (() => void);
  setBadgeCount?: (count?: number) => Promise<void>;
  onDragDropEvent?: <TEvent = unknown>(
    handler: (event: TEvent) => void,
  ) => Promise<() => void> | (() => void);
}

export interface DesktopWindowModuleBridge {
  openNew?: (options?: { pendingOpenProjectPath?: string | null }) => Promise<void>;
  getCurrentWindow?: () => DesktopWindowBridge;
}

export interface DesktopEventsBridge {
  on?: (event: string, handler: (payload: unknown) => void) => Promise<() => void> | (() => void);
}

export interface DesktopAgentNavigationBridge {
  ready?: () => Promise<{ serverId: string; agentId: string } | null>;
}

export type DesktopBrowserShortcutEvent =
  | { browserId?: string; action: "focus-url" }
  | { browserId: string; action: "new-tab" };

export interface DesktopBrowserNewTabRequestEvent {
  sourceBrowserId: string;
  url: string;
  /** The workspace of the page that opened the tab. */
  workspaceId?: string;
  /** Delta 187: an agent's input made the page open it; it opens in the background. */
  byAgent?: boolean;
  /** Delta 190: the id the new tab gets, which the agent's click has already reported. */
  newBrowserId?: string;
}

export interface DesktopAttachedBrowserRegistration {
  browserId: string;
  workspaceId: string;
  webContentsId: number;
  /** Delta 123: the URL the tab was opened with; main reports it until the first commit. */
  requestedUrl?: string;
}

export interface DesktopBrowserPopupTarget {
  browserId: string;
  rootBrowserId: string;
  openerBrowserId: string;
  workspaceId: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  isVisible: boolean;
  disposition: "default" | "foreground-tab" | "background-tab" | "new-window" | "other";
  createdAt: number;
}

export interface DesktopBrowserPopupTargetsSnapshot {
  revision: number;
  rootBrowserId: string;
  workspaceId: string;
  hostWebContentsId: number;
  targets: DesktopBrowserPopupTarget[];
  reason: "bound" | "created" | "updated" | "focused" | "presentation" | "closed";
  activationBrowserId?: string;
  focusedBrowserId?: string;
}

export interface DesktopBrowserPopupPresentation {
  rootBrowserId: string;
  popupBrowserId: string | null;
  visible: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  focus?: boolean;
}

/** Delta 93: a confirm, prompt, or alert a tab's page holds open, shown in that tab's pane. */
export interface DesktopBrowserPageDialog {
  id: string;
  type: "alert" | "confirm" | "prompt";
  message: string;
  defaultValue?: string;
  /** URL of the frame that opened it. */
  url?: string;
  openedAt: number;
  /** "agent": an agent may answer it too, and it is dismissed at `expiresAt`. */
  holder: "agent" | "person";
  expiresAt?: number;
}

export interface DesktopBrowserPageDialogEvent {
  browserId: string;
  /** For a popup, the tab whose pane shows its dialog (delta 127). */
  rootBrowserId?: string;
  dialog: DesktopBrowserPageDialog | null;
  dialogId?: string;
}

/**
 * Delta 102: a passkey sign-in the person started on a site with two or more stored accounts,
 * waiting in that tab's pane for the person to pick one.
 */
export interface DesktopBrowserPasskeyChoice {
  id: string;
  rpId: string;
  accounts: Array<{ credentialId: string; userName?: string; userDisplayName?: string }>;
  since: number;
  /** When the waiting request is cancelled unanswered (epoch ms). */
  expiresAt?: number;
}

export interface DesktopBrowserPasskeyChoiceEvent {
  browserId: string;
  choice: DesktopBrowserPasskeyChoice | null;
  choiceId?: string;
}

export interface DesktopBrowserAutoCloseCheck {
  mode: "off" | "rehearse" | "on";
  afterHours: number;
  /** Per browser what keeps it, null for nothing; `edited-by-agent` keeps only some (delta 175). */
  blockers: Record<string, string | null>;
  /** E2E seam: how often to sweep, when main was started with a test override. */
  sweepIntervalMs?: number;
  /** E2E seam: the archived-creator grace, when main was started with a test override. */
  archivedGraceMs?: number;
}

export interface DesktopBrowserAutoCloseLogEntry {
  action: "would-close" | "closed";
  browserId: string;
  workspaceId: string;
  reason: "creator-archived" | "creator-idle";
  creatorAgentId: string;
  idleHours: number;
  host: string;
}

export interface DesktopBrowserBridge {
  setShortcutPolicy?: (input: BrowserKeyboardPolicy) => Promise<void>;
  readonly profilePartition?: string;
  registerAttachedBrowser?: (input: DesktopAttachedBrowserRegistration) => Promise<void>;
  unregisterWorkspaceBrowser?: (browserId: string) => Promise<void>;
  setWorkspaceActiveBrowser?: (input: {
    workspaceId: string;
    browserId: string | null;
    isForeground?: boolean;
  }) => Promise<void>;
  /** Delta 33: a pane started or stopped presenting this browser; main keeps a presented tab awake. */
  setBrowserPresented?: (input: { browserId: string; presented: boolean }) => Promise<void>;
  /**
   * Delta 98: whether agent-tab auto-close is off, rehearsing, or on, its idle hours, and what live
   * state keeps each of these browsers open (null: nothing). Null for input main rejects.
   */
  autoCloseCheck?: (browserIds: string[]) => Promise<DesktopBrowserAutoCloseCheck | null>;
  /** Delta 98: writes the sweep's would-close and closed lines to the Mac app log. */
  recordAutoClose?: (entries: DesktopBrowserAutoCloseLogEntry[]) => Promise<void>;
  /**
   * Delta 160: how many agent-opened tabs one workspace may hold open at once (desktop setting
   * `browser.maxAgentTabsPerWorkspace`). Null when main cannot read its settings.
   */
  agentTabLimit?: () => Promise<number | null>;
  /**
   * Delta 137: these workspaces were archived; main discards their tabs at once (kept in the
   * workspace, reloaded when used again) and resolves with how many it discarded.
   */
  discardArchivedWorkspaceTabs?: (workspaceIds: string[]) => Promise<number>;
  listPopupTargets?: (rootBrowserId: string) => Promise<DesktopBrowserPopupTargetsSnapshot | null>;
  presentPopupTarget?: (input: DesktopBrowserPopupPresentation) => Promise<boolean>;
  /** Resolves true once the popup is destroyed (delta 127); `by` names who closed it in main.log. */
  closePopupTarget?: (input: {
    browserId: string;
    workspaceId: string;
    by?: "agent" | "person";
  }) => Promise<boolean>;
  resizePopupTarget?: (input: {
    browserId: string;
    workspaceId: string;
    width: number;
    height: number;
  }) => Promise<{ width: number; height: number } | null>;
  /**
   * Delta 182: waits until the tab's page has the size its webview was given, also while the window
   * is hidden; "unknown" when the page cannot tell.
   */
  settleTabSize?: (input: {
    browserId: string;
    width: number;
    height: number;
  }) => Promise<"applied" | "not-applied" | "unknown">;
  popupTargetAction?: (input: {
    browserId: string;
    action: "back" | "forward" | "reload" | "stop" | "navigate";
    url?: string;
  }) => Promise<boolean>;
  focus?: (browserId: string) => Promise<boolean>;
  /** Delta 187: the page's half of a press guard answers main (automation/press-guard.ts). */
  answerPressGuard?: (reply: { token: string; answer?: unknown; ended?: unknown }) => void;
  openDevTools?: (browserId: string) => Promise<unknown>;
  clearProfile?: (legacyBrowserIds: string[]) => Promise<void>;
  executeAutomationCommand?: (
    request: BrowserAutomationExecuteRequest,
  ) => Promise<BrowserAutomationExecuteResponse["payload"]>;
  /** Answers at once unless the app's main process is blocked (delta 92). */
  ping?: () => Promise<unknown>;
  /**
   * Delta 93: this window's panes can show page dialogs. Returns the dialogs its tabs hold now;
   * later changes arrive as the `browser-page-dialog` event.
   */
  watchPageDialogs?: () => Promise<DesktopBrowserPageDialogEvent[]>;
  /** Delta 93: a person answered a tab's page dialog in its pane. */
  answerPageDialog?: (input: {
    browserId: string;
    dialogId: string;
    accept: boolean;
    promptText?: string;
    /** Dismiss it so the person's navigation can run (delta 127). */
    forNavigation?: boolean;
  }) => Promise<boolean>;
  /**
   * Delta 102: this window's panes can show passkey account choices. Returns the ones its tabs
   * hold now; later changes arrive as the `browser-passkey-choice` event.
   */
  watchPasskeyChoices?: () => Promise<DesktopBrowserPasskeyChoiceEvent[]>;
  /** Delta 102: the person picked an account (`null`: Cancel) in a tab's pane. */
  answerPasskeyChoice?: (input: {
    browserId: string;
    choiceId: string;
    credentialId: string | null;
  }) => Promise<boolean>;
  /** Subscribe to live screencast frames pushed from the Electron main process. */
  onStreamFrame?: (handler: (payload: unknown) => void) => () => void;
  /** Capture a PNG screenshot of the guest viewport cropped to `rect`. */
  captureElement?: (
    browserId: string,
    rect: { x: number; y: number; width: number; height: number },
  ) => Promise<string | null>;
  /** Copy element text and/or an image to the system clipboard from main. */
  copyElement?: (payload: { text?: string; imageDataUrl?: string }) => Promise<boolean>;
}

export interface DesktopInvokeBridge {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export interface DesktopClipboardBridge {
  /** Read the current native clipboard image as a canonical PNG data URL. */
  readImage?: () => Promise<string | null>;
}

export interface DesktopHostBridge {
  platform?: string;
  invoke?: DesktopInvokeBridge["invoke"];
  getPendingOpenProject?: () => Promise<string | null>;
  clipboard?: DesktopClipboardBridge;
  agentNavigation?: DesktopAgentNavigationBridge;
  events?: DesktopEventsBridge;
  window?: DesktopWindowModuleBridge;
  dialog?: DesktopDialogBridge;
  notification?: DesktopNotificationBridge;
  opener?: DesktopOpenerBridge;
  editor?: DesktopEditorBridge;
  webUtils?: DesktopWebUtilsBridge;
  menu?: DesktopMenuBridge;
  browser?: DesktopBrowserBridge;
}

declare global {
  interface Window {
    paseoDesktop?: DesktopHostBridge;
  }
}

export function getDesktopHost(): DesktopHostBridge | null {
  if (Platform.OS !== "web") {
    return null;
  }
  return getElectronHost();
}

export function isElectronRuntime(): boolean {
  return getDesktopHost() !== null;
}

export function isElectronRuntimeMac(): boolean {
  if (!isElectronRuntime()) {
    return false;
  }
  if (typeof navigator === "undefined") {
    return false;
  }
  const hostPlatform = getDesktopHost()?.platform?.toLowerCase();
  if (hostPlatform === "darwin" || hostPlatform === "mac" || hostPlatform === "macos") {
    return true;
  }
  const ua = navigator.userAgent;
  return ua.includes("Mac OS") || ua.includes("Macintosh");
}
