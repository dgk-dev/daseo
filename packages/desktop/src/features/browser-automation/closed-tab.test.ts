import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runUntilTabCloses } from "./closed-tab.js";
import type { AutomationCommandPayload } from "./service.js";

class FakeContents extends EventEmitter {
  private destroyed = false;
  public isDestroyed = () => this.destroyed;
  public destroy(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }
}

const CLOSED = {
  requestId: "req",
  ok: false,
  error: {
    code: "browser_tab_not_found",
    message: "The tab was closed while this command ran.",
    retryable: false,
  },
};
const DONE: AutomationCommandPayload = {
  requestId: "req",
  ok: true,
  result: { command: "wait", browserId: "11111111-1111-4111-8111-111111111111", matched: "text" },
};

describe("a command whose tab closes while it runs (delta 176)", () => {
  let contents: FakeContents;
  beforeEach(() => {
    vi.useFakeTimers();
    contents = new FakeContents();
  });
  afterEach(() => {
    vi.useRealTimers();
    expect(contents.listenerCount("destroyed")).toBe(0);
  });
  const run = (work: () => Promise<AutomationCommandPayload>) =>
    runUntilTabCloses({ contents, requestId: "req", run: work });

  test("says so instead of Electron's error, or of a failure the closing caused", async () => {
    const thrown = run(async () => {
      contents.destroy();
      throw new TypeError("Object has been destroyed");
    });
    await expect(thrown).resolves.toEqual(CLOSED);
    const failed = run(async () => ({
      requestId: "req",
      ok: false,
      error: { code: "browser_timeout", message: "Timed out", retryable: true },
    }));
    await expect(failed).resolves.toEqual(CLOSED);
  });

  test("answers soon when the page's script never does", async () => {
    const answer = run(() => new Promise(() => {}));
    contents.destroy();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(answer).resolves.toEqual(CLOSED);
  });

  test("keeps the answer of a command that succeeded, and errors of a tab that is open", async () => {
    await expect(run(async () => Promise.reject(new Error("page failed")))).rejects.toThrow(
      "page failed",
    );
    const answer = run(async () => {
      contents.destroy();
      return DONE;
    });
    await expect(answer).resolves.toEqual(DONE);
  });
});
