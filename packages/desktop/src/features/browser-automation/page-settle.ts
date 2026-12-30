// Daseo delta 104. "Settled" means: the tab is not loading, no request it sent is in flight for
// SETTLE_NETWORK_QUIET_MS, and the DOM (the document, same-origin frames, open shadow roots) has
// not changed for SETTLE_DOM_QUIET_MS with document.readyState "complete". Both windows run at the
// same time, so a page that is already quiet settles in about 200 ms.
//
// The network window is shorter than networkidle's 500 ms (Playwright's value). That window has to
// bridge the gap between one request ending and the next starting; here every request sent after
// the watch was armed is counted while in flight, a chained request starts from the previous
// response's handler within a few milliseconds, and content that arrives re-arms the DOM window.
// Requests sent before arming are not counted: an action sent with `snapshot` arms before the
// action, and a page load is covered by waiting for the tab to stop loading.
//
// Daseo delta 182. Not counted: streams, beacons, and what the page fetches in the background (a
// menu's prefetches), except what an action sent before it answered, since a click can wait on the
// prefetch its own pointer started, and, for a click that showed no effect, those already open. A request open for 10 s is no longer waited for, and the
// outcome says so. Nor are pictures, media, fonts, and answers the page cannot read, once the
// document is parsed. Both windows stay at 200 ms: 150 ms would save 50 ms and lose the page whose
// click sends its request 150 ms later.

import type {
  BackgroundWindow,
  InflightRequestTracker,
  NetworkCaptureControl,
} from "./network-capture.js";

export const SETTLE_NETWORK_QUIET_MS = 200;
export const SETTLE_DOM_QUIET_MS = 200;
const SETTLE_POLL_INTERVAL_MS = 25;
// Arming waits at most this long for the debugger's Network.enable and the page observer; a tab
// that does not answer is watched without them rather than holding the action back.
const SETTLE_ARM_TIMEOUT_MS = 1_000;
// A page blocked by its dialog answers no Network.enable; a tab already being watched arms at once.
const SETTLE_ARM_BLOCKED_TIMEOUT_MS = 50;
/**
 * Daseo delta 182: how much longer a click that showed no effect is watched for its first sign (a
 * request, new content, a load). With the click's own 500 ms this covers a page that starts its
 * request up to 2 s later; two quiet windows alone called such a page settled with the old list.
 */
export const SETTLE_FIRST_SIGN_MS = 1_500;
// Daseo delta 182. Many pages show an answer in an animation frame. One that has drawn none for this
// long may still have it to show, and gets a little more time; a page that draws nothing at all
// (its window hidden, nothing holding it) is not held longer than that.
const SETTLE_RECENT_FRAME_MS = 150;
const SETTLE_LATE_FRAME_WAIT_MS = 500;
// Pages build more in their load event, which their pictures hold back; a page that still loads
// only pictures this long after it was parsed is taken as loaded.
const SETTLE_LOAD_EVENT_WAIT_MS = 1_500;

export interface SettlePage {
  isLoading(): boolean;
  isDestroyed(): boolean;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  onMainFrameNavigationStarted?(listener: (url: string, sameDocument: boolean) => void): () => void;
  onMainFrameNavigated?(listener: (url: string) => void): () => void;
  getNetworkCapture?(): Pick<NetworkCaptureControl, "trackInflightRequests">;
}

export interface PageSettleOutcome {
  settled: boolean;
  elapsedMs: number;
  /** What was still going on at the deadline; absent when settled, but for `inflightRequests`. */
  loading?: true;
  /** When settled: requests open so long that they were not waited for (a long poll). */
  inflightRequests?: number;
  domChangedMsAgo?: number;
  /** False when the tab's requests could not be watched, so only loading and the DOM counted. */
  networkWatched?: false;
}

export interface PageSettleWatch {
  /** Waits until the page settles, the deadline passes, or `signal` aborts (not settled). */
  settle(input: PageSettleInput): Promise<PageSettleOutcome>;
  release(): Promise<void>;
}

export interface PageSettleInput {
  deadline: number;
  signal?: AbortSignal;
  /** The action showed no effect yet: wait up to SETTLE_FIRST_SIGN_MS for the first sign of one. */
  expectFirstSign?: boolean;
}

interface PageDomState {
  quietMs: number;
  readyState: string;
  /** Batches of added, removed, or rewritten content since the observer started. */
  contentChanges: number;
  /** The document was parsed a while ago, and all its scripts, style sheets, and frames have come. */
  onlyPicturesLeft: boolean;
  /** Since the page last drew a frame. */
  frameAgeMs: number;
  /** When the host asked for this report. */
  askedAt: number;
}

/**
 * Starts watching the page's requests (and, with `observeDom`, its DOM) now, so that what an
 * action about to run sends is counted. Release the watch when done.
 */
export async function watchPageSettle(
  page: SettlePage,
  options: {
    observeDom: boolean;
    /** An action runs between arming and settling, so its own background requests count. */
    beforeAction?: boolean;
    /** A dialog holds the page, which answers nothing until it is closed. */
    pageBlocked?: boolean;
  },
): Promise<PageSettleWatch> {
  const tracker = await armInflightTracker(
    page,
    options.pageBlocked ? SETTLE_ARM_BLOCKED_TIMEOUT_MS : SETTLE_ARM_TIMEOUT_MS,
  );
  let armedDom: PageDomState | null = null;
  if (options.observeDom) {
    armedDom = await withinMs(
      page.executeJavaScript(SETTLE_PAGE_SCRIPT),
      SETTLE_ARM_TIMEOUT_MS,
    ).then(
      (value) => readDomState(value, Date.now()),
      () => null,
    );
  }
  const armedAt = Date.now();
  const requestsSentAtArm = tracker?.requests({ from: 0, to: 0 }).sent ?? 0;
  let released = false;
  return {
    settle: (input) =>
      settlePage({
        page,
        tracker,
        armed: { at: armedAt, requestsSent: requestsSentAtArm, dom: armedDom },
        counted: options.beforeAction ? { from: armedAt, to: Date.now() } : { from: 0, to: 0 },
        ...input,
      }),
    release: async () => {
      if (released) return;
      released = true;
      await tracker?.release().catch(() => undefined);
    },
  };
}

async function armInflightTracker(
  page: SettlePage,
  timeoutMs: number,
): Promise<InflightRequestTracker | null> {
  const capture = page.getNetworkCapture?.();
  if (!capture) return null;
  const tracking = capture.trackInflightRequests();
  try {
    return await withinMs(tracking, timeoutMs);
  } catch {
    // A late tracker still counts as a watcher of the Network domain until released.
    void tracking.then((late) => late.release()).catch(() => undefined);
    return null;
  }
}

interface ArmedState {
  at: number;
  requestsSent: number;
  /** Null when the page could not be asked: it was loading, or a dialog held it. */
  dom: PageDomState | null;
}

async function settlePage(
  input: PageSettleInput & {
    page: SettlePage;
    tracker: InflightRequestTracker | null;
    armed: ArmedState;
    /** The background requests waited for: those the action itself sent. */
    counted: BackgroundWindow;
  },
): Promise<PageSettleOutcome> {
  const { page, deadline, signal, armed } = input;
  const startedAt = Date.now();
  const dom = new PageDomProbe(page);
  const network = new NetworkQuiet(page, input);
  let waitingForSign = input.expectFirstSign === true;
  const frames = new LateFrames();
  // A navigation restarts the network window; the new document's observer restarts the DOM one.
  const stopNavigationWatch = page.onMainFrameNavigationStarted?.(() => {
    waitingForSign = false;
    network.reset();
    dom.reset();
  });
  // Delta 191: a question the old document still had is lost with it.
  const stopCommitWatch = page.onMainFrameNavigated?.(() => dom.reset());
  try {
    for (;;) {
      const now = Date.now();
      dom.poll();
      const state = dom.current();
      const sample = network.sample(now, { waitingForSign, state });
      waitingForSign &&= !firstSignSettled({ armed, sample, state, now, startedAt });
      if (!waitingForSign && isQuiet(sample, state, now) && frames.drawn(state, now)) {
        return {
          settled: true,
          elapsedMs: now - startedAt,
          ...(sample.longOpen > 0 ? { inflightRequests: sample.longOpen } : {}),
          ...network.watchedField(),
        };
      }
      if (now >= deadline || signal?.aborted || page.isDestroyed()) {
        return unsettledOutcome({ elapsedMs: now - startedAt, sample, state, network });
      }
      await delay(Math.min(SETTLE_POLL_INTERVAL_MS, Math.max(0, deadline - now)));
    }
  } finally {
    stopNavigationWatch?.();
    stopCommitWatch?.();
  }
}

interface SignInput {
  armed: ArmedState;
  sample: NetworkSample;
  state: PageDomState | null;
  now: number;
}

/**
 * The first sign came, or its time is over. A menu press can show a page whose prefetch was
 * already under way, sending nothing itself, so an open one from before is waited for.
 */
function firstSignSettled(input: SignInput & { startedAt: number }): boolean {
  const overdue = input.now - input.startedAt >= SETTLE_FIRST_SIGN_MS;
  return (overdue && input.sample.earlierBackground === 0) || showsSign(input);
}

/** Whether the page did anything since the watch was armed: a load, a request, or new content. */
function showsSign(input: SignInput): boolean {
  const { armed, sample, state } = input;
  if (sample.loading || sample.sent > armed.requestsSent) return true;
  if (state === null) return false;
  if (armed.dom) return state.contentChanges !== armed.dom.contentChanges;
  // The page was blocked when the watch was armed: only its last change can be dated.
  return state.contentChanges > 0 && state.quietMs < input.now - armed.at;
}

interface NetworkSample {
  loading: boolean;
  inflight: number;
  /** Requests open for so long that they no longer count as in flight. */
  longOpen: number;
  sent: number;
  /** Open background requests from before the action. */
  earlierBackground: number;
  /** How long the tab has been neither loading nor waiting on a request; 0 while it is. */
  quietMs: number;
}

/**
 * Loading and requests in flight, and since when neither has been the case. A document that only
 * still loads pictures, media, or fonts counts as loaded: it has all its text, and a shop page can
 * keep a picture open for ever.
 */
class NetworkQuiet {
  private quietSince: number | null = null;
  private lastSent: number | null = null;

  public constructor(
    private readonly page: SettlePage,
    private readonly watch: { tracker: InflightRequestTracker | null; counted: BackgroundWindow },
  ) {}

  public watched(): boolean {
    return this.watch.tracker !== null && !this.watch.tracker.lost();
  }

  public watchedField(): { networkWatched?: false } {
    return this.watched() ? {} : { networkWatched: false };
  }

  public reset(): void {
    this.quietSince = null;
  }

  public sample(
    now: number,
    seen: { waitingForSign: boolean; state: PageDomState | null },
  ): NetworkSample {
    const { tracker, counted } = this.watch;
    const counts =
      tracker !== null && this.watched()
        ? tracker.requests(counted)
        : { waiting: 0, longOpen: 0, sent: 0, earlierBackground: 0 };
    const inflight = counts.waiting + (seen.waitingForSign ? counts.earlierBackground : 0);
    const loading = this.page.isLoading() && seen.state?.onlyPicturesLeft !== true;
    const report = {
      loading,
      inflight,
      longOpen: counts.longOpen,
      sent: counts.sent,
      earlierBackground: counts.earlierBackground,
    };
    // A request answered between two samples still restarts the window.
    const sentSinceLast = this.lastSent !== null && counts.sent !== this.lastSent;
    this.lastSent = counts.sent;
    if (loading || inflight > 0) {
      this.quietSince = null;
      return { ...report, quietMs: 0 };
    }
    if (sentSinceLast) this.quietSince = now;
    this.quietSince ??= now;
    return { ...report, quietMs: now - this.quietSince };
  }
}

/**
 * Both windows have passed, by a report asked for after the requests had been quiet: a page too
 * busy to answer a newer question may not have handled its last response yet, and its old report
 * says nothing of that.
 */
function isQuiet(
  sample: NetworkSample,
  state: PageDomState | null,
  now: number,
): state is PageDomState {
  return (
    state !== null &&
    sample.quietMs >= SETTLE_NETWORK_QUIET_MS &&
    state.askedAt >= now - sample.quietMs + SETTLE_NETWORK_QUIET_MS &&
    (state.readyState === "complete" || state.onlyPicturesLeft) &&
    state.quietMs >= SETTLE_DOM_QUIET_MS
  );
}

/** Whether a quiet page has drawn lately, or had SETTLE_LATE_FRAME_WAIT_MS to. */
class LateFrames {
  private waitingSince: number | null = null;

  public drawn(state: PageDomState, now: number): boolean {
    if (state.frameAgeMs <= SETTLE_RECENT_FRAME_MS) return true;
    this.waitingSince ??= now;
    return now - this.waitingSince >= SETTLE_LATE_FRAME_WAIT_MS;
  }
}

function unsettledOutcome(input: {
  elapsedMs: number;
  sample: NetworkSample;
  state: PageDomState | null;
  network: NetworkQuiet;
}): PageSettleOutcome {
  const { sample, state } = input;
  const networkQuiet = !sample.loading && sample.inflight === 0;
  return {
    settled: false,
    elapsedMs: input.elapsedMs,
    ...(sample.loading ? { loading: true as const } : {}),
    ...(sample.inflight > 0 ? { inflightRequests: sample.inflight } : {}),
    ...(networkQuiet && state ? { domChangedMsAgo: state.quietMs } : {}),
    ...input.network.watchedField(),
  };
}

/**
 * The page's latest DOM report; one probe in flight at a time, so a busy page is not flooded. A
 * reset leaves the running one behind, whether or not it ever answers.
 */
class PageDomProbe {
  private state: PageDomState | null = null;
  private generation = 0;
  /** The generation of the probe in flight. */
  private probing: number | null = null;

  public constructor(private readonly page: SettlePage) {}

  public current(): PageDomState | null {
    return this.state;
  }

  public reset(): void {
    this.state = null;
    this.generation += 1;
  }

  public poll(): void {
    if (this.probing === this.generation) return;
    this.probing = this.generation;
    void this.probe(this.generation);
  }

  private async probe(generation: number): Promise<void> {
    let state: PageDomState | null = null;
    const askedAt = Date.now();
    try {
      state = readDomState(await this.page.executeJavaScript(SETTLE_PAGE_SCRIPT), askedAt);
    } catch {
      // A page that went away mid-probe reports nothing; the next probe asks the new one.
    }
    // A report started before a navigation or load describes the old document.
    if (generation !== this.generation) return;
    this.probing = null;
    this.state = state;
  }
}

function readDomState(value: unknown, askedAt: number): PageDomState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.quietMs !== "number" || typeof record.readyState !== "string") {
    return null;
  }
  return {
    quietMs: record.quietMs,
    readyState: record.readyState,
    contentChanges: typeof record.contentChanges === "number" ? record.contentChanges : 0,
    onlyPicturesLeft: record.onlyPicturesLeft === true,
    frameAgeMs: typeof record.frameAgeMs === "number" ? record.frameAgeMs : 0,
    askedAt,
  };
}

/**
 * Installs one MutationObserver per document the first time it runs (childList, attributes, and
 * text, over the document, its same-origin frames, and open shadow roots), and reports how long
 * ago anything changed. The observer lives on the window under a symbol, so it ends with the
 * document; a new document starts a new observer and a new quiet window.
 */
export const SETTLE_PAGE_SCRIPT = String.raw`(() => {
  const key = Symbol.for('paseo.browser-automation.settle');
  let watch = window[key];
  if (!watch || !(watch.observed instanceof WeakSet)) {
    watch = {
      lastChange: performance.now(),
      contentChanges: 0,
      lastFrame: performance.now(),
      frameAsked: false,
      observed: new WeakSet(),
      styles: new WeakMap(),
      observer: null,
      observe: null,
    };
    const observeShadowRoots = (root, budget) => {
      const stack = [root];
      while (stack.length > 0 && budget > 0) {
        const node = stack.pop();
        budget -= 1;
        if (node.shadowRoot) {
          watch.observe(node.shadowRoot);
          stack.push(...node.shadowRoot.children);
        }
        stack.push(...node.children);
      }
    };
    watch.observe = (root) => {
      if (!root || watch.observed.has(root)) return;
      watch.observed.add(root);
      try {
        watch.observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeOldValue: true,
          characterData: true,
          characterDataOldValue: true,
        });
      } catch {}
    };
    // A style that returns to a value the element already had is an animation going round (a
    // blinking dot, a marquee), not the page still building.
    const newStyle = (element, value, before) => {
      let seen = watch.styles.get(element);
      if (!seen || seen.size > 200) watch.styles.set(element, seen = new Set());
      seen.add(before);
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    };
    // An attribute or text written with the value it already has changes nothing on the page.
    const changesPage = (record) => {
      if (record.type === 'characterData') return record.target.data !== record.oldValue;
      if (record.type !== 'attributes') return true;
      const value = record.target.getAttributeNS(record.attributeNamespace, record.attributeName);
      if (value === record.oldValue) return false;
      return record.attributeName !== 'style' || newStyle(record.target, value, record.oldValue);
    };
    watch.observer = new MutationObserver((records) => {
      const changes = records.filter(changesPage);
      if (changes.length === 0) return;
      watch.lastChange = performance.now();
      if (changes.some((record) => record.type !== 'attributes')) watch.contentChanges += 1;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) observeShadowRoots(node, 2000);
        }
      }
    });
    Object.defineProperty(window, key, { configurable: true, enumerable: false, value: watch });
    watch.observe(document);
    if (document.documentElement) observeShadowRoots(document.documentElement, 20000);
  }
  for (const frame of document.querySelectorAll('iframe, frame')) {
    let doc = null;
    try {
      doc = frame.contentDocument;
    } catch {}
    if (doc && doc.defaultView && !watch.observed.has(doc)) {
      watch.observe(doc);
      watch.lastChange = performance.now();
    }
  }
  // The load event is late: whether everything but pictures has come. The
  // browser lists a script, style sheet, or frame here once it has ended, well or not.
  const onlyPicturesLeft = () => {
    if (document.readyState !== 'interactive') return false;
    const [navigation] = performance.getEntriesByType('navigation');
    if (!navigation || performance.now() - navigation.domInteractive < ${SETTLE_LOAD_EVENT_WAIT_MS}) return false;
    const ended = performance.getEntriesByType('resource');
    if (ended.length >= 250) return false;
    const urls = new Set(ended.map((entry) => entry.name));
    const needed = document.querySelectorAll('script[src], link[rel~="stylesheet"][href], iframe[src]:not([loading="lazy"]), frame[src]');
    return Array.from(needed).every((element) => {
      const url = String(element.src || element.href).split('#')[0];
      return !/^https?:/.test(url) || urls.has(url);
    });
  };
  // Runs in the page's next frame, after what the page itself asked for before this.
  if (!watch.frameAsked) {
    watch.frameAsked = true;
    requestAnimationFrame(() => {
      watch.frameAsked = false;
      watch.lastFrame = performance.now();
    });
  }
  return {
    onlyPicturesLeft: onlyPicturesLeft(),
    frameAgeMs: Math.max(0, Math.round(performance.now() - watch.lastFrame)),
    quietMs: Math.max(0, Math.round(performance.now() - watch.lastChange)),
    readyState: document.readyState,
    contentChanges: watch.contentChanges,
  };
})()`;

async function withinMs<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
