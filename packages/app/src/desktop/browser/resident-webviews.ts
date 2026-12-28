import {
  getDesktopHost,
  type DesktopAttachedBrowserRegistration,
  type DesktopBrowserBridge,
} from "@/desktop/host";
import type { BrowserViewport } from "@/desktop/browser/store";
import { WEB_SURFACE_PLANE } from "@/lib/overlay-root";
import { useBrowserProvenanceStore } from "@/desktop/browser/provenance";
import { logBrowserTabStage, type BrowserTabStageFields } from "@/desktop/browser/tab-stage-log";

const RESIDENT_BROWSER_HOST_ID = "paseo-browser-resident-webviews";
const BROWSER_ID_ATTRIBUTE = "data-paseo-browser-id";
const BROWSER_SURFACE_ATTRIBUTE = "data-paseo-browser-surface";
const RESIDENT_VIEWPORT_WIDTH = 1280;
const RESIDENT_VIEWPORT_HEIGHT = 800;

const residentWebviewsByBrowserId = new Map<string, HTMLElement>();
const residentSurfacesByBrowserId = new Map<string, HTMLElement>();
const residentWebviewSizesByBrowserId = new Map<string, { width: number; height: number }>();
const reportedPresentationByBrowserId = new Map<string, boolean>();

interface BrowserWebviewElement extends HTMLElement {
  src: string;
  getWebContentsId(): number;
}

interface BrowserWebviewIdentity {
  browserId: string;
  workspaceId: string;
}

export interface BrowserWebviewProfileHost {
  profilePartition: string;
  registerAttachedBrowser(input: DesktopAttachedBrowserRegistration): Promise<void>;
}

function isAttachedBrowserBridge(
  browser: DesktopBrowserBridge | undefined,
): browser is BrowserWebviewProfileHost {
  return (
    browser !== undefined &&
    typeof browser.profilePartition === "string" &&
    browser.profilePartition.startsWith("persist:") &&
    typeof browser.registerAttachedBrowser === "function"
  );
}

function getBrowserBridge(override?: BrowserWebviewProfileHost): BrowserWebviewProfileHost {
  if (override) {
    return override;
  }
  const browser = getDesktopHost()?.browser;
  if (!isAttachedBrowserBridge(browser)) {
    throw new Error("Electron browser profile bridge is unavailable");
  }
  return browser;
}

/**
 * Daseo delta 123: where a tab's registration with main stands. browser_new_tab waits on this
 * instead of polling list_tabs, and names the stage when it gives up.
 */
export type BrowserRegistrationStage =
  | "waiting-for-attach"
  | "waiting-for-identity"
  | "registering"
  | "registered"
  | "identity-unavailable"
  | "rejected"
  | "removed";

export type BrowserRegistrationResult =
  | { ok: true; stage: "registered"; elapsedMs: number }
  | {
      ok: false;
      stage: Exclude<BrowserRegistrationStage, "registered">;
      reason: string;
      elapsedMs: number;
    };

interface BrowserRegistrationRecord {
  stage: BrowserRegistrationStage;
  startedAt: number;
  reason: string | null;
  /** Bumped by every did-attach: an older attempt's late answer is ignored. */
  attempt: number;
  waiters: Set<() => void>;
}

const registrationsByBrowserId = new Map<string, BrowserRegistrationRecord>();

// Electron 44 makes getWebContentsId legal one task after did-attach (measured in the capture
// harness group `tab-reliability`: not in the did-attach handler or its microtask, yes in a
// setTimeout 0). Before delta 123 the identity was read again only at the guest's first
// dom-ready, so a tab whose first document was slow (Search Console) could not register within
// browser_new_tab's 5 s and was rolled back. The retries stop at the first success.
const IDENTITY_RETRY_DELAYS_MS = [0, 16, 50, 100, 250, 500, 1000, 2000] as const;

function registrationRecord(browserId: string): BrowserRegistrationRecord {
  let record = registrationsByBrowserId.get(browserId);
  if (!record) {
    record = {
      stage: "waiting-for-attach",
      startedAt: Date.now(),
      reason: null,
      attempt: 0,
      waiters: new Set(),
    };
    registrationsByBrowserId.set(browserId, record);
  }
  return record;
}

function setRegistrationStage(
  browserId: string,
  record: BrowserRegistrationRecord,
  stage: BrowserRegistrationStage,
  fields: BrowserTabStageFields = {},
): void {
  record.stage = stage;
  if (stage === "identity-unavailable" || stage === "rejected" || stage === "removed") {
    record.reason = typeof fields.reason === "string" ? fields.reason : stage;
  } else {
    record.reason = null;
  }
  logBrowserTabStage(stage, { browserId, ms: Date.now() - record.startedAt, ...fields });
  for (const wake of Array.from(record.waiters)) wake();
}

function readRegistrationResult(
  record: BrowserRegistrationRecord,
): BrowserRegistrationResult | null {
  const elapsedMs = Date.now() - record.startedAt;
  if (record.stage === "registered") {
    return { ok: true, stage: "registered", elapsedMs };
  }
  if (
    record.stage === "identity-unavailable" ||
    record.stage === "rejected" ||
    record.stage === "removed"
  ) {
    return { ok: false, stage: record.stage, reason: record.reason ?? record.stage, elapsedMs };
  }
  return null;
}

/**
 * Resolves once main has registered the tab's guest, or with the stage that failed or was still
 * pending at the deadline. Never rejects.
 */
export async function waitForBrowserRegistration(
  browserId: string,
  options: { timeoutMs: number },
): Promise<BrowserRegistrationResult> {
  const record = registrationRecord(browserId);
  const settled = readRegistrationResult(record);
  if (settled) return settled;
  let wake: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  const woken = new Promise<void>((resolve) => {
    wake = () => {
      if (readRegistrationResult(record)) resolve();
    };
    record.waiters.add(wake);
  });
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.timeoutMs);
  });
  await Promise.race([woken, timedOut]);
  record.waiters.delete(wake);
  if (timer) clearTimeout(timer);
  return (
    readRegistrationResult(record) ?? {
      ok: false,
      stage: record.stage as Exclude<BrowserRegistrationStage, "registered">,
      reason: `still ${record.stage.replace(/-/g, " ")} after ${options.timeoutMs}ms`,
      elapsedMs: Date.now() - record.startedAt,
    }
  );
}

/** The stage a tab's registration is in; null for a tab this window never attached. */
export function getBrowserRegistrationStage(browserId: string): BrowserRegistrationStage | null {
  return registrationsByBrowserId.get(browserId)?.stage ?? null;
}

/** Whether the tab has a webview that main does not know yet. */
export function isBrowserRegistering(browserId: string): boolean {
  const stage = getBrowserRegistrationStage(browserId);
  return (
    stage === "waiting-for-attach" || stage === "waiting-for-identity" || stage === "registering"
  );
}

function registerBrowserWhenAttached(
  webview: BrowserWebviewElement,
  identity: BrowserWebviewIdentity & { requestedUrl?: string | null },
  browser: BrowserWebviewProfileHost,
): void {
  const { browserId } = identity;
  const record = registrationRecord(browserId);
  // A webview prepared again (reparented, recreated) starts a new registration.
  record.startedAt = Date.now();
  record.attempt += 1;
  if (record.stage !== "waiting-for-attach") {
    setRegistrationStage(browserId, record, "waiting-for-attach");
  }

  const registerWith = (attempt: number, webContentsId: number): void => {
    setRegistrationStage(browserId, record, "registering", { webContentsId });
    const stillCurrent = () =>
      registrationsByBrowserId.get(browserId) === record && record.attempt === attempt;
    void (async () => {
      try {
        await browser.registerAttachedBrowser({
          browserId,
          workspaceId: identity.workspaceId,
          webContentsId,
          ...(identity.requestedUrl ? { requestedUrl: identity.requestedUrl } : {}),
        });
      } catch (error) {
        if (!stillCurrent()) return;
        const reason = error instanceof Error ? error.message : String(error);
        console.error("[browser-webview] attached registration failed", error);
        setRegistrationStage(browserId, record, "rejected", { webContentsId, reason });
        return;
      }
      // An answer for a removed or re-attached tab is dropped, so it cannot revive the tab.
      if (stillCurrent()) setRegistrationStage(browserId, record, "registered", { webContentsId });
    })();
  };

  const readIdentity = (): number | null => {
    try {
      return webview.getWebContentsId();
    } catch {
      return null;
    }
  };

  webview.addEventListener("did-attach", () => {
    if (registrationsByBrowserId.get(browserId) !== record) return;
    record.attempt += 1;
    const attempt = record.attempt;
    setRegistrationStage(browserId, record, "waiting-for-identity", { event: "did-attach" });
    const current = () =>
      registrationsByBrowserId.get(browserId) === record && record.attempt === attempt;
    const immediate = readIdentity();
    if (immediate !== null) {
      registerWith(attempt, immediate);
      return;
    }
    let delayIndex = 0;
    const retry = () => {
      if (!current() || record.stage !== "waiting-for-identity") return;
      const webContentsId = readIdentity();
      if (webContentsId !== null) {
        registerWith(attempt, webContentsId);
        return;
      }
      if (delayIndex >= IDENTITY_RETRY_DELAYS_MS.length) {
        setRegistrationStage(browserId, record, "identity-unavailable", {
          reason: "guest identity unavailable after did-attach",
        });
        return;
      }
      setTimeout(retry, IDENTITY_RETRY_DELAYS_MS[delayIndex++]);
    };
    setTimeout(retry, IDENTITY_RETRY_DELAYS_MS[delayIndex++]);
    // dom-ready stays a trigger too: it is the documented point where the identity is legal.
    webview.addEventListener(
      "dom-ready",
      () => {
        if (!current() || record.stage !== "waiting-for-identity") return;
        logBrowserTabStage("dom-ready", { browserId, ms: Date.now() - record.startedAt });
        retry();
      },
      { once: true },
    );
  });
}

// Main throttles and then freezes a browser no pane presents (delta 33). Presenting and parking both
// pass through this module, so it reports each change once; a pane resize re-presents without
// re-reporting.
function reportBrowserPresentation(browserId: string, presented: boolean): void {
  if ((reportedPresentationByBrowserId.get(browserId) ?? false) === presented) {
    return;
  }
  if (presented) {
    reportedPresentationByBrowserId.set(browserId, true);
    // Delta 98: a tab a pane shows is one a person may have seen; it is never closed for them.
    useBrowserProvenanceStore.getState().humanUsed({ browserId });
  } else {
    reportedPresentationByBrowserId.delete(browserId);
  }
  void getDesktopHost()
    ?.browser?.setBrowserPresented?.({ browserId, presented })
    .catch((error) => {
      console.error("[browser-webview] presentation report failed", error);
    });
}

function trimNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readDocument(): Document | null {
  return typeof document === "undefined" ? null : document;
}

function applyResidentHostParkingStyle(host: HTMLElement): void {
  // The host is permanent. Individual browser surfaces switch between their
  // pane bounds and the proven paintable 1x1 parking geometry.
  host.removeAttribute("aria-hidden");
  host.style.position = "fixed";
  host.style.left = "0";
  host.style.top = "0";
  host.style.width = "100vw";
  host.style.height = "100vh";
  host.style.overflow = "visible";
  host.style.opacity = "1";
  host.style.pointerEvents = "none";
  host.style.display = "block";
  host.style.zIndex = String(WEB_SURFACE_PLANE.browser);
  host.style.clipPath = "";
  host.style.visibility = "visible";
  host.style.transform = "";
}

function applyParkedBrowserSurfaceStyle(surface: HTMLElement): void {
  surface.setAttribute("aria-hidden", "true");
  surface.style.position = "fixed";
  surface.style.left = "0";
  surface.style.top = "0";
  surface.style.width = "1px";
  surface.style.height = "1px";
  surface.style.overflow = "hidden";
  surface.style.opacity = "1";
  surface.style.pointerEvents = "none";
  surface.style.display = "block";
  surface.style.visibility = "visible";
  surface.style.transform = "";
}

function getBrowserSurface(browserId: string, ownerDocument: Document): HTMLElement {
  const existing = residentSurfacesByBrowserId.get(browserId);
  if (existing?.isConnected) {
    return existing;
  }
  const surface = ownerDocument.createElement("div");
  surface.setAttribute(BROWSER_SURFACE_ATTRIBUTE, browserId);
  applyParkedBrowserSurfaceStyle(surface);
  getResidentBrowserHost(ownerDocument).appendChild(surface);
  residentSurfacesByBrowserId.set(browserId, surface);
  return surface;
}

function getResidentBrowserHost(ownerDocument: Document): HTMLElement {
  const existing = ownerDocument.getElementById(RESIDENT_BROWSER_HOST_ID);
  if (existing) {
    applyResidentHostParkingStyle(existing);
    return existing;
  }

  const host = ownerDocument.createElement("div");
  host.id = RESIDENT_BROWSER_HOST_ID;
  applyResidentHostParkingStyle(host);
  ownerDocument.body.appendChild(host);
  return host;
}

function findBrowserWebview(browserId: string, ownerDocument: Document): HTMLElement | null {
  for (const element of ownerDocument.querySelectorAll(`[${BROWSER_ID_ATTRIBUTE}]`)) {
    if (!(element instanceof HTMLElement)) {
      continue;
    }
    if (element.getAttribute(BROWSER_ID_ATTRIBUTE) === browserId) {
      return element;
    }
  }
  return null;
}

function dimensionsForBrowser(browserId: string | null): { width: number; height: number } {
  if (!browserId) {
    return { width: RESIDENT_VIEWPORT_WIDTH, height: RESIDENT_VIEWPORT_HEIGHT };
  }
  return (
    residentWebviewSizesByBrowserId.get(browserId) ?? {
      width: RESIDENT_VIEWPORT_WIDTH,
      height: RESIDENT_VIEWPORT_HEIGHT,
    }
  );
}

function applyResidentWebviewStyle(webview: HTMLElement, browserId: string | null): void {
  const dimensions = dimensionsForBrowser(browserId);
  webview.style.display = "inline-flex";
  webview.style.flex = "0 0 auto";
  webview.style.width = `${dimensions.width}px`;
  webview.style.height = `${dimensions.height}px`;
  webview.style.border = "0";
  webview.style.background = "transparent";
  webview.style.position = "absolute";
  webview.style.left = "0";
  webview.style.top = "0";
  webview.style.marginTop = "0";
  webview.style.zIndex = "0";
}

function clearResidentWebviewParkingStyle(webview: HTMLElement): void {
  webview.style.position = "";
  webview.style.left = "";
  webview.style.top = "";
  webview.style.marginTop = "";
  webview.style.zIndex = "";
}

export function rememberBrowserWebviewSize(input: {
  browserId: string;
  width: number;
  height: number;
}): { width: number; height: number } | null {
  const browserId = trimNonEmpty(input.browserId);
  if (!browserId || input.width <= 0 || input.height <= 0) {
    return null;
  }
  const dimensions = {
    width: Math.max(1, Math.round(input.width)),
    height: Math.max(1, Math.round(input.height)),
  };
  residentWebviewSizesByBrowserId.set(browserId, dimensions);
  return dimensions;
}

function applyBrowserWebviewDimensions(
  webview: HTMLElement,
  dimensions: { width: number; height: number },
): void {
  webview.style.display = "flex";
  webview.style.border = "0";
  webview.style.background = "transparent";
  webview.style.flex = "0 0 auto";
  webview.style.width = `${Math.max(1, Math.round(dimensions.width))}px`;
  webview.style.height = `${Math.max(1, Math.round(dimensions.height))}px`;
}

/**
 * Sizes a tab no pane presents. A fixed viewport keeps its size. A Responsive one only follows a
 * pane while that pane shows it: once parked it returns to the resident default (1280x800), so a
 * capture of a background tab does not inherit the width of whatever pane last showed it.
 */
export function applyInactiveBrowserWebviewViewport(
  browserId: string,
  webview: HTMLElement,
  viewport: BrowserViewport,
): void {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (viewport.mode === "fixed") {
    rememberBrowserWebviewSize({ browserId, width: viewport.width, height: viewport.height });
  } else if (normalizedBrowserId) {
    residentWebviewSizesByBrowserId.delete(normalizedBrowserId);
  }
  applyResidentWebviewStyle(webview, normalizedBrowserId);
}

/** Parks a tab its pane stopped presenting (hidden, or the pane unmounted) at its inactive size. */
export function parkBrowserWebview(
  browserId: string,
  webview: HTMLElement,
  viewport: BrowserViewport,
): void {
  applyInactiveBrowserWebviewViewport(browserId, webview, viewport);
  releaseResidentBrowserWebview(browserId, webview);
}

/**
 * The size of the pane a tab is presented in right now, or null when no pane shows it. A
 * Responsive tab's viewport is this size for as long as it is presented.
 */
export function getPresentedBrowserPaneSize(
  browserId: string,
): { width: number; height: number } | null {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId || !reportedPresentationByBrowserId.get(normalizedBrowserId)) {
    return null;
  }
  return residentWebviewSizesByBrowserId.get(normalizedBrowserId) ?? null;
}

export function measureBrowserPresentationBounds(
  anchor: HTMLElement,
  clip: HTMLElement,
): { x: number; y: number; width: number; height: number } | null {
  const anchorBounds = anchor.getBoundingClientRect();
  const clipBounds = clip.getBoundingClientRect();
  const left = Math.max(anchorBounds.left, clipBounds.left);
  const top = Math.max(anchorBounds.top, clipBounds.top);
  const right = Math.min(
    anchorBounds.left + anchorBounds.width,
    clipBounds.left + clipBounds.width,
  );
  const bottom = Math.min(
    anchorBounds.top + anchorBounds.height,
    clipBounds.top + clipBounds.height,
  );
  const surfaceLeft = Math.ceil(left);
  const surfaceTop = Math.ceil(top);
  const surfaceRight = Math.floor(right);
  const surfaceBottom = Math.floor(bottom);
  if (surfaceRight <= surfaceLeft || surfaceBottom <= surfaceTop) {
    return null;
  }
  return {
    x: surfaceLeft,
    y: surfaceTop,
    width: surfaceRight - surfaceLeft,
    height: surfaceBottom - surfaceTop,
  };
}

export function presentBrowserWebview(
  browserId: string,
  webview: HTMLElement,
  anchor: HTMLElement,
  clip: HTMLElement,
  viewport: BrowserViewport,
): void {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    return;
  }
  const ownerDocument = readDocument();
  if (!ownerDocument) {
    return;
  }
  const surface = getBrowserSurface(normalizedBrowserId, ownerDocument);
  if (webview.parentElement !== surface) {
    surface.appendChild(webview);
  }
  const anchorBounds = anchor.getBoundingClientRect();
  const presentationBounds = measureBrowserPresentationBounds(anchor, clip);
  const surfaceLeft = presentationBounds?.x ?? 0;
  const surfaceTop = presentationBounds?.y ?? 0;
  const hasVisibleArea = presentationBounds !== null;
  surface.setAttribute("aria-hidden", "false");
  surface.style.position = "fixed";
  surface.style.left = `${surfaceLeft}px`;
  surface.style.top = `${surfaceTop}px`;
  surface.style.width = `${presentationBounds?.width ?? 0}px`;
  surface.style.height = `${presentationBounds?.height ?? 0}px`;
  surface.style.overflow = "hidden";
  surface.style.opacity = "1";
  surface.style.pointerEvents = hasVisibleArea ? "auto" : "none";
  surface.style.display = "flex";
  surface.style.visibility = "visible";
  clearResidentWebviewParkingStyle(webview);
  if (!reportedPresentationByBrowserId.get(normalizedBrowserId)) {
    // Delta 190: a parked tab may be squeezed for a picture (automation/whole-tab-drawing.ts).
    webview.style.transform = "";
  }
  applyBrowserWebviewDimensions(
    webview,
    viewport.mode === "responsive"
      ? { width: anchorBounds.width, height: anchorBounds.height }
      : viewport,
  );
  webview.style.position = "absolute";
  webview.style.left = `${Math.round(anchorBounds.left - surfaceLeft)}px`;
  webview.style.top = `${Math.round(anchorBounds.top - surfaceTop)}px`;
  reportBrowserPresentation(normalizedBrowserId, hasVisibleArea);
}

export function prepareBrowserWebview(
  webview: HTMLElement,
  input: {
    browserId: string;
    workspaceId: string;
    initialUrl?: string | null;
    profileHost?: BrowserWebviewProfileHost;
  },
): void {
  const browser = getBrowserBridge(input.profileHost);
  webview.setAttribute(BROWSER_ID_ATTRIBUTE, input.browserId);
  webview.setAttribute("partition", browser.profilePartition);
  webview.setAttribute("allowpopups", "true");
  webview.setAttribute("spellcheck", "false");
  webview.setAttribute("autosize", "on");
  if (input.initialUrl) {
    (webview as BrowserWebviewElement).src = input.initialUrl;
  }
  registerBrowserWhenAttached(
    webview as BrowserWebviewElement,
    { browserId: input.browserId, workspaceId: input.workspaceId, requestedUrl: input.initialUrl },
    browser,
  );
}

export function ensureResidentBrowserWebview(input: {
  browserId: string;
  workspaceId: string;
  url: string;
  profileHost?: BrowserWebviewProfileHost;
}): HTMLElement | null {
  const browserId = trimNonEmpty(input.browserId);
  if (!browserId) {
    return null;
  }
  const ownerDocument = readDocument();
  if (!ownerDocument) {
    return null;
  }

  const resident = residentWebviewsByBrowserId.get(browserId) ?? null;
  if (resident?.isConnected) {
    // Ensure is also called by authoritative tab-list reconciliation. Never
    // park a webview that is currently presented in a desktop pane.
    return resident;
  }

  const existing = findBrowserWebview(browserId, ownerDocument);
  if (existing) {
    if (existing.parentElement?.id === RESIDENT_BROWSER_HOST_ID) {
      releaseResidentBrowserWebview(browserId, existing);
    }
    return existing;
  }

  const webview = ownerDocument.createElement("webview") as BrowserWebviewElement;
  prepareBrowserWebview(webview, {
    browserId,
    workspaceId: input.workspaceId,
    initialUrl: input.url,
    profileHost: input.profileHost,
  });
  releaseResidentBrowserWebview(browserId, webview);
  return webview;
}

export function getResidentBrowserWebview(browserId: string): HTMLElement | null {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    return null;
  }
  const resident = residentWebviewsByBrowserId.get(normalizedBrowserId) ?? null;
  if (resident?.isConnected) {
    return resident;
  }
  const ownerDocument = readDocument();
  return ownerDocument ? findBrowserWebview(normalizedBrowserId, ownerDocument) : null;
}

export function takeResidentBrowserWebview(browserId: string): HTMLElement | null {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    return null;
  }

  const webview = residentWebviewsByBrowserId.get(normalizedBrowserId) ?? null;
  if (!webview) {
    return null;
  }

  return webview;
}

export function releaseResidentBrowserWebview(browserId: string, webview: HTMLElement): void {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    webview.remove();
    return;
  }
  const ownerDocument = readDocument();
  if (!ownerDocument) {
    return;
  }

  residentWebviewsByBrowserId.set(normalizedBrowserId, webview);
  applyResidentWebviewStyle(webview, normalizedBrowserId);
  const surface = getBrowserSurface(normalizedBrowserId, ownerDocument);
  applyParkedBrowserSurfaceStyle(surface);
  if (webview.parentElement !== surface) {
    surface.appendChild(webview);
  }
  reportBrowserPresentation(normalizedBrowserId, false);
}

export function resizeResidentBrowserWebview(input: {
  browserId: string;
  width: number;
  height: number;
}): { width: number; height: number } | null {
  const normalizedBrowserId = trimNonEmpty(input.browserId);
  if (!normalizedBrowserId) {
    return null;
  }
  const dimensions = rememberBrowserWebviewSize(input);
  if (!dimensions) {
    return null;
  }

  const ownerDocument = readDocument();
  const webview = ownerDocument ? findBrowserWebview(normalizedBrowserId, ownerDocument) : null;
  if (webview) {
    applyBrowserWebviewDimensions(webview, dimensions);
  }

  return dimensions;
}

export function removeResidentBrowserWebview(browserId: string): void {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    return;
  }

  const resident = residentWebviewsByBrowserId.get(normalizedBrowserId) ?? null;
  const surface = residentSurfacesByBrowserId.get(normalizedBrowserId) ?? null;
  residentWebviewsByBrowserId.delete(normalizedBrowserId);
  residentSurfacesByBrowserId.delete(normalizedBrowserId);
  residentWebviewSizesByBrowserId.delete(normalizedBrowserId);
  reportBrowserPresentation(normalizedBrowserId, false);
  // Delta 123: waiters learn the tab is gone, and a registration answer that arrives later is
  // dropped (its record is no longer the current one), so it cannot revive the tab.
  const registration = registrationsByBrowserId.get(normalizedBrowserId);
  if (registration) {
    setRegistrationStage(normalizedBrowserId, registration, "removed", { reason: "tab removed" });
    registrationsByBrowserId.delete(normalizedBrowserId);
  }
  resident?.remove();
  surface?.remove();
}

export function clearResidentBrowserWebviewsForTests(): void {
  for (const webview of residentWebviewsByBrowserId.values()) {
    webview.remove();
  }
  residentWebviewsByBrowserId.clear();
  residentSurfacesByBrowserId.clear();
  residentWebviewSizesByBrowserId.clear();
  reportedPresentationByBrowserId.clear();
  registrationsByBrowserId.clear();
  readDocument()?.getElementById(RESIDENT_BROWSER_HOST_ID)?.remove();
}
