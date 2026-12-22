import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const electron = vi.hoisted(() => ({
  guests: new Map<number, { id: number; isDestroyed(): boolean; getOSProcessId(): number }>(),
}));

vi.mock("electron", () => ({
  webContents: {
    fromId: (id: number) => electron.guests.get(id) ?? null,
    getAllWebContents: () => [...electron.guests.values()],
  },
}));
vi.mock("electron-log/main", () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// The tab freezes after two seconds unused, so a test sees what the page itself says was edited.
vi.stubEnv("PASEO_BROWSER_TAB_LIFECYCLE_MS", "1000,2000");
// Before the import: the tab lifecycle keeps the clock it finds when the module loads.
vi.useFakeTimers();
const {
  addPaseoBrowserFreezeExemption,
  getPaseoBrowserCloseBlocks,
  getPaseoBrowserTabLifecycle,
  markPaseoBrowserEdited,
  preparePaseoBrowserWebContents,
  registerAttachedPaseoBrowser,
  runPaseoBrowserCommandAs,
  setPaseoBrowserPresented,
  trackPaseoBrowserDownload,
  unregisterPaseoBrowser,
} = await import("./index.js");

const HOST_ID = 9_000;
const renderer = { id: HOST_ID, isDestroyed: () => false };
const profileSession = {};
const TAB = "tab";
let nextId = 1;

class FakeGuest {
  public readonly id = nextId++;
  public readonly hostWebContents = renderer;
  public readonly session = profileSession;
  public readonly debugger = {
    isAttached: () => true,
    attach: () => {},
    sendCommand: async () => ({}),
  };
  public audible = false;
  /** What the page's own edit watch says. */
  public pageEdited: boolean | null = false;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  public isDestroyed(): boolean {
    return false;
  }
  public getOSProcessId(): number {
    return this.id;
  }
  public isLoading(): boolean {
    return false;
  }
  public isCurrentlyAudible(): boolean {
    return this.audible;
  }
  public isCrashed(): boolean {
    return false;
  }
  public setBackgroundThrottling(): void {}
  public forcefullyCrashRenderer(): void {}
  public reload(): void {}
  public async executeJavaScriptInIsolatedWorld(): Promise<unknown> {
    return this.pageEdited;
  }
  public on(event: string, listener: (...args: never[]) => void): this {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener as (...args: unknown[]) => void);
    this.listeners.set(event, listeners);
    return this;
  }
  public once(event: string, listener: (...args: never[]) => void): this {
    return this.on(event, listener);
  }
  public removeListener(): this {
    return this;
  }
  public emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener({}, ...args);
  }
}

afterAll(() => {
  vi.useRealTimers();
});

describe("what keeps an agent's tab open (delta 98, delta 175)", () => {
  let guest: FakeGuest;

  beforeEach(() => {
    guest = new FakeGuest();
    electron.guests.set(guest.id, guest);
    preparePaseoBrowserWebContents(guest, { discardable: true });
    registerAttachedPaseoBrowser({
      browserId: TAB,
      workspaceId: "ws",
      webContentsId: guest.id,
      sender: renderer,
      profileSession,
      findWebContents: () => guest,
    });
  });

  afterEach(() => {
    setPaseoBrowserPresented({ hostWebContentsId: HOST_ID, browserId: TAB, presented: false });
    unregisterPaseoBrowser(TAB);
    guest.emit("destroyed");
    electron.guests.clear();
  });

  const nothing = async () => {};
  const runCommand = (by: "agent" | "person") =>
    getPaseoBrowserTabLifecycle().runAwake(guest.id, () =>
      runPaseoBrowserCommandAs(guest.id, by, nothing),
    );
  const block = () => getPaseoBrowserCloseBlocks([TAB])[TAB];
  const typeKey = () => guest.emit("before-input-event", { type: "keyDown", key: "a" });

  test("nothing keeps an untouched tab", () => {
    expect(block()).toBeNull();
  });

  test("input only an agent made is told apart from a person's", async () => {
    markPaseoBrowserEdited(guest.id, "agent");
    await runPaseoBrowserCommandAs(guest.id, "agent", async () => typeKey());
    expect(block()).toBe("edited-by-agent");
    typeKey();
    expect(block()).toBe("edited");
    // The agent typing again does not take the person's input over.
    markPaseoBrowserEdited(guest.id, "agent");
    expect(block()).toBe("edited");
    guest.emit("did-navigate");
    expect(block()).toBeNull();
  });

  test("input from the phone is a person's", () => {
    markPaseoBrowserEdited(guest.id, "agent");
    markPaseoBrowserEdited(guest.id, "person");
    expect(block()).toBe("edited");
  });

  test.each([
    { who: "an agent", reach: "agent", edited: true, expected: "edited-by-agent" },
    { who: "nobody known", reach: "none", edited: true, expected: "edited" },
    {
      who: "an agent, then a person on the phone",
      reach: "both",
      edited: true,
      expected: "edited",
    },
    { who: "an agent, then a person at the pane", reach: "pane", edited: true, expected: "edited" },
    { who: "an agent, page unknown", reach: "agent", edited: null, expected: "edited" },
    { who: "an agent, not edited", reach: "agent", edited: false, expected: null },
  ])(
    "an edit only the page knows of, tab used by $who: $expected",
    async ({ reach, edited, expected }) => {
      guest.pageEdited = edited;
      const lifecycle = getPaseoBrowserTabLifecycle();
      if (reach !== "none") await runCommand("agent");
      if (reach === "both") await runCommand("person");
      if (reach === "pane") {
        for (const presented of [true, false]) {
          setPaseoBrowserPresented({ hostWebContentsId: HOST_ID, browserId: TAB, presented });
        }
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(lifecycle.getState(guest.id)).toBe("frozen");
      expect(block()).toBe(expected);
    },
  );

  test("every other reason comes before the agent's own input", () => {
    markPaseoBrowserEdited(guest.id, "agent");
    guest.audible = true;
    expect(block()).toBe("audible");
    guest.audible = false;
    const finishDownload = trackPaseoBrowserDownload(guest.id);
    expect(block()).toBe("downloading");
    finishDownload();
    const release = getPaseoBrowserTabLifecycle().hold(guest.id);
    expect(block()).toBe("held");
    release();
    let exempt = true;
    addPaseoBrowserFreezeExemption(() => exempt);
    expect(block()).toBe("freeze-exempt");
    exempt = false;
    setPaseoBrowserPresented({ hostWebContentsId: HOST_ID, browserId: TAB, presented: true });
    expect(block()).toBe("presented");
    setPaseoBrowserPresented({ hostWebContentsId: HOST_ID, browserId: TAB, presented: false });
    expect(block()).toBe("edited-by-agent");
  });
});
