// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest";
import type { BackgroundWindow, InflightRequestTracker } from "./network-capture.js";
import {
  SETTLE_DOM_QUIET_MS,
  SETTLE_FIRST_SIGN_MS,
  SETTLE_NETWORK_QUIET_MS,
  watchPageSettle,
  type SettlePage,
} from "./page-settle.js";

// The page script runs against jsdom's document, so the MutationObserver is real; requests and
// loading are driven by the test.

class JsdomSettlePage implements SettlePage {
  public loading = false;
  public inflight = 0;
  public longOpen = 0;
  public sent = 0;
  public earlierBackground = 0;
  public readonly counted: BackgroundWindow[] = [];
  public trackerLost = false;
  public trackerReleased = false;
  public withNetwork = true;
  public trackerNeverAnswers = false;
  private navigationListener: ((url: string, sameDocument: boolean) => void) | null = null;
  private commitListener: ((url: string) => void) | null = null;
  /** The next script's document goes before it answers, and the script never does. */
  public losesNextScript = false;

  public isLoading(): boolean {
    return this.loading;
  }
  public isDestroyed(): boolean {
    return false;
  }
  public async executeJavaScript(code: string): Promise<unknown> {
    if (this.losesNextScript) {
      this.losesNextScript = false;
      return new Promise(() => undefined);
    }
    // Indirect eval runs the script in the global scope, where jsdom's window lives.
    return (0, eval)(code);
  }
  public onMainFrameNavigationStarted(
    listener: (url: string, sameDocument: boolean) => void,
  ): () => void {
    this.navigationListener = listener;
    return () => {
      this.navigationListener = null;
    };
  }
  public onMainFrameNavigated(listener: (url: string) => void): () => void {
    this.commitListener = listener;
    return () => {
      this.commitListener = null;
    };
  }
  public committed(): void {
    this.commitListener?.("https://a.test/next");
  }
  public navigationStarted(): void {
    this.navigationListener?.("https://a.test/next", false);
  }
  public getNetworkCapture() {
    if (!this.withNetwork) return undefined;
    return {
      trackInflightRequests: (): Promise<InflightRequestTracker> =>
        this.trackerNeverAnswers
          ? new Promise<InflightRequestTracker>(() => undefined)
          : Promise.resolve({
              inflight: () => this.inflight,
              requests: (counted) => {
                this.counted.push(counted);
                return {
                  waiting: this.inflight,
                  longOpen: this.longOpen,
                  sent: this.sent,
                  earlierBackground: this.earlierBackground,
                };
              },
              lost: () => this.trackerLost,
              release: async () => {
                this.trackerReleased = true;
              },
            }),
    };
  }
}

async function settle(page: JsdomSettlePage, timeoutMs: number, expectFirstSign = false) {
  const watch = await watchPageSettle(page, { observeDom: true });
  try {
    return await watch.settle({ deadline: Date.now() + timeoutMs, expectFirstSign });
  } finally {
    await watch.release();
  }
}

const timers: Array<ReturnType<typeof setTimeout>> = [];
function later(ms: number, run: () => void): void {
  timers.push(setTimeout(run, ms));
}
function every(ms: number, run: () => void): void {
  timers.push(setInterval(run, ms));
}

function show(html: string): void {
  document.body.innerHTML = html;
}
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  for (const timer of timers.splice(0)) clearTimeout(timer);
  document.body.innerHTML = "";
  delete (window as unknown as Record<symbol, unknown>)[
    Symbol.for("paseo.browser-automation.settle")
  ];
});

describe("page settle (delta 104)", () => {
  test("a quiet page settles in about the quiet window, well under a second", async () => {
    const page = new JsdomSettlePage();

    const outcome = await settle(page, 5_000);

    expect(outcome).toMatchObject({ settled: true });
    expect(outcome.networkWatched).toBeUndefined();
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(
      Math.max(SETTLE_DOM_QUIET_MS, SETTLE_NETWORK_QUIET_MS) - 50,
    );
    expect(outcome.elapsedMs).toBeLessThan(700);
    expect(page.trackerReleased).toBe(true);
  });

  test("a request in flight holds the settle until it ends and the page renders", async () => {
    const page = new JsdomSettlePage();
    page.inflight = 1;
    later(500, () => {
      page.inflight = 0;
      document.body.innerHTML = "<p>Loaded results</p>";
    });

    const outcome = await settle(page, 5_000);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(500 + SETTLE_DOM_QUIET_MS - 50);
  });

  test("a DOM that keeps changing settles once it stops", async () => {
    const page = new JsdomSettlePage();
    let count = 0;
    every(50, () => {
      if (count < 8) {
        count += 1;
        document.body.insertAdjacentHTML("beforeend", `<span>${count}</span>`);
      }
    });

    const outcome = await settle(page, 5_000);

    expect(outcome.settled).toBe(true);
    expect(count).toBe(8);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(400 + SETTLE_DOM_QUIET_MS - 50);
  });

  test("a page that never goes quiet ends at the bound and says what kept it busy", async () => {
    const page = new JsdomSettlePage();
    let tick = 0;
    every(40, () => {
      tick += 1;
      document.body.textContent = `tick ${tick}`;
    });

    const outcome = await settle(page, 600);

    expect(outcome.settled).toBe(false);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(600);
    expect(outcome.elapsedMs).toBeLessThan(900);
    expect(outcome.domChangedMsAgo).toBeLessThan(SETTLE_DOM_QUIET_MS);
  });

  test("never-ending requests end at the bound naming them", async () => {
    const page = new JsdomSettlePage();
    page.inflight = 2;

    const outcome = await settle(page, 400);

    expect(outcome).toMatchObject({ settled: false, inflightRequests: 2 });
    expect(outcome.domChangedMsAgo).toBeUndefined();
  });

  test("a navigation during the wait restarts it on the new document", async () => {
    const page = new JsdomSettlePage();
    later(150, () => {
      page.navigationStarted();
      page.loading = true;
    });
    later(600, () => {
      page.loading = false;
    });

    const outcome = await settle(page, 5_000);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(600 + SETTLE_NETWORK_QUIET_MS - 50);
  });

  test("a probe lost with the old document does not keep the new one from settling (delta 191)", async () => {
    const page = new JsdomSettlePage();
    later(100, () => {
      page.navigationStarted();
      page.losesNextScript = true;
      page.loading = true;
    });
    later(300, () => page.committed());
    later(400, () => {
      page.loading = false;
    });

    const outcome = await settle(page, 3_000);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeLessThan(1_500);
  });

  test("changes inside a same-origin iframe keep the page from settling", async () => {
    const page = new JsdomSettlePage();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const frameDocument = frame.contentDocument;
    expect(frameDocument).not.toBeNull();
    let tick = 0;
    every(40, () => {
      tick += 1;
      frameDocument!.body.textContent = `frame tick ${tick}`;
    });

    const outcome = await settle(page, 600);

    expect(outcome.settled).toBe(false);
  });

  test("a tab whose requests cannot be watched settles on loading and the DOM, and says so", async () => {
    const page = new JsdomSettlePage();
    page.withNetwork = false;

    expect(await settle(page, 2_000)).toMatchObject({ settled: true, networkWatched: false });

    const lost = new JsdomSettlePage();
    lost.trackerLost = true;
    lost.inflight = 3;
    expect(await settle(lost, 2_000)).toMatchObject({ settled: true, networkWatched: false });
  });

  test("a debugger that does not answer does not hold the action back", async () => {
    const page = new JsdomSettlePage();
    page.trackerNeverAnswers = true;
    const startedAt = Date.now();

    const watch = await watchPageSettle(page, { observeDom: true });
    const armedMs = Date.now() - startedAt;
    const outcome = await watch.settle({ deadline: Date.now() + 2_000 });
    await watch.release();

    expect(armedMs).toBeLessThan(1_300);
    expect(outcome).toMatchObject({ settled: true, networkWatched: false });
  });

  test("an aborted settle returns at once, not settled", async () => {
    const page = new JsdomSettlePage();
    page.inflight = 1;
    const abort = new AbortController();
    later(100, () => abort.abort());

    const watch = await watchPageSettle(page, { observeDom: true });
    const outcome = await watch.settle({ deadline: Date.now() + 5_000, signal: abort.signal });
    await watch.release();

    expect(outcome.settled).toBe(false);
    expect(outcome.elapsedMs).toBeLessThan(400);
  });

  test("attribute writes that change nothing let the page settle; a real change does not (delta 175)", async () => {
    document.body.innerHTML = '<div id="t" class="a"></div>';
    const target = document.getElementById("t") as HTMLElement;
    const page = new JsdomSettlePage();
    every(30, () => target.setAttribute("class", "a"));
    expect((await settle(page, 1_500)).settled).toBe(true);

    let on = false;
    every(30, () => {
      on = !on;
      target.setAttribute("class", on ? "b" : "a");
    });
    expect((await settle(page, 600)).settled).toBe(false);
  });

  test("an attribute changed and changed back at once still counts as a change (delta 175)", async () => {
    document.body.innerHTML = '<div id="t" class="a"></div>';
    const target = document.getElementById("t") as HTMLElement;
    every(30, () => {
      target.setAttribute("class", "b");
      target.setAttribute("class", "a");
    });
    expect((await settle(new JsdomSettlePage(), 600)).settled).toBe(false);
  });

  test("text and styles written over and over let the page settle; a new style does not (delta 182)", async () => {
    document.body.innerHTML = '<div id="t">same</div>';
    const target = document.getElementById("t") as HTMLElement;
    const text = target.firstChild as Text;
    let tick = 0;
    every(30, () => {
      tick += 1;
      text.data = "same";
      target.style.opacity = tick % 2 ? "0.4" : "1";
    });
    expect((await settle(new JsdomSettlePage(), 1_500)).settled).toBe(true);

    every(30, () => {
      target.style.height = `${tick}px`;
    });
    expect((await settle(new JsdomSettlePage(), 600)).settled).toBe(false);
  });

  test("a request answered between two samples restarts the quiet window (delta 182)", async () => {
    const page = new JsdomSettlePage();
    later(150, () => {
      page.sent += 1;
    });

    const outcome = await settle(page, 5_000);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(150 + SETTLE_NETWORK_QUIET_MS - 30);
  });

  test("a request that is open for long is named, not waited for (delta 182)", async () => {
    const page = new JsdomSettlePage();
    page.longOpen = 1;

    expect(await settle(page, 2_000)).toMatchObject({ settled: true, inflightRequests: 1 });
  });

  test("a parsed page that only still loads pictures settles; one waiting for a script does not (delta 182)", async () => {
    const page = new JsdomSettlePage();
    page.loading = true;
    let readyState = "interactive";
    const ended: Array<{ name: string }> = [];
    Object.defineProperty(document, "readyState", { configurable: true, get: () => readyState });
    const getEntriesByType = performance.getEntriesByType;
    let parsedMsAgo = 5_000;
    performance.getEntriesByType = (type) =>
      (type === "navigation"
        ? [{ domInteractive: performance.now() - parsedMsAgo }]
        : ended) as unknown as PerformanceEntryList;
    try {
      show('<img src="https://shop.test/a.png"><p>9,000 won</p>');
      expect(await settle(page, 2_000)).toMatchObject({ settled: true });

      show('<iframe src="https://shop.test/list"></iframe>');
      expect(await settle(page, 500)).toMatchObject({ settled: false, loading: true });
      ended.push({ name: "https://shop.test/list" });
      expect((await settle(page, 2_000)).settled).toBe(true);

      // Its load event may still come, and build more of the page.
      parsedMsAgo = 0;
      expect((await settle(page, 500)).settled).toBe(false);
      parsedMsAgo = 5_000;
      readyState = "loading";
      expect((await settle(page, 500)).settled).toBe(false);
    } finally {
      performance.getEntriesByType = getEntriesByType;
      delete (document as unknown as Record<string, unknown>).readyState;
    }
  });

  test("background requests count until the action answered, and never for a plain wait (delta 182)", async () => {
    const page = new JsdomSettlePage();
    const watch = await watchPageSettle(page, { observeDom: true, beforeAction: true });
    const answeredAt = Date.now();
    await watch.settle({ deadline: Date.now() + 2_000 });
    expect(page.counted.at(-1)?.from).toBeLessThanOrEqual(answeredAt);
    expect(page.counted.at(-1)?.to).toBeGreaterThanOrEqual(answeredAt);

    await settle(page, 2_000);
    expect(page.counted.at(-1)).toEqual({ from: 0, to: 0 });
  });

  test("a page held by a dialog is armed without the full wait (delta 182)", async () => {
    const page = new JsdomSettlePage();
    page.trackerNeverAnswers = true;
    const startedAt = Date.now();

    await watchPageSettle(page, { observeDom: false, pageBlocked: true });

    expect(Date.now() - startedAt).toBeLessThan(300);
  });

  test("a page too busy to answer is not settled on its last report (delta 182)", async () => {
    const page = new JsdomSettlePage();
    page.inflight = 1;
    const run = page.executeJavaScript.bind(page);
    let blockedUntil = 0;
    page.executeJavaScript = async (code) => {
      const wait = blockedUntil - Date.now();
      if (wait > 0) await pause(wait);
      return run(code);
    };
    // The answer arrives, but the page gets to it only 600 ms later.
    later(400, () => {
      blockedUntil = Date.now() + 600;
    });
    later(460, () => {
      page.inflight = 0;
    });
    later(990, () => show("<p>Rows</p>"));

    const outcome = await settle(page, 5_000);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(990 + SETTLE_DOM_QUIET_MS - 50);
  });

  test("a page whose next frame is late gets time for it, but not for ever (delta 182)", async () => {
    const page = new JsdomSettlePage();
    const original = window.requestAnimationFrame;
    try {
      window.requestAnimationFrame = () => 0;
      const outcome = await settle(page, 5_000);
      expect(outcome.settled).toBe(true);
      expect(outcome.elapsedMs).toBeGreaterThanOrEqual(600);
      expect(outcome.elapsedMs).toBeLessThan(1_200);
    } finally {
      window.requestAnimationFrame = original;
    }
  });

  test("without a visible effect: is watched for a request the page sends a second later", async () => {
    const page = new JsdomSettlePage();
    later(1_000, () => {
      page.sent += 1;
      page.inflight = 1;
    });
    later(1_200, () => {
      page.inflight = 0;
      document.body.innerHTML = "<p>Page 2</p>";
    });

    const outcome = await settle(page, 5_000, true);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(1_200 + SETTLE_DOM_QUIET_MS - 50);
    expect(document.body.textContent).toBe("Page 2");
  });

  test("without a visible effect: waits for a prefetch that was already open, which only such an action does", async () => {
    const page = new JsdomSettlePage();
    page.earlierBackground = 1;
    expect((await settle(page, 5_000)).elapsedMs).toBeLessThan(700);

    later(2_000, () => {
      page.earlierBackground = 0;
    });
    later(2_100, () => show("<p>View 3</p>"));
    const outcome = await settle(page, 5_000, true);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(2_100 + SETTLE_DOM_QUIET_MS - 50);
  });

  test("without a visible effect: does not take changes from before a dialog held the page for a sign", async () => {
    const page = new JsdomSettlePage();
    const earlier = await watchPageSettle(page, { observeDom: true });
    document.body.innerHTML = "<p>Before the confirm</p>";
    await pause(60);
    await earlier.release();

    const watch = await watchPageSettle(page, { observeDom: false, pageBlocked: true });
    later(700, () => show("<p>Archived</p>"));
    const outcome = await watch.settle({ deadline: Date.now() + 5_000, expectFirstSign: true });

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(700 + SETTLE_DOM_QUIET_MS - 50);
  });

  test("without a visible effect: settles as usual once new content appears", async () => {
    const page = new JsdomSettlePage();
    later(100, () => {
      document.body.innerHTML = "<p>Done</p>";
    });

    const outcome = await settle(page, 5_000, true);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeLessThan(900);
  });

  test("without a visible effect: settles after the first-sign wait when nothing ever comes", async () => {
    const outcome = await settle(new JsdomSettlePage(), 5_000, true);

    expect(outcome.settled).toBe(true);
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(SETTLE_FIRST_SIGN_MS - 30);
    expect(outcome.elapsedMs).toBeLessThan(SETTLE_FIRST_SIGN_MS + 500);
  });
});
