import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.paseoDesktop undefined (the 0.1.108 regression, #2103). Keep this literal in sync
// with PASEO_BROWSER_PROFILE_PARTITION in features/browser-profile.ts; preload-sandbox.test.ts
// guards both the no-local-import rule and this drift. Type-only imports are fine (erased at emit).
const PASEO_BROWSER_PROFILE_PARTITION = "persist:paseo-browser";

type EventHandler = (payload: unknown) => void;

interface AttachedBrowserRegistration {
  browserId: string;
  workspaceId: string;
  webContentsId: number;
  requestedUrl?: string;
}

contextBridge.exposeInMainWorld("paseoDesktop", {
  platform: process.platform,
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("paseo:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("paseo:get-pending-open-project") as Promise<string | null>,
  clipboard: {
    readImage: () => ipcRenderer.invoke("paseo:clipboard:read-image") as Promise<string | null>,
  },
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("paseo:agent-navigation:ready") as Promise<{
        serverId: string;
        agentId: string;
      } | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`paseo:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`paseo:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("paseo:window:openNew", options),
    getCurrentWindow: () => ({
      toggleMaximize: () => ipcRenderer.invoke("paseo:window:toggleMaximize"),
      setFullscreen: (fullscreen: boolean) =>
        ipcRenderer.invoke("paseo:window:setFullscreen", fullscreen),
      isFullscreen: () => ipcRenderer.invoke("paseo:window:isFullscreen"),
      updateWindowControls: (update: {
        height?: number;
        backgroundColor?: string;
        foregroundColor?: string;
        trafficLightOffsetY?: number;
      }) => ipcRenderer.invoke("paseo:window:updateWindowControls", update),
      onResized: (handler: EventHandler): (() => void) => {
        const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
          handler(payload);
        };
        ipcRenderer.on("paseo:window:resized", listener);
        return () => {
          ipcRenderer.removeListener("paseo:window:resized", listener);
        };
      },
      setBadgeCount: (count?: number) => ipcRenderer.invoke("paseo:window:setBadgeCount", count),
    }),
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) => ipcRenderer.invoke("paseo:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("paseo:notification:isSupported"),
    sendNotification: (payload: { title: string; body?: string; data?: Record<string, unknown> }) =>
      ipcRenderer.invoke("paseo:notification:send", payload),
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("paseo:opener:openUrl", url),
    openLocalPath: (filePath: string, options?: { reveal?: boolean }) =>
      ipcRenderer.invoke("paseo:opener:openLocalPath", filePath, options),
  },
  editor: {
    listTargets: () => ipcRenderer.invoke("paseo:editor:listTargets"),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("paseo:editor:openTarget", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("paseo:menu:set-capturing-shortcut", capturing),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("paseo:browser:set-shortcut-policy", input),
    profilePartition: PASEO_BROWSER_PROFILE_PARTITION,
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("paseo:browser:register-attached", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: {
      workspaceId: string;
      browserId: string | null;
      isForeground?: boolean;
    }) => ipcRenderer.invoke("paseo:browser:set-workspace-active-browser", input),
    setBrowserPresented: (input: { browserId: string; presented: boolean }) =>
      ipcRenderer.invoke("paseo:browser:set-presented", input),
    autoCloseCheck: (browserIds: string[]) =>
      ipcRenderer.invoke("paseo:browser:auto-close-check", browserIds),
    recordAutoClose: (entries: unknown[]) =>
      ipcRenderer.invoke("paseo:browser:auto-close-record", entries),
    agentTabLimit: () => ipcRenderer.invoke("paseo:browser:agent-tab-limit"),
    discardArchivedWorkspaceTabs: (workspaceIds: string[]) =>
      ipcRenderer.invoke("paseo:browser:discard-archived-workspace-tabs", workspaceIds),
    listPopupTargets: (rootBrowserId: string) =>
      ipcRenderer.invoke("paseo:browser:list-popup-targets", rootBrowserId),
    presentPopupTarget: (input: {
      rootBrowserId: string;
      popupBrowserId: string | null;
      visible: boolean;
      bounds?: { x: number; y: number; width: number; height: number };
      focus?: boolean;
    }) => ipcRenderer.invoke("paseo:browser:present-popup-target", input),
    closePopupTarget: (input: {
      browserId: string;
      workspaceId: string;
      by?: "agent" | "person";
    }) => ipcRenderer.invoke("paseo:browser:close-popup-target", input),
    resizePopupTarget: (input: {
      browserId: string;
      workspaceId: string;
      width: number;
      height: number;
    }) => ipcRenderer.invoke("paseo:browser:resize-popup-target", input),
    popupTargetAction: (input: {
      browserId: string;
      action: "back" | "forward" | "reload" | "stop" | "navigate";
      url?: string;
    }) => ipcRenderer.invoke("paseo:browser:popup-target-action", input),
    focus: (browserId: string) => ipcRenderer.invoke("paseo:browser:focus", browserId),
    answerPressGuard: (reply: { token: string }) =>
      ipcRenderer.send("paseo:browser:press-guard-answer", reply),
    openDevTools: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:open-devtools", browserId),
    clearProfile: (legacyBrowserIds: string[]) =>
      ipcRenderer.invoke("paseo:browser:clear-profile", legacyBrowserIds),
    executeAutomationCommand: (request: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:browser:execute-automation-command", request),
    ping: () => ipcRenderer.invoke("paseo:browser:ping"),
    settleTabSize: (input: { browserId: string; width: number; height: number }) =>
      ipcRenderer.invoke("paseo:browser:settle-tab-size", input),
    watchPageDialogs: () => ipcRenderer.invoke("paseo:browser:watch-page-dialogs"),
    answerPageDialog: (input: {
      browserId: string;
      dialogId: string;
      accept: boolean;
      promptText?: string;
      forNavigation?: boolean;
    }) => ipcRenderer.invoke("paseo:browser:answer-page-dialog", input),
    watchPasskeyChoices: () => ipcRenderer.invoke("paseo:browser:watch-passkey-choices"),
    answerPasskeyChoice: (input: {
      browserId: string;
      choiceId: string;
      credentialId: string | null;
    }) => ipcRenderer.invoke("paseo:browser:answer-passkey-choice", input),
    onStreamFrame: (handler: EventHandler): (() => void) => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on("paseo:browser:stream-frame", listener);
      return () => {
        ipcRenderer.removeListener("paseo:browser:stream-frame", listener);
      };
    },
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("paseo:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("paseo:browser:copy-element", payload),
  },
});
