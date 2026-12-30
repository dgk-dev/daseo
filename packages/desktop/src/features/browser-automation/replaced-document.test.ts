import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  askAgainWhenReplaced,
  documentNumber,
  DocumentReplacedError,
  REPLACED_DOCUMENT_GRACE_MS,
  runInDocument,
} from "./replaced-document.js";

const FRAMES = [
  { frameTreeNodeId: 1, processId: 10, routingId: 1 },
  { frameTreeNodeId: 7, processId: 11, routingId: 4 },
  { frameTreeNodeId: 8, processId: 11, routingId: 5 },
];

class FakeSource {
  public readonly mainFrame = { framesInSubtree: FRAMES };
  public readonly listeners = new Map<string, Array<(...args: never[]) => void>>();
  public addListener(event: string, listener: (...args: never[]) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  private emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (...values: unknown[]) => void)({}, ...args);
    }
  }
  public commitPage(url: string): void {
    this.emit("did-frame-navigate", url, 200, "OK", true, 10, 1);
    this.emit("did-navigate", url, 200, "OK");
  }
  public commitFrame(url: string, processId: number, routingId: number): void {
    this.emit("did-frame-navigate", url, 200, "OK", false, processId, routingId);
  }
}

const never = () => new Promise<never>(() => {});

/** What became of a script, looked at without waiting for it. */
function track(script: Promise<unknown>): { outcome: unknown } {
  const seen: { outcome: unknown } = { outcome: "running" };
  script.then(
    (value) => (seen.outcome = value),
    (error: unknown) => (seen.outcome = error),
  );
  return seen;
}

describe("a page script whose document is replaced (delta 191)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("ends with the new address once the grace is over, and is started once", async () => {
    const tab = new FakeSource();
    const start = vi.fn(never);
    const script = track(runInDocument(tab, start));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(script.outcome).toBe("running");

    tab.commitPage("https://a.test/next");
    await vi.advanceTimersByTimeAsync(REPLACED_DOCUMENT_GRACE_MS - 1);
    expect(script.outcome).toBe("running");
    await vi.advanceTimersByTimeAsync(1);

    expect(script.outcome).toBeInstanceOf(DocumentReplacedError);
    expect(script.outcome).toMatchObject({ url: "https://a.test/next", owner: "page" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("an answer sent just before the old document went still counts", async () => {
    const tab = new FakeSource();
    let answer: (value: string) => void = () => {};
    const script = track(runInDocument(tab, () => new Promise((resolve) => (answer = resolve))));
    tab.commitPage("https://a.test/next");
    await vi.advanceTimersByTimeAsync(100);
    answer("old page");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(script.outcome).toBe("old page");
  });

  test("a script started after the commit belongs to the new document", async () => {
    const tab = new FakeSource();
    expect(documentNumber(tab)).toBe(0);
    tab.commitPage("https://a.test/next");
    expect(documentNumber(tab)).toBe(1);
    const script = track(runInDocument(tab, never));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(script.outcome).toBe("running");
  });

  test("a frame's new document ends that frame's script only; the page's ends them all", async () => {
    const tab = new FakeSource();
    const page = track(runInDocument(tab, never));
    const moved = track(runInDocument(tab, never, 7));
    const other = track(runInDocument(tab, never, 8));

    tab.commitFrame("https://pay.test/step-2", 11, 4);
    await vi.advanceTimersByTimeAsync(REPLACED_DOCUMENT_GRACE_MS);
    expect(moved.outcome).toMatchObject({ url: "https://pay.test/step-2", owner: "frame" });
    expect([page.outcome, other.outcome]).toEqual(["running", "running"]);
    expect(documentNumber(tab)).toBe(0);

    tab.commitPage("https://a.test/next");
    await vi.advanceTimersByTimeAsync(REPLACED_DOCUMENT_GRACE_MS);
    expect(page.outcome).toMatchObject({ owner: "page" });
    expect(other.outcome).toMatchObject({ owner: "frame" });
  });

  test("one listener serves a tab, however many scripts run in it", async () => {
    const tab = new FakeSource();
    for (let index = 0; index < 30; index += 1) await runInDocument(tab, async () => index);
    expect(tab.listeners.get("did-navigate")).toHaveLength(1);
    expect(tab.listeners.get("did-frame-navigate")).toHaveLength(1);
  });

  test("a question is asked again once, and any other failure is not", async () => {
    const replaced = new DocumentReplacedError("https://a.test/next");
    const answersThen = vi.fn().mockRejectedValueOnce(replaced).mockResolvedValue("new page");
    await expect(askAgainWhenReplaced(answersThen)).resolves.toBe("new page");
    const always = vi.fn().mockRejectedValue(replaced);
    await expect(askAgainWhenReplaced(always)).rejects.toBe(replaced);
    expect(always).toHaveBeenCalledTimes(2);
    const broken = vi.fn().mockRejectedValue(new Error("no"));
    await expect(askAgainWhenReplaced(broken)).rejects.toThrow("no");
    expect(broken).toHaveBeenCalledTimes(1);
  });
});
