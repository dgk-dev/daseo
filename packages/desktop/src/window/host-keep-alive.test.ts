import { describe, expect, it } from "vitest";

import {
  createLastWindowKeepAlive,
  createRendererCrashRecovery,
  findHiddenMainWindow,
  type KeepAliveWindow,
} from "./host-keep-alive";

class FakeWindow implements KeepAliveWindow {
  public destroyed = false;
  public fullScreen = false;
  public visible = true;
  public minimized = false;
  public hidden = 0;
  private leaveFullScreen: (() => void) | null = null;

  isDestroyed(): boolean {
    return this.destroyed;
  }
  isFullScreen(): boolean {
    return this.fullScreen;
  }
  setFullScreen(flag: boolean): void {
    this.fullScreen = flag;
  }
  hide(): void {
    this.hidden += 1;
    this.visible = false;
  }
  show(): void {
    this.visible = true;
  }
  isVisible(): boolean {
    return this.visible;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  once(_event: "leave-full-screen", listener: () => void): unknown {
    this.leaveFullScreen = listener;
    return this;
  }
  finishLeavingFullScreen(): void {
    const listener = this.leaveFullScreen;
    this.leaveFullScreen = null;
    listener?.();
  }
}

function closeEvent(): { preventDefault(): void; prevented: boolean } {
  const event = {
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

describe("createLastWindowKeepAlive", () => {
  it("hides the last macOS window instead of closing it, so its renderer stays connected", () => {
    const keepAlive = createLastWindowKeepAlive({
      platform: "darwin",
      countOtherMainWindows: () => 0,
    });
    const window = new FakeWindow();
    const event = closeEvent();

    keepAlive.handleClose(window, event);

    expect(event.prevented).toBe(true);
    expect(window.hidden).toBe(1);
  });

  it("closes a window normally while another main window exists", () => {
    const keepAlive = createLastWindowKeepAlive({
      platform: "darwin",
      countOtherMainWindows: () => 1,
    });
    const window = new FakeWindow();
    const event = closeEvent();

    keepAlive.handleClose(window, event);

    expect(event.prevented).toBe(false);
    expect(window.hidden).toBe(0);
  });

  it("lets every window close once the app is quitting", () => {
    const keepAlive = createLastWindowKeepAlive({
      platform: "darwin",
      countOtherMainWindows: () => 0,
    });
    keepAlive.markQuitting();
    const event = closeEvent();

    keepAlive.handleClose(new FakeWindow(), event);

    expect(event.prevented).toBe(false);
  });

  it("leaves other platforms alone, where the last window quits the app", () => {
    for (const platform of ["win32", "linux"] as const) {
      const keepAlive = createLastWindowKeepAlive({ platform, countOtherMainWindows: () => 0 });
      const event = closeEvent();
      keepAlive.handleClose(new FakeWindow(), event);
      expect(event.prevented).toBe(false);
    }
  });

  it("leaves full screen before hiding, so no empty Space stays behind", () => {
    const keepAlive = createLastWindowKeepAlive({
      platform: "darwin",
      countOtherMainWindows: () => 0,
    });
    const window = new FakeWindow();
    window.fullScreen = true;
    const event = closeEvent();

    keepAlive.handleClose(window, event);
    expect(event.prevented).toBe(true);
    expect(window.fullScreen).toBe(false);
    expect(window.hidden).toBe(0);

    window.finishLeavingFullScreen();
    expect(window.hidden).toBe(1);
  });
});

describe("findHiddenMainWindow", () => {
  it("finds the hidden window and skips visible, minimized and destroyed ones", () => {
    const visible = new FakeWindow();
    const minimized = new FakeWindow();
    minimized.visible = false;
    minimized.minimized = true;
    const destroyed = new FakeWindow();
    destroyed.visible = false;
    destroyed.destroyed = true;
    const hidden = new FakeWindow();
    hidden.visible = false;

    expect(findHiddenMainWindow([visible, minimized, destroyed, hidden])).toBe(hidden);
    expect(findHiddenMainWindow([visible, minimized])).toBeNull();
  });
});

describe("createRendererCrashRecovery", () => {
  function setup() {
    const clock = { now: 0 };
    const scheduled: Array<() => void> = [];
    const state = { destroyed: false, reloads: 0 };
    const warnings: string[] = [];
    const recovery = createRendererCrashRecovery({
      isDestroyed: () => state.destroyed,
      reload: () => {
        state.reloads += 1;
      },
      now: () => clock.now,
      schedule: (callback) => {
        scheduled.push(callback);
      },
      log: { info: () => undefined, warn: (message) => warnings.push(message) },
    });
    const runScheduled = () => {
      for (const callback of scheduled.splice(0)) callback();
    };
    return { clock, state, warnings, recovery, runScheduled };
  }

  it("reloads a window whose renderer died", () => {
    const { state, recovery, runScheduled } = setup();

    recovery.handleGone("crashed");
    runScheduled();

    expect(state.reloads).toBe(1);
  });

  it("stops after three reloads in ten minutes and starts again after", () => {
    const { clock, state, warnings, recovery, runScheduled } = setup();

    for (let index = 0; index < 4; index += 1) {
      recovery.handleGone("crashed");
      runScheduled();
      clock.now += 60_000;
    }
    expect(state.reloads).toBe(3);
    expect(warnings).toHaveLength(1);

    clock.now += 10 * 60_000;
    recovery.handleGone("oom");
    runScheduled();
    expect(state.reloads).toBe(4);
  });

  it("does nothing for a window that is already destroyed", () => {
    const { state, recovery, runScheduled } = setup();
    state.destroyed = true;

    recovery.handleGone("killed");
    runScheduled();

    expect(state.reloads).toBe(0);
  });
});
