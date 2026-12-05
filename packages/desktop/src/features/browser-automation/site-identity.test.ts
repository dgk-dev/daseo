import { describe, expect, test } from "vitest";
import { clientHintHeaders } from "../browser-profile.js";
import {
  ChromeIdentityTabs,
  chromeIdentityClientHints,
  chromeIdentityOverride,
  chromeIdentityUserAgent,
  createChromeIdentityRequestIdentity,
  hostNeedsChromeIdentity,
  urlNeedsChromeIdentity,
} from "./site-identity.js";

const ELECTRON_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Paseo/0.5.169 Chrome/152.0.7977.169 Electron/44.11.6 Safari/537.36";
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
const MAC_HOST = { platform: "macOS", platformVersion: "27.2.0" };

describe("listed hosts", () => {
  test("match the domain and its subdomains only", () => {
    expect(hostNeedsChromeIdentity("coupang.com")).toBe(true);
    expect(hostNeedsChromeIdentity("www.coupang.com")).toBe(true);
    expect(hostNeedsChromeIdentity("M.Coupang.com.")).toBe(true);
    expect(hostNeedsChromeIdentity("link.coupang.com")).toBe(true);
    expect(hostNeedsChromeIdentity("notcoupang.com")).toBe(false);
    expect(hostNeedsChromeIdentity("coupang.com.evil.example")).toBe(false);
    expect(hostNeedsChromeIdentity("coupangcdn.com")).toBe(false);
  });

  test("only for http(s) URLs", () => {
    expect(urlNeedsChromeIdentity("https://www.coupang.com/vp/products/7335597976")).toBe(true);
    expect(urlNeedsChromeIdentity("http://coupang.com/")).toBe(true);
    expect(urlNeedsChromeIdentity("https://example.com/?u=coupang.com")).toBe(false);
    expect(urlNeedsChromeIdentity("coupang://search?q=a")).toBe(false);
    expect(urlNeedsChromeIdentity("about:blank")).toBe(false);
    expect(urlNeedsChromeIdentity("not a url")).toBe(false);
  });
});

describe("Chrome identity", () => {
  test("user agent is Chrome's reduced string for the same engine, and stable", () => {
    expect(chromeIdentityUserAgent(ELECTRON_UA)).toBe(CHROME_UA);
    expect(chromeIdentityUserAgent(CHROME_UA)).toBe(CHROME_UA);
    expect(chromeIdentityUserAgent("curl/8.0")).toBeNull();
  });

  test("client hints carry the Google Chrome brand in Chrome's order", () => {
    // Published Chrome Sec-CH-UA values for 120, 124, 131 and 142.
    const header = (major: string) =>
      clientHintHeaders(
        chromeIdentityClientHints(`Mozilla/5.0 (X) Chrome/${major}.0.0.0`, "macOS") ?? {
          brands: [],
          mobile: false,
          platform: "",
        },
      )["Sec-CH-UA"];
    expect(header("120")).toBe('"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"');
    expect(header("124")).toBe('"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"');
    expect(header("131")).toBe('"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"');
    expect(header("142")).toBe('"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"');
  });

  test("the CDP override reports the engine's full version", () => {
    expect(chromeIdentityOverride(ELECTRON_UA, MAC_HOST)).toEqual({
      userAgent: CHROME_UA,
      metadata: {
        brands: [
          { brand: "Chromium", version: "152" },
          { brand: "Not?A_Brand", version: "24" },
          { brand: "Google Chrome", version: "152" },
        ],
        fullVersionList: [
          { brand: "Chromium", version: "152.0.7977.169" },
          { brand: "Not?A_Brand", version: "24.0.0.0" },
          { brand: "Google Chrome", version: "152.0.7977.169" },
        ],
        fullVersion: "152.0.7977.169",
        platform: "macOS",
        platformVersion: "27.2.0",
        architecture: "arm",
        model: "",
        mobile: false,
      },
    });
  });
});

describe("request identity", () => {
  const onTab = new Set<number>([5]);
  const identity = createChromeIdentityRequestIdentity({
    browserUserAgent: ELECTRON_UA,
    platform: "macOS",
    tabUsesChromeIdentity: (id) => onTab.has(id),
  });
  const request = (url: string, extra: { webContentsId?: number; resourceType?: string }) =>
    identity.resolve({ url, requestHeaders: { "user-agent": ELECTRON_UA }, ...extra });

  test("a tab's document follows its URL alone", () => {
    expect(
      request("https://www.coupang.com/vp/products/1", {
        webContentsId: 9,
        resourceType: "mainFrame",
      })?.userAgent,
    ).toBe(CHROME_UA);
    // Leaving the listed site: the next site gets Electron's identity even while the tab is marked.
    expect(
      request("https://example.com/", { webContentsId: 5, resourceType: "mainFrame" }),
    ).toBeNull();
  });

  test("a tab's other requests follow the tab, a request without a tab follows its URL", () => {
    expect(
      request("https://image.coupangcdn.com/a.jpg", {
        webContentsId: 5,
        resourceType: "image",
      })?.hints.brands.map((brand) => brand.brand),
    ).toContain("Google Chrome");
    expect(
      request("https://www.coupang.com/api", { webContentsId: 9, resourceType: "xhr" }),
    ).toBeNull();
    expect(request("https://www.coupang.com/sw.js", {})?.userAgent).toBe(CHROME_UA);
    expect(request("https://example.com/sw.js", {})).toBeNull();
  });

  test("a request leaving a listed site with the override's user agent gets the profile's back", () => {
    // The tab's CDP override is still on when the next site's document request starts.
    expect(
      identity.resolve({
        url: "https://example.com/",
        webContentsId: 5,
        resourceType: "mainFrame",
        requestHeaders: { "User-Agent": CHROME_UA },
      }),
    ).toEqual({ userAgent: ELECTRON_UA });
    // A user agent someone else set (device emulation, a page's own fetch header) is left alone.
    expect(
      identity.resolve({
        url: "https://example.com/",
        webContentsId: 9,
        resourceType: "xhr",
        requestHeaders: { "User-Agent": "KAKAOTALK" },
      }),
    ).toBeNull();
  });

  test("listens to plain-http listed hosts as well", () => {
    expect(identity.urlPatterns).toEqual(["http://coupang.com/*", "http://*.coupang.com/*"]);
  });
});

class FakeTab {
  public readonly applied: boolean[] = [];
  public url = "about:blank";
  public failNext = false;

  public apply(chromeIdentity: boolean): Promise<void> {
    this.applied.push(chromeIdentity);
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error("debugger gone"));
    }
    return Promise.resolve();
  }

  public currentUrl(): string {
    return this.url;
  }
}

function trackedTab() {
  const errors: unknown[] = [];
  const tabs = new ChromeIdentityTabs((_id, error) => errors.push(error));
  const tab = new FakeTab();
  tabs.track(1, tab);
  return { tabs, tab, errors };
}

describe("ChromeIdentityTabs", () => {
  test("sets the override on entering a listed site and removes it on leaving, once each", () => {
    const { tabs, tab } = trackedTab();
    tabs.observeMainFrameUrl(1, "https://example.com/");
    expect(tab.applied).toEqual([]);
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/vp/products/1");
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/vp/products/1");
    tabs.observeMainFrameUrl(1, "https://m.coupang.com/vm/products/1");
    expect(tab.applied).toEqual([true]);
    expect(tabs.usesChromeIdentity(1)).toBe(true);
    tabs.observeMainFrameUrl(1, "https://example.com/");
    expect(tab.applied).toEqual([true, false]);
    expect(tabs.usesChromeIdentity(1)).toBe(false);
  });

  test("explicit emulation wins and is never overwritten or cleared", () => {
    const { tabs, tab } = trackedTab();
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/");
    tabs.setExplicitEmulation(1, true);
    expect(tabs.usesChromeIdentity(1)).toBe(false);
    tabs.observeMainFrameUrl(1, "https://example.com/");
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/np/search?q=a");
    tabs.invalidate(1);
    expect(tab.applied).toEqual([true]);
  });

  test("clearing explicit emulation on a listed site restores the Chrome identity", () => {
    const { tabs, tab } = trackedTab();
    tabs.setExplicitEmulation(1, true);
    tab.url = "https://www.coupang.com/";
    tabs.observeMainFrameUrl(1, tab.url);
    expect(tab.applied).toEqual([]);
    tabs.setExplicitEmulation(1, false);
    expect(tab.applied).toEqual([true]);
    expect(tabs.usesChromeIdentity(1)).toBe(true);

    tab.url = "https://example.com/";
    tabs.observeMainFrameUrl(1, tab.url);
    tabs.setExplicitEmulation(1, true);
    tabs.setExplicitEmulation(1, false);
    // The clear already removed every override; nothing more to send.
    expect(tab.applied).toEqual([true, false]);
  });

  test("a failed command is retried on the next event; a new CDP session re-applies", async () => {
    const { tabs, tab, errors } = trackedTab();
    tab.failNext = true;
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/");
    await Promise.resolve();
    await Promise.resolve();
    expect(errors).toHaveLength(1);
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/");
    expect(tab.applied).toEqual([true, true]);
    tabs.invalidate(1);
    expect(tab.applied).toEqual([true, true, true]);
  });

  test("untracked and forgotten tabs are ignored", () => {
    const { tabs, tab } = trackedTab();
    tabs.observeMainFrameUrl(2, "https://www.coupang.com/");
    expect(tabs.usesChromeIdentity(2)).toBe(false);
    tabs.forget(1);
    tabs.observeMainFrameUrl(1, "https://www.coupang.com/");
    expect(tab.applied).toEqual([]);
  });
});
