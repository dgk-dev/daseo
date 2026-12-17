process.emitWarning = (() => {}) as typeof process.emitWarning;

import log from "electron-log/main";
import {
  electronLogInitializeOptions,
  forwardAppRendererConsole,
} from "./features/renderer-console-log.js";
log.transports.console.level = "info";
// Delta 65: the preload goes to Daseo's own session only; read when the app is ready.
log.initialize(electronLogInitializeOptions(() => [session.defaultSession]));

import { inheritLoginShellEnv } from "./login-shell-env.js";

import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  app,
  autoUpdater as electronAutoUpdater,
  BaseWindow,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  Menu,
  ipcMain,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  webContents,
  WebContentsView,
  type WebFrameMain,
} from "electron";
import { registerDaemonManager } from "./daemon/daemon-manager.js";
import { parsePassthroughCliArgsFromArgv, runPassthroughCli } from "./daemon/cli/passthrough.js";
import { closeAllTransportSessions } from "./daemon/local-transport.js";
import {
  registerWindowManager,
  getMainWindowChromeOptions,
  getWindowBackgroundColor,
  resolveSystemWindowTheme,
  resolveWindowBounds,
  setupWindowResizeEvents,
  setupWindowStatePersistence,
  setupDefaultContextMenu,
  setupDragDropPrevention,
  buildStandardContextMenuItems,
} from "./window/window-manager.js";
import {
  createLastWindowKeepAlive,
  createRendererCrashRecovery,
  findHiddenMainWindow,
} from "./window/host-keep-alive.js";
import { setupDarwinCompositorWatchdog } from "./window/compositor-watchdog/index.js";
import { registerDialogHandlers } from "./features/dialogs.js";
import {
  registerNotificationHandlers,
  ensureNotificationCenterRegistration,
} from "./features/notifications.js";
import { registerOpenerHandlers } from "./features/opener.js";
import { registerEditorTargetHandlers } from "./features/editor-targets/ipc.js";
import { setupApplicationMenu } from "./features/menu.js";
import { readClipboardImageDataUrl } from "./features/clipboard-image.js";
import {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  decideBrowserWindowOpenRequest,
  getActivePaseoBrowserWebContentsForHostWindow,
  getPaseoBrowserIdForWebContents,
  getPaseoBrowserWebContentsForHostWindow,
  getPaseoBrowserWorkspaceId,
  getPaseoBrowserTargetMetadata,
  getPaseoBrowserWebviewRegistry,
  listRegisteredPaseoBrowserIds,
  isPaseoBrowserWebviewAttach,
  PendingBrowserWindowOpenRequests,
  preparePaseoBrowserWebContents,
  startPaseoBrowserTabDiscarder,
  setPaseoBrowserTabIdleDiscardAfterMinutes,
  registerBrowserWebviewNavigationGuards,
  registerManagedPaseoBrowserTarget,
  unregisterPaseoBrowser,
  unregisterPaseoBrowserFromHost,
  attachedBrowserRegistrationRejection,
  registerAttachedPaseoBrowser,
  setWorkspaceActivePaseoBrowserId,
  unregisterPaseoBrowserHost,
  getPaseoBrowserTabLifecycle,
  setPaseoBrowserContentsPresented,
  setPaseoBrowserPresented,
  getPaseoBrowserCloseBlocks,
  discardPaseoBrowserTabsOfArchivedWorkspace,
  trackPaseoBrowserDownload,
} from "./features/browser-webviews/index.js";
import {
  BROWSER_POPUP_TARGETS_EVENT,
  BrowserPopupTargetManager,
  closeBrowserPopupTargetForRequest,
  type BrowserPopupContentsEvent,
  type BrowserPopupContentsPort,
  type BrowserPopupHostViewPort,
  type BrowserPopupViewPort,
} from "./features/browser-webviews/popup-targets.js";
import {
  applyPaseoBrowserProfileUserAgent,
  chromiumBrandVersionList,
  clearPaseoBrowserProfile,
  getLegacyPaseoBrowserProfileSession,
  PASEO_BROWSER_PROFILE_PARTITION,
  getPaseoBrowserProfileSession,
  getPaseoBrowserProfileSessions,
  installPaseoBrowserClientHints,
  installPaseoBrowserPermissionPolicy,
  listPaseoBrowserProfileGuests,
  readLegacyPaseoBrowserIds,
  rendererAcceptLanguages,
  userAgentDataPlatform,
} from "./features/browser-profile.js";
import { parseOpenProjectPathFromArgv } from "./open-project-routing.js";
import { PendingOpenProjectStore } from "./pending-open-project-store.js";
import { getDesktopSettingsStore } from "./settings/desktop-settings-electron.js";
import {
  readAutoCloseTimingOverride,
  readBrowserAutoCloseLogEntries,
  readBrowserIdList,
  type BrowserAutoCloseCheck,
} from "./features/browser-webviews/auto-close.js";
import { clampWindowStateToWorkAreas, createWindowStateStore } from "./settings/window-state.js";
import {
  isDesktopManagedDaemonRunningSync,
  stopDesktopDaemonViaCli,
} from "./daemon/daemon-manager.js";
import {
  createQuitLifecycle,
  registerExternalQuitSignals,
  stopDesktopManagedDaemonOnQuitIfNeeded,
} from "./daemon/quit-lifecycle.js";
import { runDesktopStartup } from "./desktop-startup.js";
import { ensureInstalledCliAliases } from "./integrations/cli-install/index.js";
import { autoUpdateInstalledSkills } from "./integrations/skills/index.js";
import {
  adaptWebContents,
  getPaseoBrowserCdpQueue,
  preparePaseoBrowserPageDialogs,
  preparePaseoBrowserSiteIdentity,
  paseoBrowserTabUsesChromeIdentity,
  registerBrowserAutomationIpc,
} from "./features/browser-automation/ipc.js";
import { noteRequestedTabUrl } from "./features/browser-automation/load-tracker.js";
import { getPaseoBrowserPageDialogs } from "./features/browser-automation/page-dialog-hook.js";
import {
  PASSKEY_KEY_ENV,
  PaseoBrowserPasskeys,
  PasskeyCipher,
  PasskeyKeyMismatchError,
  PasskeyStore,
  getPaseoBrowserPasskeys,
  setPaseoBrowserPasskeys,
  setPaseoBrowserPasskeysUnavailable,
} from "./features/browser-automation/passkeys.js";
import {
  wasPaseoBrowserAgentDriven,
  wasPaseoBrowserRecentlyAutomated,
} from "./features/browser-automation/activity.js";
import {
  AgentDownloads,
  getPaseoBrowserAgentDownloads,
  setPaseoBrowserAgentDownloads,
} from "./features/browser-automation/downloads.js";
import { getPaseoBrowserTabEvents } from "./features/browser-automation/tab-events.js";
import { createChromeIdentityRequestIdentity } from "./features/browser-automation/site-identity.js";
import {
  disableFocusOnNavigation,
  shouldRequestBrowserPopupActivation,
  shouldRestoreUnexpectedPopupFocus,
} from "./features/browser-webviews/focus-policy.js";
import { BrowserKeyboard } from "./features/browser-keyboard/index.js";
import { installAppUpdateOnQuit } from "./features/auto-updater.js";
import {
  buildAgentDeepLinkRoute,
  parseAgentDeepLink,
  type AgentDeepLinkTarget,
} from "@getpaseo/protocol/agent-deep-link";
import { AgentNavigationInbox, parseAgentDeepLinkFromArgv } from "./agent-navigation.js";

const DEV_SERVER_URL = process.env.EXPO_DEV_URL ?? "http://localhost:8081";
const APP_SCHEME = "paseo";
const PASEO_DEBUG = process.env.PASEO_DEBUG === "1";
const DISABLE_SINGLE_INSTANCE_LOCK = process.env.PASEO_DISABLE_SINGLE_INSTANCE_LOCK === "1";
const APP_NAME = process.env.PASEO_TEST_APP_NAME?.trim() || "Paseo";
// Daseo fork: user-facing name only. APP_NAME stays "Paseo" because it keys the
// Electron userData path and single-instance lock; renaming it would orphan state.
const DISPLAY_APP_NAME = process.env.PASEO_TEST_APP_NAME?.trim() || "Daseo";
const UPDATE_QUIT_DEADLINE_MS = 5_000;
const pendingBrowserWindowOpenRequests = new PendingBrowserWindowOpenRequests();
const agentNavigationInbox = new AgentNavigationInbox();

// A second-instance launch can arrive before the packaged protocol handler,
// IPC handlers, and first window exist. Wait for full bootstrap, not just
// app.whenReady(), before delivering navigation to the renderer.
let resolveBootstrapComplete: () => void;
const bootstrapComplete = new Promise<void>((resolve) => {
  resolveBootstrapComplete = resolve;
});
let bootstrapIsComplete = false;

app.setName(APP_NAME);

interface AttachedBrowserInput {
  browserId: string;
  workspaceId: string;
  webContentsId: number;
  /** Delta 123: the URL the tab was opened with, reported until its first navigation commits. */
  requestedUrl?: string;
}

function readAttachedBrowserInput(input: unknown): AttachedBrowserInput | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.browserId !== "string" || record.browserId.trim().length === 0) {
    return null;
  }
  if (typeof record.workspaceId !== "string" || record.workspaceId.trim().length === 0) {
    return null;
  }
  if (
    typeof record.webContentsId !== "number" ||
    !Number.isInteger(record.webContentsId) ||
    record.webContentsId <= 0
  ) {
    return null;
  }
  const requestedUrl =
    typeof record.requestedUrl === "string" && /^https?:\/\//i.test(record.requestedUrl)
      ? record.requestedUrl
      : undefined;
  return {
    browserId: record.browserId.trim(),
    workspaceId: record.workspaceId.trim(),
    webContentsId: record.webContentsId,
    ...(requestedUrl ? { requestedUrl } : {}),
  };
}

function readActiveBrowserInput(
  input: unknown,
): { workspaceId: string; browserId: string | null; isForeground: boolean | null } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.workspaceId !== "string" || record.workspaceId.trim().length === 0) {
    return null;
  }
  const browserId = typeof record.browserId === "string" ? record.browserId.trim() : null;
  return {
    workspaceId: record.workspaceId.trim(),
    browserId: browserId || null,
    isForeground: typeof record.isForeground === "boolean" ? record.isForeground : null,
  };
}

const browserKeyboard = new BrowserKeyboard(getPaseoBrowserWebviewRegistry());
browserKeyboard.registerIpc();

interface ElectronBrowserPopupViewPort extends BrowserPopupViewPort {
  readonly nativeView: WebContentsView;
}

function adaptBrowserPopupContents(contents: Electron.WebContents): BrowserPopupContentsPort {
  return {
    id: contents.id,
    isDestroyed: () => contents.isDestroyed(),
    getURL: () => contents.getURL(),
    getTitle: () => contents.getTitle(),
    isLoading: () => contents.isLoading(),
    canGoBack: () => contents.navigationHistory.canGoBack(),
    canGoForward: () => contents.navigationHistory.canGoForward(),
    focus: () => contents.focus(),
    close: (options) => contents.close(options),
    subscribe: (event: BrowserPopupContentsEvent, listener: () => void) => {
      if (event === "destroyed") contents.on("destroyed", listener);
      else if (event === "did-start-loading") contents.on("did-start-loading", listener);
      else if (event === "did-stop-loading") contents.on("did-stop-loading", listener);
      else if (event === "did-navigate") contents.on("did-navigate", listener);
      else if (event === "did-navigate-in-page") contents.on("did-navigate-in-page", listener);
      else if (event === "page-title-updated") contents.on("page-title-updated", listener);
      else contents.on("focus", listener);
    },
  };
}

function createBrowserPopupViewPort(contents: Electron.WebContents): ElectronBrowserPopupViewPort {
  const nativeView = new WebContentsView({ webContents: contents });
  return {
    nativeView,
    contents: adaptBrowserPopupContents(contents),
    setBounds: (bounds) => nativeView.setBounds(bounds),
  };
}

interface BrowserPopupParkingHost {
  window: BaseWindow;
  references: number;
}

const browserPopupParkingHosts = new WeakMap<BrowserWindow, BrowserPopupParkingHost>();

function acquireBrowserPopupParkingHost(mainWindow: BrowserWindow): BrowserPopupParkingHost {
  const existing = browserPopupParkingHosts.get(mainWindow);
  if (existing && !existing.window.isDestroyed()) {
    existing.references += 1;
    return existing;
  }
  // A WebContentsView with setVisible(false) receives a 0x0 renderer viewport. Park all
  // background targets for one app window in a shared, never-shown BaseWindow instead. A view
  // moved in here from the app window is hidden by Chromium and never shown again by this
  // window; an awake parked popup paints through its paint hold (popup-painting.ts, delta 107).
  const parkingHost = {
    window: new BaseWindow({
      show: false,
      width: 4096,
      height: 4096,
      focusable: false,
      skipTaskbar: true,
    }),
    references: 1,
  };
  browserPopupParkingHosts.set(mainWindow, parkingHost);
  return parkingHost;
}

function releaseBrowserPopupParkingHost(
  mainWindow: BrowserWindow,
  parkingHost: BrowserPopupParkingHost,
): void {
  parkingHost.references -= 1;
  if (parkingHost.references > 0) return;
  if (!parkingHost.window.isDestroyed()) parkingHost.window.destroy();
  if (browserPopupParkingHosts.get(mainWindow) === parkingHost) {
    browserPopupParkingHosts.delete(mainWindow);
  }
}

function createBrowserPopupHostViewPort(mainWindow: BrowserWindow): BrowserPopupHostViewPort {
  let parkingHost: BrowserPopupParkingHost | null = null;
  const getParkingHost = () => {
    parkingHost ??= acquireBrowserPopupParkingHost(mainWindow);
    return parkingHost;
  };
  return {
    addChildView: (view) => {
      const nativeView = (view as ElectronBrowserPopupViewPort).nativeView;
      nativeView.setVisible(true);
      getParkingHost().window.contentView.addChildView(nativeView);
    },
    setChildViewVisible: (view, visible) => {
      const nativeView = (view as ElectronBrowserPopupViewPort).nativeView;
      const parkedWindow = getParkingHost().window;
      parkedWindow.contentView.removeChildView(nativeView);
      if (!mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(nativeView);
      }
      if (visible && !mainWindow.isDestroyed()) {
        mainWindow.contentView.addChildView(nativeView);
      } else if (!parkedWindow.isDestroyed()) {
        parkedWindow.contentView.addChildView(nativeView);
      }
      nativeView.setVisible(true);
    },
    removeChildView: (view) => {
      const nativeView = (view as ElectronBrowserPopupViewPort).nativeView;
      if (!mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(nativeView);
      }
      if (parkingHost && !parkingHost.window.isDestroyed()) {
        parkingHost.window.contentView.removeChildView(nativeView);
      }
      nativeView.setVisible(false);
      if (parkingHost) {
        releaseBrowserPopupParkingHost(mainWindow, parkingHost);
        parkingHost = null;
      }
    },
  };
}

// Delta 92: which tab opened each popup (for downloads and tab events), and popup closes the app
// asked for itself (the agent's browser_close_tab or the popup's own close button), which are
// not news to the agent.
const popupOpenerContentsIdByContentsId = new Map<number, number>();
const popupRootContentsIdByBrowserId = new Map<string, number>();
const expectedPopupCloses = new Set<string>();

/** The tab and the tabs that opened it, nearest first. */
function browserContentsWithOpeners(contentsId: number): number[] {
  const chain = [contentsId];
  let current = popupOpenerContentsIdByContentsId.get(contentsId);
  while (current !== undefined && !chain.includes(current)) {
    chain.push(current);
    current = popupOpenerContentsIdByContentsId.get(current);
  }
  return chain;
}

function reportBrowserPopupClosed(browserId: string): void {
  const rootContentsId = popupRootContentsIdByBrowserId.get(browserId);
  popupRootContentsIdByBrowserId.delete(browserId);
  const expected = expectedPopupCloses.delete(browserId);
  const root = rootContentsId === undefined ? undefined : webContents.fromId(rootContentsId);
  // A popup that closes with its tab, or because the app closed it, is no news.
  if (!expected && root && !root.isDestroyed()) {
    getPaseoBrowserTabEvents().record(browserId, { type: "tab_closed" });
  }
  getPaseoBrowserTabEvents().forgetLinks(browserId);
}

const browserPopupTargets = new BrowserPopupTargetManager({
  createBrowserId: randomUUID,
  onRegisterTarget: (target) => {
    registerManagedPaseoBrowserTarget({
      browserId: target.browserId,
      workspaceId: target.workspaceId,
      webContentsId: target.webContentsId,
      hostWebContentsId: target.hostWebContentsId,
      metadata: {
        kind: "popup",
        rootBrowserId: target.rootBrowserId,
        openerBrowserId: target.openerBrowserId,
      },
    });
    const contents = webContents.fromId(target.webContentsId);
    const hostContents = webContents.fromId(target.hostWebContentsId);
    if (contents && hostContents && !contents.isDestroyed() && !hostContents.isDestroyed()) {
      browserKeyboard.attach({ contents, hostContents });
    }
    log.info("[browser-popup] registered", target);
  },
  onUnregisterTarget: (browserId) => {
    unregisterPaseoBrowser(browserId);
    reportBrowserPopupClosed(browserId);
    log.info("[browser-popup] unregistered", { browserId });
  },
  onSetActiveTarget: ({ browserId, workspaceId, hostWebContentsId }) => {
    setWorkspaceActivePaseoBrowserId({ browserId, workspaceId, hostWebContentsId });
  },
  onTargetVisibilityChanged: ({ webContentsId, visible }) => {
    setPaseoBrowserContentsPresented(webContentsId, visible);
  },
  onSnapshot: (snapshot) => {
    const hostContents = webContents.fromId(snapshot.hostWebContentsId);
    if (hostContents && !hostContents.isDestroyed()) {
      hostContents.send(BROWSER_POPUP_TARGETS_EVENT, snapshot);
    }
  },
});

function showBrowserWebviewContextMenu(
  win: BrowserWindow,
  contents: Electron.WebContents,
  params: Electron.ContextMenuParams,
): void {
  const menu = Menu.buildFromTemplate([
    ...buildStandardContextMenuItems(contents, params),
    ...(app.isPackaged
      ? []
      : [
          { type: "separator" as const },
          {
            label: "Inspect Element",
            click: () => {
              log.info("[browser-devtools] inspect-element.request", {
                webContentsId: contents.id,
                browserId: getPaseoBrowserIdForWebContents(contents),
                x: params.x,
                y: params.y,
                isDevToolsOpened: contents.isDevToolsOpened(),
              });
              contents.openDevTools({ mode: "detach" });
              contents.inspectElement(params.x, params.y);
              log.info("[browser-devtools] inspect-element.done", {
                webContentsId: contents.id,
                isDevToolsOpened: contents.isDevToolsOpened(),
              });
            },
          },
        ]),
  ]);
  menu.popup({ window: win });
}

function getBrowserPopupWindowOptions(
  mainWindow: BrowserWindow,
): Electron.BrowserWindowConstructorOptions {
  return {
    parent: mainWindow,
    show: false,
    autoHideMenuBar: true,
    webPreferences: disableFocusOnNavigation({
      partition: PASEO_BROWSER_PROFILE_PARTITION,
      preload: getBrowserKeyboardPreloadPath(),
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      // Delta 107: no `backgroundThrottling: false`. Electron's "throttling off" keeps a swapped-out
      // widget shown, and the opener-site widget an OAuth popup returns to never paints again; a
      // parked popup paints through its paint hold instead (browser-webviews/popup-painting.ts).
      // Delta 93: Daseo answers page dialogs itself (page-dialog-hook.ts); should that hook ever
      // be missing, Electron answers them without a native box instead of showing one.
      disableDialogs: true,
    }),
  };
}

type BrowserPopupCreateWindowOptions = Electron.BrowserWindowConstructorOptions & {
  webContents?: Electron.WebContents;
};

function installBrowserWindowOpenHandler(input: {
  contents: Electron.WebContents;
  sourceContents: Electron.WebContents;
  mainWindow: BrowserWindow;
}): void {
  const { contents, sourceContents, mainWindow } = input;

  contents.setWindowOpenHandler(({ url, disposition, frameName, features, postBody }) => {
    const decision = decideBrowserWindowOpenRequest({
      url,
      disposition,
      frameName,
      features,
      hasPostBody: postBody !== undefined && postBody !== null,
    });

    if (decision.kind === "deny") {
      return { action: "deny" };
    }
    if (decision.kind === "popup") {
      if (
        !browserPopupTargets.tryAdmit({
          rootWebContentsId: sourceContents.id,
          hostWebContentsId: mainWindow.webContents.id,
        })
      ) {
        log.warn("[browser-popup] denied by popup resource limits", {
          rootWebContentsId: sourceContents.id,
          openerWebContentsId: contents.id,
        });
        return { action: "deny" };
      }

      const previousFocusedContents = webContents.getFocusedWebContents();
      const authoritativeContents = getActivePaseoBrowserWebContentsForHostWindow(
        mainWindow.webContents.id,
      );
      const requestActivation = shouldRequestBrowserPopupActivation({
        disposition,
        hostWindowFocused: mainWindow.isFocused(),
        openerFocused: contents.isFocused(),
        openerIsAuthoritativeTarget: authoritativeContents?.id === contents.id,
        recentlyAutomated: wasPaseoBrowserRecentlyAutomated(contents.id),
      });
      return {
        action: "allow",
        outlivesOpener: false,
        overrideBrowserWindowOptions: getBrowserPopupWindowOptions(mainWindow),
        createWindow: (rawOptions: Electron.BrowserWindowConstructorOptions) => {
          const options = rawOptions as BrowserPopupCreateWindowOptions;
          const popupContents = options.webContents;
          if (!popupContents || popupContents.isDestroyed()) {
            throw new Error("Electron did not provide popup WebContents for in-browser adoption");
          }
          if (popupContents.session !== getPaseoBrowserProfileSession(session)) {
            popupContents.close();
            throw new Error("Popup WebContents did not inherit the Daseo browser profile");
          }

          preparePaseoBrowserWebContents(popupContents, { popup: true });
          adaptWebContents(popupContents);
          getPaseoBrowserPasskeys()?.attach(
            popupContents,
            getPaseoBrowserCdpQueue(popupContents.id),
          );
          registerBrowserWebviewNavigationGuards(popupContents);
          popupContents.on("context-menu", (_event, params) => {
            showBrowserWebviewContextMenu(mainWindow, popupContents, params);
          });
          const popupView = createBrowserPopupViewPort(popupContents);
          popupOpenerContentsIdByContentsId.set(popupContents.id, contents.id);
          const popupContentsId = popupContents.id;
          popupContents.once("destroyed", () => {
            popupOpenerContentsIdByContentsId.delete(popupContentsId);
          });
          const popupBrowserId = browserPopupTargets.adopt({
            rootWebContentsId: sourceContents.id,
            openerWebContentsId: contents.id,
            hostWebContentsId: mainWindow.webContents.id,
            disposition,
            view: popupView,
            hostView: createBrowserPopupHostViewPort(mainWindow),
            initialBounds: { width: options.width, height: options.height },
            requestActivation,
          });
          popupRootContentsIdByBrowserId.set(popupBrowserId, sourceContents.id);
          const openerBrowserId = getPaseoBrowserIdForWebContents(contents);
          if (openerBrowserId) {
            const tabEvents = getPaseoBrowserTabEvents();
            tabEvents.linkPopup(popupBrowserId, openerBrowserId);
            tabEvents.record(openerBrowserId, { type: "popup_opened", popupBrowserId, url });
          }
          installBrowserWindowOpenHandler({
            contents: popupContents,
            sourceContents,
            mainWindow,
          });
          log.info("[browser-popup] adopted", {
            popupBrowserId,
            rootWebContentsId: sourceContents.id,
            openerWebContentsId: contents.id,
            disposition,
            requestActivation,
          });

          setImmediate(() => {
            const currentFocusedContents = webContents.getFocusedWebContents();
            if (
              previousFocusedContents &&
              !previousFocusedContents.isDestroyed() &&
              shouldRestoreUnexpectedPopupFocus({
                currentFocusedContentsId: currentFocusedContents?.id ?? null,
                hostWindowFocused: mainWindow.isFocused(),
                popupContentsId: popupContents.id,
                previousFocusedContentsId: previousFocusedContents.id,
                requestActivation,
              })
            ) {
              previousFocusedContents.focus();
            }
          });
          return popupContents;
        },
      };
    }

    const sourceBrowserId = getPaseoBrowserIdForWebContents(sourceContents);
    if (sourceBrowserId) {
      mainWindow.webContents.send(BROWSER_NEW_TAB_REQUEST_EVENT, {
        sourceBrowserId,
        url: decision.url,
      });
      // Delta 92: the agent hears that the page opened a tab (browser_list_tabs shows its id).
      getPaseoBrowserTabEvents().record(
        getPaseoBrowserIdForWebContents(contents) ?? sourceBrowserId,
        {
          type: "tab_opened",
          url: decision.url,
        },
      );
    } else {
      pendingBrowserWindowOpenRequests.add(sourceContents.id, decision.url);
    }
    return { action: "deny" };
  });
}

// In dev mode, detect git worktrees and isolate each instance so multiple
// Electron windows can run side-by-side (separate userData = separate lock).
let devWorktreeName: string | null = null;
const forcedUserDataDir = process.env.PASEO_ELECTRON_USER_DATA_DIR?.trim();
if (forcedUserDataDir) {
  app.setPath("userData", forcedUserDataDir);
  log.info("[dev-user-data] forced userData dir:", forcedUserDataDir);
} else if (!app.isPackaged) {
  try {
    const topLevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf-8",
      timeout: 3000,
      windowsHide: true,
    }).trim();
    devWorktreeName = path.basename(topLevel);
    // Main checkout (e.g. "paseo") gets default userData — only worktrees diverge.
    const commonDir = path.resolve(
      topLevel,
      execFileSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: topLevel,
        encoding: "utf-8",
        timeout: 3000,
        windowsHide: true,
      }).trim(),
    );
    const isWorktree = path.resolve(topLevel, ".git") !== commonDir;
    if (isWorktree) {
      app.setPath("userData", path.join(app.getPath("appData"), `Paseo-${devWorktreeName}`));
      log.info("[worktree] isolated userData for worktree:", devWorktreeName);
    } else {
      devWorktreeName = null;
    }
  } catch {
    devWorktreeName = null;
  }
}

// AppImage runtimes mount the app from /tmp under the user's UID, so the SUID
// chrome-sandbox helper we ship in .deb/.rpm cannot work there. Disable the
// sandbox only in that case; .deb/.rpm keep the sandbox on, matching VS Code.
if (process.platform === "linux" && process.env.APPIMAGE) {
  app.commandLine.appendSwitch("no-sandbox");
}

// Allow users to pass Chromium flags via PASEO_ELECTRON_FLAGS for debugging
// rendering issues (e.g. "--disable-gpu --ozone-platform=x11").
// Must run before app.whenReady().
const electronFlags = process.env.PASEO_ELECTRON_FLAGS?.trim();
if (electronFlags) {
  for (const token of electronFlags.split(/\s+/)) {
    const [key, ...rest] = token.replace(/^--/, "").split("=");
    app.commandLine.appendSwitch(key, rest.join("=") || undefined);
  }
  log.info("[electron-flags]", electronFlags);
}

let pendingOpenProjectPath = parseOpenProjectPathFromArgv({
  argv: process.argv,
  isDefaultApp: process.defaultApp,
});
let pendingAgentNavigation = parseAgentDeepLinkFromArgv(process.argv);

// Each window pulls its own pending open-project path on mount, keyed by
// webContents id, so deep-linked windows (second-instance launches, the
// in-app "Open in new window" action) land on the right project without
// racing a global.
const pendingOpenProjectStore = new PendingOpenProjectStore();

if (PASEO_DEBUG) {
  log.info("[open-project] argv:", process.argv);
  log.info("[open-project] isDefaultApp:", process.defaultApp);
  log.info("[open-project] pendingOpenProjectPath:", pendingOpenProjectPath);
}

// The renderer pulls the pending path on mount via IPC — this avoids
// a race where the push event arrives before React registers its listener.
ipcMain.handle("paseo:get-pending-open-project", (event) => {
  const webContentsId = event.sender.id;
  const result = pendingOpenProjectStore.take(webContentsId);
  log.info("[open-project] renderer requested pending path:", {
    webContentsId,
    pendingPath: result,
  });
  return result;
});

ipcMain.handle("paseo:agent-navigation:ready", (event) => {
  return agentNavigationInbox.windowReady(event.sender.id);
});

function normalizeBrowserCaptureRect(
  rect: unknown,
): { x: number; y: number; width: number; height: number } | null {
  if (!rect || typeof rect !== "object") {
    return null;
  }
  const candidate = rect as Record<string, unknown>;
  const x = candidate.x;
  const y = candidate.y;
  const width = candidate.width;
  const height = candidate.height;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

ipcMain.handle("paseo:browser:register-attached", (event, rawInput: unknown) => {
  const input = readAttachedBrowserInput(rawInput);
  if (!input) {
    log.warn("[browser-webview] registration rejected", { reason: "invalid input" });
    throw new Error("Invalid attached browser registration");
  }
  const registration = {
    browserId: input.browserId,
    workspaceId: input.workspaceId,
    webContentsId: input.webContentsId,
    sender: event.sender,
    profileSession: getPaseoBrowserProfileSession(session),
    findWebContents: (webContentsId: number) => webContents.fromId(webContentsId) ?? null,
  };
  // Delta 123: the reason reaches the renderer's rejection, which names it in the new_tab error.
  const rejection = attachedBrowserRegistrationRejection(registration);
  if (rejection !== null || !registerAttachedPaseoBrowser(registration)) {
    const reason = rejection ?? "rejected";
    log.warn("[browser-webview] registration rejected", {
      browserId: input.browserId,
      webContentsId: input.webContentsId,
      reason,
    });
    throw new Error(`Attached browser registration was rejected: ${reason}`);
  }
  const guest = webContents.fromId(input.webContentsId);
  if (!guest) {
    throw new Error("Attached browser guest disappeared after registration");
  }
  if (input.requestedUrl && guest.getURL() === "") {
    noteRequestedTabUrl(guest.id, input.requestedUrl);
  }
  browserKeyboard.attach({ contents: guest, hostContents: event.sender });
  browserPopupTargets.bindRoot({
    rootWebContentsId: guest.id,
    rootBrowserId: input.browserId,
    workspaceId: input.workspaceId,
    hostWebContentsId: event.sender.id,
  });
  log.info("[browser-webview] registered", {
    browserId: input.browserId,
    webContentsId: input.webContentsId,
    registeredBrowserIds: listRegisteredPaseoBrowserIds(),
  });
  for (const url of pendingBrowserWindowOpenRequests.take(input.webContentsId)) {
    event.sender.send(BROWSER_NEW_TAB_REQUEST_EVENT, {
      sourceBrowserId: input.browserId,
      url,
    });
  }
});

ipcMain.handle("paseo:browser:unregister-workspace-browser", async (event, browserId: unknown) => {
  if (typeof browserId === "string" && browserId.trim().length > 0) {
    const normalizedBrowserId = browserId.trim();
    const hasOtherHost = getPaseoBrowserWebviewRegistry().hasBrowserInOtherHostWindow(
      event.sender.id,
      normalizedBrowserId,
    );
    browserPopupTargets.closeRoot({
      rootBrowserId: normalizedBrowserId,
      hostWebContentsId: event.sender.id,
    });
    unregisterPaseoBrowserFromHost(event.sender.id, normalizedBrowserId);
    // COMPAT(browserProfile): added in v0.1.108; remove after 2027-01-15.
    const legacyProfile = hasOtherHost
      ? null
      : getLegacyPaseoBrowserProfileSession(session, normalizedBrowserId);
    if (legacyProfile) {
      try {
        await clearPaseoBrowserProfile({
          profileSessions: [legacyProfile],
          listGuests: () => [],
          logReloadError: () => {},
        });
      } catch (error) {
        log.warn("[browser-profile] failed to clear legacy tab profile", {
          browserId: normalizedBrowserId,
          error,
        });
      }
    }
  }
});

ipcMain.handle("paseo:browser:set-workspace-active-browser", (event, rawInput: unknown) => {
  const input = readActiveBrowserInput(rawInput);
  if (!input) {
    return;
  }
  setWorkspaceActivePaseoBrowserId({
    workspaceId: input.workspaceId,
    browserId: input.browserId,
    hostWebContentsId: event.sender.id,
  });
  if (input.isForeground !== null) {
    browserPopupTargets.setWorkspaceForeground({
      hostWebContentsId: event.sender.id,
      workspaceId: input.workspaceId,
      isForeground: input.isForeground,
    });
  }
});

ipcMain.handle("paseo:browser:set-presented", (event, rawInput: unknown) => {
  if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
    return;
  }
  const input = rawInput as Record<string, unknown>;
  const browserId = typeof input.browserId === "string" ? input.browserId.trim() : "";
  if (!browserId || typeof input.presented !== "boolean") {
    return;
  }
  setPaseoBrowserPresented({
    hostWebContentsId: event.sender.id,
    browserId,
    presented: input.presented,
  });
});

// Delta 98: the app asks which agent-opened tabs it may close and whether closing is on. A
// settings file that cannot be read turns closing off for that check.
ipcMain.handle(
  "paseo:browser:auto-close-check",
  async (_event, rawBrowserIds: unknown): Promise<BrowserAutoCloseCheck | null> => {
    const browserIds = readBrowserIdList(rawBrowserIds);
    if (!browserIds) {
      return null;
    }
    let mode: BrowserAutoCloseCheck["mode"] = "off";
    let afterHours = 24;
    try {
      const settings = await getDesktopSettingsStore().get();
      mode = settings.browser.autoCloseAgentTabs;
      afterHours = settings.browser.autoCloseAgentTabsAfterHours;
    } catch (error) {
      log.warn("[browser-auto-close] settings unavailable; nothing is closed", error);
    }
    return {
      mode,
      afterHours,
      blockers: getPaseoBrowserCloseBlocks(browserIds),
      ...readAutoCloseTimingOverride(process.env.PASEO_BROWSER_AUTO_CLOSE_SWEEP_MS),
    };
  },
);

ipcMain.handle("paseo:browser:auto-close-record", (_event, rawEntries: unknown) => {
  for (const entry of readBrowserAutoCloseLogEntries(rawEntries)) {
    const { action, ...detail } = entry;
    log.info(`[browser-auto-close] ${action === "closed" ? "closed" : "would close"}`, detail);
  }
});

// Delta 160: the app asks how many agent-opened tabs one workspace may hold before it opens an
// agent's tab. Null when the settings file cannot be read; the app then uses its own default.
ipcMain.handle("paseo:browser:agent-tab-limit", async (): Promise<number | null> => {
  try {
    const settings = await getDesktopSettingsStore().get();
    return settings.browser.maxAgentTabsPerWorkspace;
  } catch (error) {
    log.warn("[browser-agent-tab-limit] settings unavailable; the app default applies", error);
    return null;
  }
});

// Delta 137: the app learned these workspaces were archived; their tabs give their memory back.
ipcMain.handle(
  "paseo:browser:discard-archived-workspace-tabs",
  async (_event, rawWorkspaceIds: unknown): Promise<number> => {
    const workspaceIds = readBrowserIdList(rawWorkspaceIds);
    if (!workspaceIds) {
      return 0;
    }
    let discarded = 0;
    for (const workspaceId of new Set(workspaceIds)) {
      discarded += await discardPaseoBrowserTabsOfArchivedWorkspace(workspaceId);
    }
    return discarded;
  },
);

ipcMain.handle("paseo:browser:list-popup-targets", (event, rootBrowserId: unknown) => {
  if (typeof rootBrowserId !== "string" || rootBrowserId.trim().length === 0) {
    return null;
  }
  return browserPopupTargets.getSnapshot({
    rootBrowserId: rootBrowserId.trim(),
    hostWebContentsId: event.sender.id,
  });
});

ipcMain.handle("paseo:browser:present-popup-target", (event, rawInput: unknown): boolean => {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return false;
  }
  const input = rawInput as Record<string, unknown>;
  const rootBrowserId = typeof input.rootBrowserId === "string" ? input.rootBrowserId.trim() : "";
  const popupBrowserId =
    typeof input.popupBrowserId === "string" ? input.popupBrowserId.trim() : null;
  const visible = input.visible === true;
  if (!rootBrowserId || (visible && !popupBrowserId)) {
    return false;
  }
  const rawBounds = visible ? normalizeBrowserCaptureRect(input.bounds) : null;
  if (visible && !rawBounds) {
    return false;
  }
  const mainWindow = BrowserWindow.fromWebContents(event.sender);
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  const [contentWidth, contentHeight] = mainWindow.getContentSize();
  const bounds = rawBounds
    ? {
        x: Math.min(rawBounds.x, Math.max(0, contentWidth - 1)),
        y: Math.min(rawBounds.y, Math.max(0, contentHeight - 1)),
        width: Math.max(1, Math.min(rawBounds.width, contentWidth - rawBounds.x)),
        height: Math.max(1, Math.min(rawBounds.height, contentHeight - rawBounds.y)),
      }
    : undefined;
  return browserPopupTargets.setPresentation({
    rootBrowserId,
    hostWebContentsId: event.sender.id,
    popupBrowserId,
    visible,
    ...(bounds ? { bounds } : {}),
    focus: input.focus === true,
  });
});

// The popup's X in the pane (by: person) and the agent's browser_close_tab (by: agent). Answers
// true only once the popup is destroyed.
ipcMain.handle(
  "paseo:browser:close-popup-target",
  async (event, rawInput: unknown): Promise<boolean> => {
    if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
      return false;
    }
    const input = rawInput as Record<string, unknown>;
    const browserId = typeof input.browserId === "string" ? input.browserId.trim() : "";
    const workspaceId = typeof input.workspaceId === "string" ? input.workspaceId.trim() : "";
    if (!browserId || !workspaceId || getPaseoBrowserWorkspaceId(browserId) !== workspaceId) {
      return false;
    }
    const by = input.by === "agent" ? "agent" : "person";
    const hostWebContentsId = event.sender.id;
    return closeBrowserPopupTargetForRequest({
      manager: browserPopupTargets,
      browserId,
      hostWebContentsId,
      by,
      expectedCloses: expectedPopupCloses,
      dismissDialog: () => {
        const contents = getPaseoBrowserWebContentsForHostWindow(browserId, hostWebContentsId);
        if (contents) getPaseoBrowserPageDialogs(contents.id)?.dismissForNavigation(by);
      },
      log: (message, data) => log.info(message, data),
    });
  },
);

ipcMain.handle("paseo:browser:resize-popup-target", (event, rawInput: unknown) => {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return null;
  }
  const input = rawInput as Record<string, unknown>;
  const browserId = typeof input.browserId === "string" ? input.browserId.trim() : "";
  const workspaceId = typeof input.workspaceId === "string" ? input.workspaceId.trim() : "";
  const width = input.width;
  const height = input.height;
  if (
    !browserId ||
    !workspaceId ||
    getPaseoBrowserWorkspaceId(browserId) !== workspaceId ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return null;
  }
  return browserPopupTargets.resizeTarget({
    browserId,
    hostWebContentsId: event.sender.id,
    width,
    height,
  });
});

ipcMain.handle("paseo:browser:popup-target-action", async (event, rawInput: unknown) => {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return false;
  }
  const input = rawInput as Record<string, unknown>;
  const browserId = typeof input.browserId === "string" ? input.browserId.trim() : "";
  const action = typeof input.action === "string" ? input.action : "";
  if (!browserId || getPaseoBrowserTargetMetadata(browserId).kind !== "popup") {
    return false;
  }
  const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
  if (!contents) {
    return false;
  }
  // Chromium does not navigate a page that waits on a dialog (loadURL and reload hang): the
  // person's toolbar action dismisses it first, as an agent's navigation does.
  const dismissDialogForNavigation = () =>
    getPaseoBrowserPageDialogs(contents.id)?.dismissForNavigation("person");
  if (action === "back") {
    if (contents.navigationHistory.canGoBack()) {
      dismissDialogForNavigation();
      contents.navigationHistory.goBack();
    }
    return true;
  }
  if (action === "forward") {
    if (contents.navigationHistory.canGoForward()) {
      dismissDialogForNavigation();
      contents.navigationHistory.goForward();
    }
    return true;
  }
  if (action === "reload") {
    dismissDialogForNavigation();
    contents.reload();
    return true;
  }
  if (action === "stop") {
    contents.stop();
    return true;
  }
  if (action === "navigate" && typeof input.url === "string") {
    const url = input.url.trim();
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
      }
    } catch {
      return false;
    }
    dismissDialogForNavigation();
    await contents.loadURL(url);
    return true;
  }
  return false;
});

ipcMain.handle("paseo:browser:focus", (event, browserId: unknown): boolean => {
  if (typeof browserId !== "string" || browserId.trim().length === 0) {
    return false;
  }
  const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
  if (!contents) {
    return false;
  }
  const workspaceId = getPaseoBrowserWorkspaceId(browserId);
  if (workspaceId) {
    setWorkspaceActivePaseoBrowserId({
      hostWebContentsId: event.sender.id,
      workspaceId,
      browserId,
    });
  }
  contents.focus();
  return true;
});

ipcMain.handle("paseo:browser:open-devtools", (event, browserId: unknown) => {
  if (typeof browserId !== "string" || browserId.trim().length === 0) {
    const result = {
      ok: false,
      reason: "invalid-browser-id",
      browserId,
      registeredBrowserIds: listRegisteredPaseoBrowserIds(),
    };
    log.warn("[browser-devtools] open-devtools.invalid", result);
    return result;
  }
  const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
  if (!contents) {
    const result = {
      ok: false,
      reason: "browser-webcontents-not-found",
      browserId,
      registeredBrowserIds: listRegisteredPaseoBrowserIds(),
    };
    log.warn("[browser-devtools] open-devtools.not-found", result);
    return result;
  }
  log.info("[browser-devtools] open-devtools.request", {
    browserId,
    webContentsId: contents.id,
    isDestroyed: contents.isDestroyed(),
    isDevToolsOpened: contents.isDevToolsOpened(),
    registeredBrowserIds: listRegisteredPaseoBrowserIds(),
  });
  contents.openDevTools({ mode: "detach" });
  const result = {
    ok: true,
    reason: "opened",
    browserId,
    webContentsId: contents.id,
    isDevToolsOpened: contents.isDevToolsOpened(),
  };
  log.info("[browser-devtools] open-devtools.done", result);
  return result;
});

ipcMain.handle("paseo:browser:clear-profile", async (_event, rawLegacyBrowserIds: unknown) => {
  const profileSessions = getPaseoBrowserProfileSessions(
    session,
    readLegacyPaseoBrowserIds(rawLegacyBrowserIds),
  );
  const profileSession = profileSessions[0];
  await clearPaseoBrowserProfile({
    profileSessions,
    listGuests: () =>
      listPaseoBrowserProfileGuests({
        profileSession,
        webContents: webContents.getAllWebContents(),
      }),
    logReloadError: (webContentsId, error) => {
      log.warn("[browser-profile] failed to reload guest", { webContentsId, error });
    },
  });
});

ipcMain.handle(
  "paseo:browser:capture-element",
  async (event, browserId: unknown, rect: unknown) => {
    if (typeof browserId !== "string" || browserId.trim().length === 0) {
      return null;
    }
    const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
    if (!contents || contents.isDestroyed()) {
      return null;
    }
    const captureRect = normalizeBrowserCaptureRect(rect);
    if (!captureRect) {
      return null;
    }
    try {
      // capturePage expects an integer rect in CSS pixels relative to the
      // guest viewport, which matches getBoundingClientRect() on the page.
      const image = await getPaseoBrowserTabLifecycle().runAwake(contents.id, () =>
        contents.capturePage(captureRect),
      );
      if (image.isEmpty()) {
        return null;
      }
      return image.toDataURL();
    } catch (error) {
      log.warn("[browser-capture] capture-element.failed", {
        browserId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  },
);

ipcMain.handle(
  "paseo:clipboard:read-image",
  (): Promise<string | null> => readClipboardImageDataUrl(clipboard),
);

ipcMain.handle("paseo:browser:copy-element", async (_event, payload: unknown): Promise<boolean> => {
  if (!payload || typeof payload !== "object") {
    return false;
  }
  const { text, imageDataUrl } = payload as { text?: unknown; imageDataUrl?: unknown };
  const copyText = typeof text === "string" && text.length > 0 ? text : null;

  // Resolve the image first so we can write the clipboard exactly once and
  // avoid flashing an intermediate text-only state.
  let image: Electron.NativeImage | null = null;
  if (typeof imageDataUrl === "string" && imageDataUrl.startsWith("data:image")) {
    try {
      const candidate = nativeImage.createFromDataURL(imageDataUrl);
      if (!candidate.isEmpty()) {
        image = candidate;
      }
    } catch (error) {
      log.warn("[browser-capture] copy-element.image-failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Writing from the main process avoids the renderer's navigator.clipboard
  // NotAllowedError, which fires when focus is inside the guest <webview>.
  // One ClipboardItem commits text and image atomically (Electron 44 clipboard API).
  if (!copyText && !image) {
    return false;
  }
  const items: Record<string, string | Blob> = {};
  if (copyText) items["text/plain"] = copyText;
  if (image) items["image/png"] = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" });
  await clipboard.write([new ClipboardItem(items)]);
  return true;
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

// ---------------------------------------------------------------------------
// Window creation
// ---------------------------------------------------------------------------

function getPreloadPath(): string {
  return path.join(__dirname, "preload.js");
}

function getBrowserKeyboardPreloadPath(): string {
  return path.join(__dirname, "features", "browser-keyboard", "guest-preload.js");
}

function getAppDistDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app-dist");
  }

  return path.resolve(__dirname, "../../app/dist");
}

function getWindowIconCandidates(): string[] {
  if (app.isPackaged) {
    if (process.platform === "win32") {
      return [
        path.join(process.resourcesPath, "icon.ico"),
        path.join(process.resourcesPath, "icon.png"),
      ];
    }
    return [path.join(process.resourcesPath, "icon.png")];
  }
  if (process.platform === "win32") {
    return [
      path.resolve(__dirname, "../assets/icon.ico"),
      path.resolve(__dirname, "../assets/icon.png"),
    ];
  }
  return [path.resolve(__dirname, "../assets/icon.png")];
}

function getWindowIconPath(): string | null {
  const candidates = getWindowIconCandidates();
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function applyAppIcon(): void {
  if (process.platform !== "darwin") {
    return;
  }

  const iconPath = getWindowIconPath();
  if (!iconPath) {
    return;
  }

  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    return;
  }

  app.dock?.setIcon(icon);
}

// Work areas with the primary display first, so window-state clamping treats
// it as the fallback. getAllDisplays() order is not guaranteed to lead with it.
function getWorkAreasPrimaryFirst(): Electron.Rectangle[] {
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((display) => display.id !== primary.id);
  return [primary, ...others].map((display) => display.workArea);
}

// Daseo delta 170: the main app windows (not browser popups), so the last one on macOS is
// hidden on close and its renderer stays the daemon client and browser automation host.
const mainWindows = new Set<BrowserWindow>();
const lastWindowKeepAlive = createLastWindowKeepAlive({
  platform: process.platform,
  countOtherMainWindows: (window) =>
    Array.from(mainWindows).filter((other) => other !== window && !other.isDestroyed()).length,
});

async function createWindow(
  options: {
    initialRoute?: string | null;
    pendingOpenProjectPath?: string | null;
    restoreWindowState?: boolean;
  } = {},
): Promise<BrowserWindow> {
  const iconPath = getWindowIconPath();
  const systemTheme = resolveSystemWindowTheme();

  // Only the first window of a session restores and persists saved geometry.
  // Additional windows (⌘N, second-instance, "Open in new window") open at the
  // default size and let the OS cascade them, so they neither stack on top of
  // the restored window nor fight over the single window-state store.
  const restoreWindowState = options.restoreWindowState ?? false;
  const windowStateStore = restoreWindowState
    ? createWindowStateStore({ userDataPath: app.getPath("userData") })
    : null;
  const savedWindowState = windowStateStore ? await windowStateStore.load() : null;
  const restoredWindowState = savedWindowState
    ? clampWindowStateToWorkAreas(savedWindowState, getWorkAreasPrimaryFirst())
    : null;

  const title = devWorktreeName ? `${DISPLAY_APP_NAME} (${devWorktreeName})` : DISPLAY_APP_NAME;
  const mainWindow = new BrowserWindow({
    title,
    ...resolveWindowBounds(restoredWindowState),
    show: false,
    backgroundColor: getWindowBackgroundColor(systemTheme),
    ...(iconPath ? { icon: iconPath } : {}),
    ...getMainWindowChromeOptions({
      platform: process.platform,
      theme: systemTheme,
    }),
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  const webContentsId = mainWindow.webContents.id;
  mainWindows.add(mainWindow);
  mainWindow.on("close", (event) => lastWindowKeepAlive.handleClose(mainWindow, event));
  const rendererCrashRecovery = createRendererCrashRecovery({
    isDestroyed: () => mainWindow.isDestroyed(),
    reload: () => mainWindow.webContents.reload(),
    log,
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    rendererCrashRecovery.handleGone(details.reason);
  });
  pendingOpenProjectStore.set(webContentsId, options.pendingOpenProjectPath);
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) {
      agentNavigationInbox.windowLoading(webContentsId);
    }
  });
  mainWindow.on("closed", () => {
    mainWindows.delete(mainWindow);
    pendingOpenProjectStore.delete(webContentsId);
    agentNavigationInbox.removeWindow(webContentsId);
    browserPopupTargets.closeHost(webContentsId);
    unregisterPaseoBrowserHost(webContentsId);
    browserKeyboard.detachHost(webContentsId);
  });

  if (devWorktreeName) {
    app.dock?.setBadge(devWorktreeName);
  }

  if (restoredWindowState?.isMaximized) {
    mainWindow.maximize();
  }

  setupDarwinCompositorWatchdog(mainWindow);
  setupWindowResizeEvents(mainWindow);
  if (windowStateStore) {
    setupWindowStatePersistence(mainWindow, windowStateStore);
  }
  setupDefaultContextMenu(mainWindow);
  setupDragDropPrevention(mainWindow);
  mainWindow.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!isPaseoBrowserWebviewAttach(params)) {
      event.preventDefault();
      return;
    }
    webPreferences.nodeIntegration = false;
    // The sandboxed keyboard preload must run in every frame so focused iframes keep
    // the same page-first shortcut boundary. Node integration remains disabled.
    webPreferences.nodeIntegrationInSubFrames = true;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.webviewTag = false;
    webPreferences.allowRunningInsecureContent = false;
    // Delta 93: see getBrowserPopupWindowOptions.
    webPreferences.disableDialogs = true;
    // Delta 130: a guest is transparent by default, so a page that leaves its canvas to the
    // browser showed the app's dark surface behind its own text colour. Opaque paints the
    // canvas in the page's colour scheme, as Chrome does.
    webPreferences.transparent = false;
    disableFocusOnNavigation(webPreferences);
    delete webPreferences.preload;
    delete params.preload;
    delete (webPreferences as { preloadURL?: string }).preloadURL;
    delete (params as { preloadURL?: string }).preloadURL;
    webPreferences.preload = getBrowserKeyboardPreloadPath();
  });
  mainWindow.webContents.on("did-attach-webview", (_event, contents) => {
    preparePaseoBrowserWebContents(contents, { discardable: true });
    adaptWebContents(contents);
    getPaseoBrowserPasskeys()?.attach(contents, getPaseoBrowserCdpQueue(contents.id));
    contents.once("destroyed", () => {
      pendingBrowserWindowOpenRequests.delete(contents.id);
      browserPopupTargets.closeRootByWebContents(contents.id);
    });
    installBrowserWindowOpenHandler({
      contents,
      sourceContents: contents,
      mainWindow,
    });
    contents.on("context-menu", (_contextMenuEvent, params) => {
      showBrowserWebviewContextMenu(mainWindow, contents, params);
    });
    registerBrowserWebviewNavigationGuards(contents);
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  if (!app.isPackaged) {
    const { loadReactDevTools } = await import("./features/react-devtools.js");
    await loadReactDevTools();
    const initialUrl = options.initialRoute
      ? new URL(options.initialRoute, `${DEV_SERVER_URL}/`).toString()
      : DEV_SERVER_URL;
    await mainWindow.loadURL(initialUrl);
    return mainWindow;
  }

  await mainWindow.loadURL(`${APP_SCHEME}://app${options.initialRoute ?? "/"}`);
  return mainWindow;
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

let agentNavigationWindowCreation: Promise<BrowserWindow> | null = null;

function focusExistingWindowOnAgent(target: AgentDeepLinkTarget): void {
  const windows = BrowserWindow.getAllWindows();
  const mainWindow =
    BrowserWindow.getFocusedWindow() ?? windows.find((window) => window.isVisible()) ?? windows[0];
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!agentNavigationWindowCreation) {
      const creation = createWindow({
        initialRoute: buildAgentDeepLinkRoute(target),
        restoreWindowState: true,
      });
      agentNavigationWindowCreation = creation;
      void creation
        .catch((error) => log.error("[window] failed to create window for agent link", error))
        .finally(() => {
          if (agentNavigationWindowCreation === creation) {
            agentNavigationWindowCreation = null;
          }
        });
      return;
    }

    void agentNavigationWindowCreation
      .then(() => focusExistingWindowOnAgent(target))
      .catch((error) => log.error("[window] failed to deliver queued agent link", error));
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();

  const deliverable = agentNavigationInbox.deliverOrQueue(mainWindow.webContents.id, target);
  if (deliverable) {
    mainWindow.webContents.send("paseo:event:open-agent", deliverable);
  }
}

function receiveAgentDeepLink(input: string): void {
  const target = parseAgentDeepLink(input);
  if (!target) {
    return;
  }

  if (bootstrapIsComplete) {
    focusExistingWindowOnAgent(target);
    return;
  }

  pendingAgentNavigation = target;
  void bootstrapComplete.then(() => {
    if (pendingAgentNavigation !== target) {
      return undefined;
    }
    pendingAgentNavigation = null;
    focusExistingWindowOnAgent(target);
    return undefined;
  });
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  receiveAgentDeepLink(url);
});

function setupSingleInstanceLock(): boolean {
  if (DISABLE_SINGLE_INSTANCE_LOCK) {
    log.info("[single-instance] disabled by PASEO_DISABLE_SINGLE_INSTANCE_LOCK");
    return true;
  }

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return false;
  }

  app.on("second-instance", (_event, commandLine) => {
    const agentTarget = parseAgentDeepLinkFromArgv(commandLine);
    if (agentTarget) {
      void bootstrapComplete.then(() => focusExistingWindowOnAgent(agentTarget));
      return;
    }

    log.info("[open-project] second-instance commandLine:", commandLine);
    const openProjectPath = parseOpenProjectPathFromArgv({
      argv: commandLine,
      isDefaultApp: false,
    });
    log.info("[open-project] second-instance openProjectPath:", openProjectPath);
    // Relaunching the app (CLI `paseo [path]`, double-click, etc.) opens a new
    // window rather than focusing the existing one. Wait for bootstrap (not just
    // app.whenReady) so the protocol + IPC handlers exist before the window loads.
    void bootstrapComplete
      .then(() => createWindow({ pendingOpenProjectPath: openProjectPath }))
      .catch((error) => {
        log.error("[window] failed to create window from second-instance", error);
      });
  });

  return true;
}

async function runCliPassthroughIfRequested(): Promise<boolean> {
  const cliArgs = parsePassthroughCliArgsFromArgv(process.argv);
  if (!cliArgs) {
    return false;
  }

  try {
    const exitCode = await runPassthroughCli(cliArgs);
    app.exit(exitCode);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    app.exit(1);
  }

  return true;
}

// Delta 33: idle browser tabs step down to throttled and frozen unless the desktop settings file
// sets browser.suspendIdleTabs to false. A tab with a download in progress is never frozen.
// Delta 78: every browser tab carries an agent-owned software passkey authenticator, so a
// site's passkey sign-in completes when someone asks for it (delta 102: a click on the site's
// passkey button, or browser_passkeys use; never on page load) and a passkey a site registers is
// kept for later tabs. Private keys rest in userData sealed with the app key from 1Password (delta 92).
// PASEO_BROWSER_PASSKEYS=0 turns it off; the tool then reports browser_unsupported.
function configureBrowserPasskeys(): void {
  if (process.env.PASEO_BROWSER_PASSKEYS === "0") {
    log.info("[browser-passkeys] disabled by PASEO_BROWSER_PASSKEYS=0");
    return;
  }
  try {
    // Delta 92: the app key comes from 1Password through common.env (login shell env); the
    // macOS keychain is never asked, so no Daseo build can raise a keychain prompt.
    const keyed = PasskeyCipher.fromBase64(process.env[PASSKEY_KEY_ENV]);
    if (!keyed.ok) {
      const reason = `${keyed.reason} (1Password item "Daseo — ${PASSKEY_KEY_ENV}", wired into ~/.config/agent-secrets/common.env)`;
      setPaseoBrowserPasskeysUnavailable(reason);
      log.warn("[browser-passkeys] unavailable", { reason });
      return;
    }
    const passkeyLog = (message: string, detail?: Record<string, unknown>) =>
      log.info(message, detail);
    const store = new PasskeyStore(
      path.join(app.getPath("userData"), "browser-passkeys.json"),
      keyed.cipher,
      passkeyLog,
    );
    const hub = new PaseoBrowserPasskeys({
      store,
      log: passkeyLog,
      // Delta 102: which tab a passkey request came from, to read that tab's user activation.
      contentsIdOfFrame: (frame) => webContents.fromFrame(frame as WebFrameMain)?.id,
    });
    hub.bindSession(session.fromPartition(PASEO_BROWSER_PROFILE_PARTITION));
    setPaseoBrowserPasskeys(hub);
    log.info("[browser-passkeys] ready", { stored: store.list().length });
  } catch (error) {
    const reason =
      error instanceof PasskeyKeyMismatchError
        ? `${error.message}; the store is left as it is`
        : `the passkey store could not be opened: ${String(error)}`;
    setPaseoBrowserPasskeysUnavailable(reason);
    log.warn("[browser-passkeys] unavailable", { reason });
  }
}

async function configureBrowserTabLifecycle(): Promise<void> {
  try {
    const settings = await getDesktopSettingsStore().get();
    getPaseoBrowserTabLifecycle().setEnabled(settings.browser.suspendIdleTabs);
    setPaseoBrowserTabIdleDiscardAfterMinutes(settings.browser.discardIdleTabsAfterMinutes);
  } catch (error) {
    log.warn(
      "[browser-lifecycle] settings unavailable; idle tab suspension and the 180-minute idle discard stay on",
      error,
    );
  }
  // Delta 43: under macOS memory pressure, tabs frozen and unused for an hour (30 minutes when
  // critical) give their renderer memory back and reload when next used. Delta 97: without
  // pressure, one tab frozen and unused for browser.discardIdleTabsAfterMinutes (180) per check.
  // Off with the lifecycle.
  startPaseoBrowserTabDiscarder();
  setPaseoBrowserAgentDownloads(
    new AgentDownloads({
      directory: () => path.join(app.getPath("downloads"), "Daseo"),
      events: getPaseoBrowserTabEvents(),
    }),
  );
  session
    .fromPartition(PASEO_BROWSER_PROFILE_PARTITION)
    .on("will-download", (_event, item, contents) => {
      if (!contents || contents.isDestroyed()) return;
      item.once("done", trackPaseoBrowserDownload(contents.id));
      // Delta 92: a download an agent-driven tab (or a popup it opened) starts is saved to
      // ~/Downloads/Daseo without a dialog and reported; one a person starts keeps the dialog.
      const tabs = browserContentsWithOpeners(contents.id);
      const downloads = getPaseoBrowserAgentDownloads();
      if (downloads && tabs.some((contentsId) => wasPaseoBrowserAgentDriven(contentsId))) {
        downloads.handle({
          item,
          contentsIds: tabs,
          browserId: getPaseoBrowserIdForWebContents(contents),
        });
      }
    });
}

async function bootstrap(): Promise<void> {
  if (!setupSingleInstanceLock()) {
    return;
  }

  await app.whenReady();
  forwardAppRendererConsole({
    app,
    logger: log,
    isBrowserProfileSession: (candidate) => candidate === getPaseoBrowserProfileSession(session),
  });
  // Before any window exists: browser webviews and popups take the session's user agent
  // when they are created.
  applyPaseoBrowserProfileUserAgent(
    session,
    rendererAcceptLanguages(app.getLocale(), app.getPreferredSystemLanguages()),
  );
  installPaseoBrowserClientHints(
    session,
    {
      brands: chromiumBrandVersionList(process.versions.chrome, "major"),
      mobile: false,
      platform: userAgentDataPlatform(process.platform),
    },
    // Delta 158: listed sites (Coupang) get a plain Chrome identity per tab.
    createChromeIdentityRequestIdentity({
      browserUserAgent: session.fromPartition(PASEO_BROWSER_PROFILE_PARTITION).getUserAgent(),
      platform: userAgentDataPlatform(process.platform),
      tabUsesChromeIdentity: paseoBrowserTabUsesChromeIdentity,
    }),
  );
  installPaseoBrowserPermissionPolicy(session);
  // Delta 93: every browser-profile WebContents (tabs, popups, and anything a page opens) has its
  // page dialogs answered by Daseo from the moment it exists, never by a native message box.
  app.on("web-contents-created", (_event, contents) => {
    if (contents.session === getPaseoBrowserProfileSession(session)) {
      preparePaseoBrowserPageDialogs(contents);
      preparePaseoBrowserSiteIdentity(contents);
    }
  });
  await configureBrowserTabLifecycle();
  configureBrowserPasskeys();

  const appDistDir = getAppDistDir();
  protocol.handle(APP_SCHEME, (request) => {
    const { pathname, search, hash } = new URL(request.url);
    const decodedPath = decodeURIComponent(pathname);

    // Chromium can occasionally request the exported entrypoint directly.
    // Canonicalize it back to the route URL so Expo Router sees `/`, not `/index.html`.
    if (decodedPath.endsWith("/index.html")) {
      const normalizedPath = decodedPath.slice(0, -"/index.html".length) || "/";
      return Response.redirect(`${APP_SCHEME}://app${normalizedPath}${search}${hash}`, 307);
    }

    const filePath = path.join(appDistDir, decodedPath);
    const relativePath = path.relative(appDistDir, filePath);

    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      return new Response("Not found", { status: 404 });
    }

    // SPA fallback: serve index.html for routes without a file extension
    if (!relativePath || !path.extname(relativePath)) {
      return net.fetch(pathToFileURL(path.join(appDistDir, "index.html")).toString());
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });

  applyAppIcon();
  // The About panel reads CFBundleName (kept "Paseo" so Electron finds "Paseo Helper.app");
  // give it the display name instead.
  app.setAboutPanelOptions({ applicationName: DISPLAY_APP_NAME });
  setupApplicationMenu({
    displayName: DISPLAY_APP_NAME,
    onNewWindow: () => {
      void createWindow().catch((error) => {
        log.error("[window] failed to create window from menu", error);
      });
    },
  });
  ensureNotificationCenterRegistration();
  registerDaemonManager();
  registerWindowManager();
  registerDialogHandlers();
  registerNotificationHandlers();
  registerOpenerHandlers();
  registerEditorTargetHandlers();
  registerBrowserAutomationIpc();

  // In-app "Open in new window": opens a window that lands on the given project
  // via the same open-project flow as a CLI launch (no move, no ownership).
  ipcMain.handle("paseo:window:openNew", async (_event, options?: unknown) => {
    const pendingPath =
      options && typeof options === "object" && "pendingOpenProjectPath" in options
        ? (options as { pendingOpenProjectPath?: unknown }).pendingOpenProjectPath
        : null;
    await createWindow({
      pendingOpenProjectPath: typeof pendingPath === "string" ? pendingPath : null,
    });
  });

  // The first window of the session restores and persists saved geometry.
  const initialAgentNavigation = pendingAgentNavigation;
  pendingAgentNavigation = null;
  await createWindow({
    initialRoute: initialAgentNavigation ? buildAgentDeepLinkRoute(initialAgentNavigation) : null,
    pendingOpenProjectPath,
    restoreWindowState: true,
  });
  pendingOpenProjectPath = null;

  // Protocol + IPC handlers and the first window now exist: release any
  // second-instance launches that arrived during cold start.
  bootstrapIsComplete = true;
  resolveBootstrapComplete();

  if (pendingAgentNavigation) {
    const target = pendingAgentNavigation;
    pendingAgentNavigation = null;
    focusExistingWindowOnAgent(target);
  }

  app.on("activate", async (_event, hasVisibleWindows) => {
    // Delta 170: a dock click shows the window the last close hid, as it was.
    const hiddenWindow = hasVisibleWindows ? null : findHiddenMainWindow(mainWindows);
    if (hiddenWindow) {
      hiddenWindow.show();
      return;
    }
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow({ restoreWindowState: true });
    }
  });
}

void runDesktopStartup({
  hasPendingGuiLaunchRequest: Boolean(pendingOpenProjectPath || pendingAgentNavigation),
  runCliPassthroughIfRequested,
  inheritLoginShellEnv,
  bootstrapGui: bootstrap,
  autoUpdateInstalledSkills: () => {
    void autoUpdateInstalledSkills().catch((error) => {
      log.error("[skills] auto-update failed", error);
    });
  },
  ensureInstalledCliAliases: () => {
    void ensureInstalledCliAliases().catch((error) => {
      log.error("[integrations] CLI command links failed", error);
    });
  },
}).catch((error) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});

function showDaemonShutdownDialog(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("paseo:event:quitting", {});
  }
}

const quitLifecycle = createQuitLifecycle({
  app,
  closeTransportSessions: closeAllTransportSessions,
  stopDesktopManagedDaemonIfNeeded: () =>
    stopDesktopManagedDaemonOnQuitIfNeeded({
      settingsStore: getDesktopSettingsStore(),
      isDesktopManagedDaemonRunning: isDesktopManagedDaemonRunningSync,
      stopDaemon: () => stopDesktopDaemonViaCli("quit"),
      showShutdownFeedback: showDaemonShutdownDialog,
    }),
  installAppUpdateOnQuit: async (signal) => {
    const settings = await getDesktopSettingsStore().get();
    return installAppUpdateOnQuit({
      currentVersion: app.getVersion(),
      releaseChannel: settings.releaseChannel,
      signal,
    });
  },
  createUpdateDeadlineSignal: () => AbortSignal.timeout(UPDATE_QUIT_DEADLINE_MS),
  onStopError: (error) => {
    log.error("[desktop daemon] failed to stop managed daemon on quit", error);
  },
  onUpdateError: (error) => {
    log.error("[auto-updater] failed to validate downloaded update on quit", error);
  },
});

// electron-updater forwards this event through Electron's built-in autoUpdater.
// Delta 170: once quitting, the last window closes for real. `before-quit-for-update` comes
// before an update install closes the windows, which happens before `before-quit`.
electronAutoUpdater.on("before-quit-for-update", lastWindowKeepAlive.markQuitting);
app.on("before-quit", lastWindowKeepAlive.markQuitting);
electronAutoUpdater.on("before-quit-for-update", quitLifecycle.handleBeforeQuitForUpdate);
app.on("before-quit", quitLifecycle.handleBeforeQuit);
registerExternalQuitSignals({ signals: process, quit: () => app.quit() });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
