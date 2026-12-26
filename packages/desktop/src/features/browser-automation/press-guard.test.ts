import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  PressGuard,
  PRESS_GUARD_EVENT,
  type PressReport,
  type PressRequest,
} from "./press-guard.js";

interface Payload {
  kind: string;
  token: string;
  browserId: string;
  windowFocused: boolean;
}

/** An app page that answers every request at once. */
class FakeHost {
  public readonly sent: Payload[] = [];
  public answer: unknown = { ok: true, ownPage: false };
  public silent = false;
  public guard!: PressGuard;
  public constructor(public readonly id = 7) {}
  public isDestroyed(): boolean {
    return false;
  }
  public send(channel: string, payload: unknown): void {
    expect(channel).toBe(PRESS_GUARD_EVENT);
    const request = payload as Payload;
    this.sent.push(request);
    if (this.silent) return;
    this.guard.receive(
      this.id,
      request.kind === "end"
        ? { token: request.token, ended: { awayMs: 1, restored: true } }
        : { token: request.token, answer: this.answer },
    );
  }
  public kinds(): string[] {
    return this.sent.map((request) => request.kind);
  }
}

function setUp() {
  const guard = new PressGuard();
  const host = new FakeHost();
  host.guard = guard;
  const presses: string[] = [];
  const reports: PressReport[] = [];
  const request = (over: Partial<PressRequest> = {}): PressRequest => ({
    host,
    browserId: "tab",
    windowFocused: () => true,
    press: async ({ stillQuiet }) => {
      if (!stillQuiet()) return false;
      presses.push("press");
      return true;
    },
    onDone: (report) => reports.push(report),
    ...over,
  });
  return { guard, host, presses, reports, request };
}

describe("PressGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("asks, presses, and tells the page it is over, also when the press throws", async () => {
    const { guard, host, presses, reports, request } = setUp();
    await expect(guard.run(request())).resolves.toEqual({ pressed: true });
    expect(presses).toEqual(["press"]);
    expect(host.kinds()).toEqual(["begin", "end"]);
    expect(host.sent[1]?.token).toBe(host.sent[0]?.token);
    expect(reports).toEqual([{ awayMs: 1, restored: true }]);

    const failing = request({ press: () => Promise.reject(new Error("tab gone")) });
    await expect(guard.run(failing)).rejects.toThrow("tab gone");
    expect(host.kinds()).toEqual(["begin", "end", "begin", "end"]);
  });

  test("no press for a second after a key, even one that arrives while the page is asked", async () => {
    const { guard, host, presses, request } = setUp();
    guard.notePersonKey(host.id);
    vi.advanceTimersByTime(999);
    await expect(guard.run(request())).resolves.toEqual({ pressed: false, reason: "typing" });
    expect(host.sent).toEqual([]);

    vi.advanceTimersByTime(1);
    const typedMeanwhile = request({
      press: async ({ stillQuiet }) => {
        guard.notePersonKey(host.id);
        return stillQuiet();
      },
    });
    await expect(guard.run(typedMeanwhile)).resolves.toEqual({ pressed: false, reason: "typing" });
    expect(host.kinds()).toEqual(["begin", "end"]);
    expect(presses).toEqual([]);
    // Another window's typing does not hold this one.
    guard.notePersonKey(99);
    vi.advanceTimersByTime(1_000);
    guard.notePersonKey(99);
    await expect(guard.run(request())).resolves.toEqual({ pressed: true });
  });

  test("passes the page's refusal on and never presses", async () => {
    const { guard, host, presses, request } = setUp();
    host.answer = { ok: false, reason: "composing" };
    await expect(guard.run(request())).resolves.toEqual({ pressed: false, reason: "composing" });
    expect(host.kinds()).toEqual(["begin"]);
    expect(presses).toEqual([]);
  });

  test("a page that does not answer is no permission, and is told to stand down", async () => {
    const { guard, host, presses, request } = setUp();
    host.silent = true;
    const outcome = guard.run(request());
    await vi.advanceTimersByTimeAsync(500);
    await expect(outcome).resolves.toEqual({ pressed: false, reason: "unavailable" });
    expect(host.kinds()).toEqual(["begin", "end"]);
    expect(presses).toEqual([]);
  });

  test("ignores an answer from another window", async () => {
    const { guard, host, request } = setUp();
    host.silent = true;
    const outcome = guard.run(request());
    await vi.advanceTimersByTimeAsync(0);
    guard.receive(99, { token: host.sent[0]?.token, answer: { ok: true, ownPage: false } });
    await vi.advanceTimersByTimeAsync(500);
    await expect(outcome).resolves.toEqual({ pressed: false, reason: "unavailable" });
  });

  test("one press at a time in a window", async () => {
    const { guard, host, request } = setUp();
    let finish: (done: boolean) => void = () => {};
    const first = guard.run(
      request({ press: () => new Promise<boolean>((resolve) => (finish = resolve)) }),
    );
    const second = guard.run(request());
    await vi.advanceTimersByTimeAsync(10);
    expect(host.kinds()).toEqual(["begin"]);
    finish(true);
    await expect(first).resolves.toEqual({ pressed: true });
    await expect(second).resolves.toEqual({ pressed: true });
    expect(host.kinds()).toEqual(["begin", "end", "begin", "end"]);
  });

  test("waits for a free moment up to the limit, and not at all in another tab", async () => {
    const { guard, host, request } = setUp();
    guard.notePersonKey(host.id);
    const quiet = guard.waitForQuiet(request(), 1_500);
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(quiet).resolves.toBe(true);

    host.answer = { ok: false, reason: "composing" };
    const busy = guard.waitForQuiet(request(), 1_500);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(busy).resolves.toBe(false);

    host.answer = { ok: false, reason: "other-page" };
    await expect(guard.waitForQuiet(request(), 1_500)).resolves.toBe(false);
  });
});
