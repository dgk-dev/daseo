// Daseo delta 170. The app window's renderer is the daemon client and the agents' browser
// automation host. On macOS closing the last window ends that renderer while the app keeps
// running, so every `browser_*` tool answers `browser_no_host` until someone reopens a window.
// That happened on 2026-12-16 from 18:12 to 20:45 KST: one click on the close button, then a dock
// click 2.5 hours later. These helpers keep the renderer alive instead.

const CRASH_RELOAD_DELAY_MS = 1_000;
const CRASH_RELOAD_WINDOW_MS = 10 * 60_000;
const MAX_CRASH_RELOADS_PER_WINDOW = 3;

export interface KeepAliveCloseEvent {
  preventDefault(): void;
}

export interface KeepAliveWindow {
  isDestroyed(): boolean;
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  hide(): void;
  once(event: "leave-full-screen", listener: () => void): unknown;
}

export interface LastWindowKeepAlive {
  /** Answers a main window's `close`: the last one on macOS is hidden, not destroyed. */
  handleClose(window: KeepAliveWindow, event: KeepAliveCloseEvent): void;
  /** The app is quitting (`before-quit`, `before-quit-for-update`): windows close for real. */
  markQuitting(): void;
}

export function createLastWindowKeepAlive(input: {
  platform: NodeJS.Platform;
  /** Main app windows other than this one that still exist, shown or hidden. */
  countOtherMainWindows: (window: KeepAliveWindow) => number;
}): LastWindowKeepAlive {
  let quitting = false;
  return {
    handleClose(window, event) {
      // Other platforms quit with their last window (`window-all-closed`).
      if (input.platform !== "darwin" || quitting || window.isDestroyed()) return;
      if (input.countOtherMainWindows(window) > 0) return;
      event.preventDefault();
      if (window.isFullScreen()) {
        // Hiding a full-screen window leaves an empty Space behind; leave full screen first.
        window.once("leave-full-screen", () => {
          if (!window.isDestroyed()) window.hide();
        });
        window.setFullScreen(false);
        return;
      }
      window.hide();
    },
    markQuitting() {
      quitting = true;
    },
  };
}

export interface ReopenableWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  show(): void;
}

/** The main window a close hid, which the dock click (`activate`) shows again. */
export function findHiddenMainWindow<T extends ReopenableWindow>(windows: Iterable<T>): T | null {
  for (const window of windows) {
    if (!window.isDestroyed() && !window.isVisible() && !window.isMinimized()) return window;
  }
  return null;
}

export interface RendererCrashRecovery {
  /** Called on the main window's `render-process-gone`. */
  handleGone(reason: string): void;
}

/**
 * A main window whose renderer died is reloaded, so the daemon connection and the browser host
 * come back without anyone at the Mac. A renderer that keeps dying is left alone after three
 * reloads in ten minutes rather than reloaded in a loop.
 */
export function createRendererCrashRecovery(input: {
  isDestroyed: () => boolean;
  reload: () => void;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => void;
  log: {
    info(message: string, data: Record<string, unknown>): void;
    warn(message: string, data: Record<string, unknown>): void;
  };
}): RendererCrashRecovery {
  const now = input.now ?? Date.now;
  const schedule = input.schedule ?? ((callback, delayMs) => void setTimeout(callback, delayMs));
  let reloads: number[] = [];
  return {
    handleGone(reason) {
      if (input.isDestroyed()) return;
      const at = now();
      reloads = reloads.filter((reloadedAt) => at - reloadedAt < CRASH_RELOAD_WINDOW_MS);
      if (reloads.length >= MAX_CRASH_RELOADS_PER_WINDOW) {
        input.log.warn("[window] renderer gone again; not reloading", {
          reason,
          reloadsInWindow: reloads.length,
        });
        return;
      }
      reloads.push(at);
      input.log.info("[window] renderer gone; reloading", { reason, attempt: reloads.length });
      schedule(() => {
        if (!input.isDestroyed()) input.reload();
      }, CRASH_RELOAD_DELAY_MS);
    },
  };
}
