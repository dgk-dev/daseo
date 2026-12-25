// Daseo delta 182. Every command on a tab runs under this hold. A browser tab is drawn inside the app window's own page. When macOS hides that
// window (the display sleeps, or another window covers it completely) the app page stops drawing:
// the tab's page still runs and animates, but a tab opened meanwhile never gets a surface to copy
// ("not painted yet" after 5 s), a new size never reaches the tab although the resize answered
// success, and a CSS transition stands still, so a panel that slides in never arrives. While a hold runs, the app page is captured one pixel at a time with `stayHidden`, which
// makes Chromium draw a page that stays hidden: `document.visibilityState`, focus, and the display
// do not change, so the app itself notices nothing and no monitor lights up.

const ONE_PIXEL = { x: 0, y: 0, width: 1, height: 1 };
// Two captures overlap, so the page is never without one between two of them.
const OVERLAPPING_CAPTURES = 2;
const FIRST_FRAME_WAIT_MS = 1_000;
const FAILED_CAPTURE_RETRY_MS = 50;
const VISIBILITY_ANSWER_MS = 250;
// Between an agent's commands the page goes on drawing, so what one of them started can finish.
const LINGER_MS = 1_000;

export interface HostPaintTarget {
  readonly id: number;
  isDestroyed(): boolean;
  capturePage(rect: typeof ONE_PIXEL, options: { stayHidden: boolean }): Promise<unknown>;
  readonly mainFrame: { executeJavaScript(code: string, userGesture?: boolean): Promise<unknown> };
}

interface HeldHost {
  holds: number;
  pumps: number;
  firstFrame: Promise<void>;
}

export class HostPaintHolds {
  private readonly hosts = new Map<number, HeldHost>();
  private readonly lingerMs: number;

  public constructor(options: { lingerMs?: number } = {}) {
    this.lingerMs = options.lingerMs ?? LINGER_MS;
  }

  /** Runs `task` with the tab's host page drawing; a host on screen draws by itself. */
  public async run<T>(
    host: HostPaintTarget | null | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    if (!host || host.isDestroyed() || !(await isHidden(host))) return task();
    const held = this.hold(host);
    try {
      await Promise.race([held.firstFrame, delay(FIRST_FRAME_WAIT_MS)]);
      return await task();
    } finally {
      setTimeout(() => {
        held.holds -= 1;
        this.forgetIdle(host.id, held);
      }, this.lingerMs);
    }
  }

  private hold(host: HostPaintTarget): HeldHost {
    let held = this.hosts.get(host.id);
    if (!held) {
      held = { holds: 0, pumps: 0, firstFrame: Promise.resolve() };
      this.hosts.set(host.id, held);
    }
    held.holds += 1;
    if (held.pumps === 0) {
      let markDrawn = () => {};
      held.firstFrame = new Promise((resolve) => {
        markDrawn = resolve;
      });
      for (let index = 0; index < OVERLAPPING_CAPTURES; index += 1) {
        void this.pump(host, held, markDrawn);
      }
    }
    return held;
  }

  /**
   * Captures one after another while a hold runs, and calls `markDrawn` with each picture. A
   * capture that waits for a frame keeps the page drawing until it has one, so it is left to finish.
   */
  private async pump(host: HostPaintTarget, held: HeldHost, markDrawn: () => void): Promise<void> {
    held.pumps += 1;
    while (held.holds > 0 && !host.isDestroyed()) {
      try {
        await host.capturePage(ONE_PIXEL, { stayHidden: true });
        markDrawn();
      } catch {
        await delay(FAILED_CAPTURE_RETRY_MS);
      }
    }
    held.pumps -= 1;
    this.forgetIdle(host.id, held);
  }

  private forgetIdle(hostId: number, held: HeldHost): void {
    if (held.holds === 0 && held.pumps === 0 && this.hosts.get(hostId) === held) {
      this.hosts.delete(hostId);
    }
  }
}

async function isHidden(host: HostPaintTarget): Promise<boolean> {
  try {
    const state = await Promise.race([
      host.mainFrame.executeJavaScript("document.visibilityState", false),
      delay(VISIBILITY_ANSWER_MS),
    ]);
    return state === "hidden";
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
