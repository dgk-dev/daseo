import {
  chromiumBrandVersionList,
  type BrowserProfileRequestIdentity,
  type ClientHintMetadata,
} from "../browser-profile.js";
import type { DeviceEmulationHost, UserAgentOverride } from "./device-emulation.js";

// Daseo delta 158. The browser profile keeps Electron's own user agent (delta 81: a plain Chrome
// string breaks Cloudflare Turnstile), but some sites answer that user agent with a block page:
// Coupang returned 403 for a product page in a Daseo tab and 200 in the same tab once it presented
// a plain Chrome user agent with Google Chrome client hints (2026-12-06). Tabs on the sites listed
// here present that identity; every other site keeps Electron's.

/** Registrable domains that need a plain Chrome identity: the host itself and its subdomains. */
export const CHROME_IDENTITY_DOMAINS: readonly string[] = ["coupang.com"];

const GOOGLE_CHROME_BRAND = "Google Chrome";

export function hostNeedsChromeIdentity(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return CHROME_IDENTITY_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** True for an http(s) URL on a listed site. */
export function urlNeedsChromeIdentity(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return hostNeedsChromeIdentity(parsed.hostname);
}

/**
 * Chrome's reduced desktop user agent for the engine in `browserUserAgent`: the same platform
 * part and Chrome major version, without the app's and Electron's tokens. Null when the string has
 * no Chrome version. Applying it to its own output gives the same string.
 */
export function chromeIdentityUserAgent(browserUserAgent: string): string | null {
  const platform = /^Mozilla\/5\.0 \(([^)]+)\)/.exec(browserUserAgent)?.[1];
  const major = /Chrome\/(\d+)/.exec(browserUserAgent)?.[1];
  if (!platform || !major) return null;
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** The client hints that go with `chromeIdentityUserAgent`: Google Chrome on the host's platform. */
export function chromeIdentityClientHints(
  browserUserAgent: string,
  platform: string,
): ClientHintMetadata | null {
  const major = /Chrome\/(\d+)/.exec(browserUserAgent)?.[1];
  if (!major) return null;
  return {
    brands: chromiumBrandVersionList(major, "major", GOOGLE_CHROME_BRAND),
    mobile: false,
    platform,
  };
}

/**
 * The per-tab override: the reduced user agent plus `navigator.userAgentData` with the engine's
 * full version, as Google Chrome reports it. Null when `browserUserAgent` has no Chrome version.
 */
export function chromeIdentityOverride(
  browserUserAgent: string,
  host: DeviceEmulationHost,
): UserAgentOverride | null {
  const userAgent = chromeIdentityUserAgent(browserUserAgent);
  const fullVersion = /Chrome\/([\d.]+)/.exec(browserUserAgent)?.[1];
  if (!userAgent || !fullVersion) return null;
  return {
    userAgent,
    metadata: {
      brands: chromiumBrandVersionList(fullVersion, "major", GOOGLE_CHROME_BRAND),
      fullVersionList: chromiumBrandVersionList(fullVersion, "full", GOOGLE_CHROME_BRAND),
      fullVersion,
      platform: host.platform,
      platformVersion: host.platformVersion,
      // The same value device emulation reports for a desktop user agent.
      architecture: "arm",
      model: "",
      mobile: false,
    },
  };
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.entries(headers).find(([key]) => key.toLowerCase() === lower)?.[1];
}

/**
 * The network side, run in the browser profile's one onBeforeSendHeaders listener. It is
 * synchronous, so it also covers the very first request of a brand-new tab, which the CDP override
 * (set from navigation events) can miss. A tab's own document follows its URL alone, so leaving a
 * listed site sends the next site Electron's identity; a tab's other requests follow the tab; a
 * request with no tab (a service worker) follows its URL.
 *
 * The CDP override of a tab leaving a listed site is removed from the navigation start, which
 * lands after the next site's document request has taken the override's user agent (measured on
 * Electron 44.11.6). A request this identity does not claim that still carries the Chrome
 * identity's user agent therefore gets `browserUserAgent`, the profile's own, back.
 */
export function createChromeIdentityRequestIdentity(input: {
  browserUserAgent: string;
  platform: string;
  tabUsesChromeIdentity(webContentsId: number): boolean;
}): BrowserProfileRequestIdentity {
  const identityUserAgent = chromeIdentityUserAgent(input.browserUserAgent);
  return {
    urlPatterns: CHROME_IDENTITY_DOMAINS.flatMap((domain) => [
      `http://${domain}/*`,
      `http://*.${domain}/*`,
    ]),
    resolve: (request) => {
      let applies: boolean;
      if (request.resourceType === "mainFrame" || request.webContentsId === undefined) {
        applies = urlNeedsChromeIdentity(request.url);
      } else {
        applies = input.tabUsesChromeIdentity(request.webContentsId);
      }
      const requestUserAgent = headerValue(request.requestHeaders, "User-Agent");
      if (!applies) {
        return identityUserAgent !== null && requestUserAgent === identityUserAgent
          ? { userAgent: input.browserUserAgent }
          : null;
      }
      const browserUserAgent = requestUserAgent ?? "";
      const userAgent = chromeIdentityUserAgent(browserUserAgent);
      const hints = chromeIdentityClientHints(browserUserAgent, input.platform);
      return userAgent && hints ? { userAgent, hints } : null;
    },
  };
}

/** One browser-profile tab or popup, as the tracker drives it. */
export interface ChromeIdentityTab {
  /** Sets (true) or removes (false) the tab's CDP user agent override. */
  apply(chromeIdentity: boolean): Promise<void>;
  currentUrl(): string;
}

interface TabState {
  tab: ChromeIdentityTab;
  /** The tab's main frame is on, or navigating to, a listed site. */
  onListedSite: boolean;
  /** What the last command sent set; null when unknown (a command failed or the session reset). */
  applied: boolean | null;
  /** browser_resize emulation is on: it owns the user agent and this tracker stays out. */
  explicit: boolean;
}

/**
 * The renderer side: keeps each tab's CDP user agent override (what `navigator.userAgent` and
 * `navigator.userAgentData` report) in step with its main frame's site. Commands go out only on a
 * change; the caller's apply runs them in the tab's CDP queue, so they land in order.
 */
export class ChromeIdentityTabs {
  private readonly tabs = new Map<number, TabState>();

  public constructor(private readonly onError: (contentsId: number, error: unknown) => void) {}

  /** A no-op for a tab already tracked. */
  public track(contentsId: number, tab: ChromeIdentityTab): void {
    if (this.tabs.has(contentsId)) return;
    this.tabs.set(contentsId, { tab, onListedSite: false, applied: false, explicit: false });
  }

  public forget(contentsId: number): void {
    this.tabs.delete(contentsId);
  }

  /** A main-frame navigation started, redirected, or committed to `url`, or loading stopped on it. */
  public observeMainFrameUrl(contentsId: number, url: string): void {
    const state = this.tabs.get(contentsId);
    if (!state) return;
    state.onListedSite = urlNeedsChromeIdentity(url);
    this.sync(contentsId, state);
  }

  /**
   * browser_resize turned device emulation on (it replaces this override) or off (it removed every
   * override, so the tab's site decides again).
   */
  public setExplicitEmulation(contentsId: number, active: boolean): void {
    const state = this.tabs.get(contentsId);
    if (!state) return;
    state.explicit = active;
    state.applied = active ? null : false;
    if (!active) {
      state.onListedSite = urlNeedsChromeIdentity(state.tab.currentUrl());
      this.sync(contentsId, state);
    }
  }

  /** The tab's CDP session was replaced, which drops its overrides. */
  public invalidate(contentsId: number): void {
    const state = this.tabs.get(contentsId);
    if (!state) return;
    state.applied = false;
    this.sync(contentsId, state);
  }

  /** Whether the tab's requests carry the Chrome identity (never while device emulation is on). */
  public usesChromeIdentity(contentsId: number): boolean {
    const state = this.tabs.get(contentsId);
    return state !== undefined && !state.explicit && state.onListedSite;
  }

  private sync(contentsId: number, state: TabState): void {
    if (state.explicit || state.applied === state.onListedSite) return;
    const target = state.onListedSite;
    state.applied = target;
    state.tab.apply(target).catch((error: unknown) => {
      if (state.applied === target) state.applied = null;
      this.onError(contentsId, error);
    });
  }
}
