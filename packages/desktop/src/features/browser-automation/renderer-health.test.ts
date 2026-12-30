import { describe, expect, test } from "vitest";
import {
  PageNotRespondingError,
  RendererHealthMonitor,
  describeRendererHealth,
  type RendererHealthContents,
  pagesInSameProcess,
} from "./renderer-health.js";
import { DocumentReplacedError } from "./replaced-document.js";

type Listener = (...args: unknown[]) => void;

class FakeGuest implements RendererHealthContents {
  public busy = false;
  public destroyed = false;
  public scripts: string[] = [];
  private readonly listeners = new Map<string, Listener[]>();
  private readonly held: Array<() => void> = [];
  public readonly mainFrame = {
    executeJavaScript: (code: string): Promise<unknown> => {
      this.scripts.push(code);
      if (this.busy) {
        return new Promise((resolve) => this.held.push(() => resolve(code === "0" ? 0 : "late")));
      }
      return Promise.resolve(code === "0" ? 0 : "done");
    },
  };

  public constructor(public readonly id: number) {}

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public on(event: string, listener: Listener): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  public addListener(event: string, listener: (...args: never[]) => void): void {
    this.on(event, listener as Listener);
  }

  public once(event: string, listener: Listener): void {
    this.on(event, listener);
  }

  public emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  public unblock(): void {
    this.busy = false;
    for (const release of this.held.splice(0)) release();
  }
}

function monitor(options: { discarded?: Set<number> } = {}) {
  return new RendererHealthMonitor({
    checkAfterMs: 20,
    pingTimeoutMs: 10,
    precheckTimeoutMs: 15,
    isIntentionalCrash: (id) => options.discarded?.has(id) === true,
  });
}

describe("RendererHealthMonitor", () => {
  test("a page waiting on its own dialog is not called busy (delta 93)", async () => {
    const waiting = new Set<number>([7]);
    const health = new RendererHealthMonitor({
      checkAfterMs: 20,
      pingTimeoutMs: 10,
      precheckTimeoutMs: 15,
      isWaitingOnDialog: (id) => waiting.has(id),
    });
    const guest = new FakeGuest(7);
    health.observe(guest);
    guest.busy = true;

    expect(await health.blockingHealth(7)).toBeNull();
    const script = health.runPageScript(guest, "click()", undefined, "tab A");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(health.get(7)).toBeNull();
    // The dialog is answered and the page runs on.
    waiting.delete(7);
    guest.unblock();
    await expect(script).resolves.toBe("late");
  });

  test("a page script on a busy page fails with not responding instead of waiting", async () => {
    const health = monitor();
    const guest = new FakeGuest(1);
    health.observe(guest);
    guest.busy = true;
    const started = Date.now();
    await expect(health.runPageScript(guest, "snapshot()", undefined, "tab A")).rejects.toThrow(
      PageNotRespondingError,
    );
    expect(Date.now() - started).toBeLessThan(500);
    expect(health.get(1)).toMatchObject({ state: "not_responding" });

    // The next command checks once and fails at once while the page stays busy.
    expect(await health.blockingHealth(1)).toMatchObject({ state: "not_responding" });
    // Once the page answers again, commands run.
    guest.unblock();
    expect(await health.blockingHealth(1)).toBeNull();
    await expect(health.runPageScript(guest, "click()", undefined, "tab A")).resolves.toBe("done");
  });

  test("the check before a command fails a busy page at once and passes a healthy one", async () => {
    const health = monitor();
    const guest = new FakeGuest(5);
    health.observe(guest);
    expect(await health.blockingHealth(5)).toBeNull();
    guest.busy = true;
    const started = Date.now();
    expect(await health.blockingHealth(5)).toMatchObject({ state: "not_responding" });
    expect(Date.now() - started).toBeLessThan(200);
    expect(guest.scripts).toEqual(["0", "0"]);
    // A tab the monitor never saw is not blocked.
    expect(await health.blockingHealth(99)).toBeNull();
  });

  test("a page that is replaced while it is checked is not a busy one (delta 191)", async () => {
    const health = new RendererHealthMonitor({ checkAfterMs: 20, precheckTimeoutMs: 3_000 });
    const guest = new FakeGuest(6);
    health.observe(guest);
    guest.busy = true;
    const check = health.blockingHealth(6);
    const script = health.runPageScript(guest, "snapshot()", undefined, "tab A");
    guest.busy = false;
    guest.emit("did-navigate", {}, "https://a.test/next");
    await expect(script).rejects.toThrow(DocumentReplacedError);
    await expect(check).resolves.toBeNull();
    // Nothing watches the lost script any longer.
    const asked = guest.scripts.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(guest.scripts).toHaveLength(asked);
    expect(health.get(6)).toBeNull();
  });

  test("a slow script whose page still answers keeps running", async () => {
    const health = monitor();
    const guest = new FakeGuest(2);
    health.observe(guest);
    let finish: (value: unknown) => void = () => {};
    guest.mainFrame.executeJavaScript = (code: string) =>
      code === "0"
        ? Promise.resolve(0)
        : new Promise((resolve) => {
            finish = resolve;
          });
    const running = health.runPageScript(guest, "await fetch()", undefined, "tab B");
    await new Promise((resolve) => setTimeout(resolve, 70));
    finish("fetched");
    await expect(running).resolves.toBe("fetched");
    expect(health.get(2)).toBeNull();
  });

  test("a crash is reported until the page loads again; a discard is not a crash", async () => {
    const discarded = new Set<number>();
    const health = monitor({ discarded });
    const guest = new FakeGuest(3);
    health.observe(guest);
    guest.emit("render-process-gone", {}, { reason: "oom", exitCode: 9 });
    const crashed = await health.blockingHealth(3);
    expect(crashed).toEqual({ state: "crashed", reason: "oom", exitCode: 9 });
    expect(describeRendererHealth("b-1", crashed!)).toBe(
      "The renderer of tab b-1 crashed (oom, exit code 9). browser_reload reopens the page.",
    );
    guest.emit("did-start-loading");
    expect(health.get(3)).toBeNull();

    discarded.add(3);
    guest.emit("render-process-gone", {}, { reason: "killed" });
    expect(health.get(3)).toBeNull();
  });

  test("Electron's unresponsive and responsive events are honoured too", () => {
    const health = monitor();
    const guest = new FakeGuest(4);
    health.observe(guest);
    guest.emit("unresponsive");
    expect(health.get(4)).toMatchObject({ state: "not_responding" });
    guest.emit("responsive");
    expect(health.get(4)).toBeNull();
    expect(describeRendererHealth("b-4", { state: "not_responding", since: 0 })).toContain(
      "Try browser_reload, or close the tab with browser_close_tab.",
    );
  });
});

describe("pagesInSameProcess (delta 190)", () => {
  const page = (id: number, pid: number, framePids: number[] = [], hostId?: number) => ({
    id,
    hostWebContents: hostId === undefined ? null : { id: hostId },
    isDestroyed: () => false,
    getOSProcessId: () => pid,
    mainFrame: {
      detached: false,
      framesInSubtree: [pid, ...framePids].map((osProcessId) => ({ detached: false, osProcessId })),
    },
  });
  // What Electron does once a frame's process ended (measured with 45.8.2).
  const disposed = (): never => {
    throw new Error("Render frame was disposed before WebFrameMain could be accessed");
  };

  test("finds another tab and an iframe of another tab in the process, and no one else", () => {
    const stuck = page(1, 100);
    const sameSiteTab = page(2, 100);
    const embedsIt = page(3, 200, [100]);
    const other = page(4, 300, [301]);
    expect(pagesInSameProcess(stuck, [stuck, sameSiteTab, embedsIt, other])).toEqual([
      sameSiteTab,
      embedsIt,
    ]);
    expect(pagesInSameProcess(stuck, [stuck, other])).toEqual([]);
    // Electron lists a tab's frames under the app window it is embedded in, too.
    const tab = page(5, 500, [], 9);
    expect(pagesInSameProcess(tab, [tab, page(9, 900, [500])])).toEqual([]);
  });

  test("passes over a discarded tab and a dead iframe, and still finds who shares the process", () => {
    const stuck = page(1, 100);
    const discarded = {
      ...page(2, 0),
      mainFrame: {
        detached: true,
        get framesInSubtree() {
          return disposed();
        },
      },
    };
    const deadFrame = {
      detached: true,
      get osProcessId() {
        return disposed();
      },
    };
    const deadIframe = {
      ...page(3, 300),
      mainFrame: { detached: false, framesInSubtree: [deadFrame] },
    };
    const embedsIt = page(4, 200, [100]);
    expect(pagesInSameProcess(stuck, [discarded, deadIframe, stuck])).toEqual([]);
    expect(pagesInSameProcess(stuck, [discarded, deadIframe, stuck, embedsIt])).toEqual([embedsIt]);
  });
});
