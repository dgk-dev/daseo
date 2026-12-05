import { describe, expect, test } from "vitest";
import {
  installPaseoBrowserPermissionPolicy,
  applyPaseoBrowserProfileUserAgent,
  browserProfileRequestHeaders,
  type BrowserProfileRequestIdentity,
  chromiumBrandVersionList,
  clearPaseoBrowserClientHintOverride,
  clearPaseoBrowserProfile,
  clientHintHeaders,
  getLegacyPaseoBrowserProfileSession,
  getPaseoBrowserProfileSessions,
  installPaseoBrowserClientHints,
  listPaseoBrowserProfileGuests,
  PASEO_BROWSER_PROFILE_PARTITION,
  readLegacyPaseoBrowserIds,
  rendererAcceptLanguages,
  requestHeadersWithClientHints,
  sendsClientHints,
  setPaseoBrowserClientHintOverride,
  userAgentDataPlatform,
} from "./browser-profile.js";

// Measured on Daseo 0.5.36 (2026-09-29).
const ELECTRON_DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Paseo/0.5.36 Chrome/146.0.7680.216 Electron/41.10.6 Safari/537.36";

describe("browser profile user agent", () => {
  test("keeps Electron's user agent and sets accept languages on the browser profile session only", () => {
    const set = new Map<string, [string, string | undefined]>();
    applyPaseoBrowserProfileUserAgent(
      {
        fromPartition: (partition) => ({
          getUserAgent: () => ELECTRON_DEFAULT_USER_AGENT,
          setUserAgent: (userAgent, acceptLanguages) =>
            set.set(partition, [userAgent, acceptLanguages]),
        }),
      },
      "en-US,en-KR,ko-KR",
    );
    expect([...set.keys()]).toEqual([PASEO_BROWSER_PROFILE_PARTITION]);
    const [applied, acceptLanguages] = set.get(PASEO_BROWSER_PROFILE_PARTITION) ?? ["", ""];
    // Turnstile on dash.cloudflare.com loops on 600010 once these tokens are removed.
    expect(applied).toBe(ELECTRON_DEFAULT_USER_AGENT);
    expect(acceptLanguages).toBe("en-US,en-KR,ko-KR");
  });
});

describe("browser profile accept languages", () => {
  // Measured on Electron 41.10.6 (2026-10-25): app.getLocale() "en-US",
  // app.getPreferredSystemLanguages() ["en-KR", "ko-KR"], navigator.languages
  // ["en-US", "en-KR", "ko-KR"].
  test("lists the app locale, then the system languages, as navigator.languages does", () => {
    expect(rendererAcceptLanguages("en-US", ["en-KR", "ko-KR"])).toBe("en-US,en-KR,ko-KR");
  });

  test("does not repeat the app locale when the system lists it", () => {
    expect(rendererAcceptLanguages("ko-KR", ["ko-KR", "en-US"])).toBe("ko-KR,en-US");
  });
});

describe("browser profile client hints", () => {
  test("matches navigator.userAgentData on Chromium 146", () => {
    // Measured in the browser profile on Daseo 0.5.73 and Electron 41.10.6 (2026-10-25).
    expect(chromiumBrandVersionList("146.0.7680.216", "major")).toEqual([
      { brand: "Not-A.Brand", version: "24" },
      { brand: "Chromium", version: "146" },
    ]);
    expect(chromiumBrandVersionList("146.0.7680.216", "full")).toEqual([
      { brand: "Not-A.Brand", version: "24.0.0.0" },
      { brand: "Chromium", version: "146.0.7680.216" },
    ]);
  });

  test("follows Chromium's GREASE seed for other major versions", () => {
    // Published Chrome Sec-CH-UA values: 120 "Not_A Brand";v="8",
    // 124 "Not-A.Brand";v="99", 131 "Not_A Brand";v="24".
    const grease = (version: string) =>
      chromiumBrandVersionList(version, "major").find((entry) => entry.brand !== "Chromium");
    expect(grease("120.0.6099.71")).toEqual({ brand: "Not_A Brand", version: "8" });
    expect(grease("124.0.6367.60")).toEqual({ brand: "Not-A.Brand", version: "99" });
    expect(grease("131.0.6778.85")).toEqual({ brand: "Not_A Brand", version: "24" });
    // An odd seed takes the swapped order.
    expect(chromiumBrandVersionList("147.0.0.0", "major").map((entry) => entry.brand)).toEqual([
      "Chromium",
      "Not.A/Brand",
    ]);
  });

  test("formats the three headers the way Chrome sends them", () => {
    expect(
      clientHintHeaders({
        brands: chromiumBrandVersionList("146.0.7680.216", "major"),
        mobile: false,
        platform: userAgentDataPlatform("darwin"),
      }),
    ).toEqual({
      "Sec-CH-UA": '"Not-A.Brand";v="24", "Chromium";v="146"',
      "Sec-CH-UA-Mobile": "?0",
      "Sec-CH-UA-Platform": '"macOS"',
    });
  });

  test("goes to potentially trustworthy URLs only", () => {
    expect(sendsClientHints("https://example.com/")).toBe(true);
    expect(sendsClientHints("wss://example.com/socket")).toBe(true);
    expect(sendsClientHints("http://localhost:8081/")).toBe(true);
    expect(sendsClientHints("http://app.localhost/")).toBe(true);
    expect(sendsClientHints("http://127.0.0.1:3000/")).toBe(true);
    expect(sendsClientHints("http://[::1]/")).toBe(true);
    expect(sendsClientHints("http://example.com/")).toBe(false);
    expect(sendsClientHints("http://127.example.com/")).toBe(false);
    expect(sendsClientHints("data:text/plain,hi")).toBe(false);
    expect(sendsClientHints("not a url")).toBe(false);
  });

  const defaults = clientHintHeaders({
    brands: chromiumBrandVersionList("146.0.7680.216", "major"),
    mobile: false,
    platform: "macOS",
  });

  test("adds the hints a request lacks and never replaces one it has", () => {
    expect(
      requestHeadersWithClientHints(
        {
          url: "https://example.com/",
          webContentsId: 1,
          requestHeaders: { "User-Agent": "UA", "sec-ch-ua-mobile": "?1" },
        },
        defaults,
      ),
    ).toEqual({
      "User-Agent": "UA",
      "sec-ch-ua-mobile": "?1",
      "Sec-CH-UA": '"Not-A.Brand";v="24", "Chromium";v="146"',
      "Sec-CH-UA-Platform": '"macOS"',
    });
    expect(
      requestHeadersWithClientHints(
        { url: "http://example.com/", webContentsId: 1, requestHeaders: {} },
        defaults,
      ),
    ).toBeNull();
    expect(
      requestHeadersWithClientHints(
        { url: "https://example.com/", requestHeaders: defaults },
        defaults,
      ),
    ).toBeNull();
  });

  test("an emulating tab sends its own hints, or none", () => {
    setPaseoBrowserClientHintOverride(7, {
      brands: chromiumBrandVersionList("146.0.0.0", "major"),
      mobile: true,
      platform: "Android",
    });
    setPaseoBrowserClientHintOverride(8, null);
    try {
      expect(
        requestHeadersWithClientHints(
          { url: "https://example.com/", webContentsId: 7, requestHeaders: {} },
          defaults,
        ),
      ).toEqual({
        "Sec-CH-UA": '"Not-A.Brand";v="24", "Chromium";v="146"',
        "Sec-CH-UA-Mobile": "?1",
        "Sec-CH-UA-Platform": '"Android"',
      });
      expect(
        requestHeadersWithClientHints(
          { url: "https://example.com/", webContentsId: 8, requestHeaders: {} },
          defaults,
        ),
      ).toBeNull();
    } finally {
      clearPaseoBrowserClientHintOverride(7);
      clearPaseoBrowserClientHintOverride(8);
    }
    expect(
      requestHeadersWithClientHints(
        { url: "https://example.com/", webContentsId: 7, requestHeaders: {} },
        defaults,
      ),
    ).toEqual(defaults);
  });

  test("adds Chrome's product brand in its seeded order (delta 158)", () => {
    expect(chromiumBrandVersionList("142.0.7444.60", "full", "Google Chrome")).toEqual([
      { brand: "Chromium", version: "142.0.7444.60" },
      { brand: "Google Chrome", version: "142.0.7444.60" },
      { brand: "Not_A Brand", version: "99.0.0.0" },
    ]);
  });

  const siteIdentity: BrowserProfileRequestIdentity = {
    urlPatterns: ["http://*.coupang.com/*"],
    resolve: (request) =>
      request.url.includes("coupang.com")
        ? {
            userAgent: "ChromeUA",
            hints: {
              brands: chromiumBrandVersionList("142", "major", "Google Chrome"),
              mobile: false,
              platform: "macOS",
            },
          }
        : null,
  };

  test("a request the site identity claims gets its user agent and hints, replacing any (delta 158)", () => {
    expect(
      browserProfileRequestHeaders(
        {
          url: "https://www.coupang.com/",
          webContentsId: 1,
          requestHeaders: { "user-agent": "ElectronUA", "sec-ch-ua": "old", Accept: "*/*" },
        },
        defaults,
        siteIdentity,
      ),
    ).toEqual({
      Accept: "*/*",
      "User-Agent": "ChromeUA",
      "Sec-CH-UA": '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
      "Sec-CH-UA-Mobile": "?0",
      "Sec-CH-UA-Platform": '"macOS"',
    });
    // Plain http gets the user agent but no client hints, as Chrome.
    expect(
      browserProfileRequestHeaders(
        { url: "http://www.coupang.com/", requestHeaders: { "User-Agent": "ElectronUA" } },
        defaults,
        siteIdentity,
      ),
    ).toEqual({ "User-Agent": "ChromeUA" });
    expect(
      browserProfileRequestHeaders(
        { url: "https://example.com/", webContentsId: 1, requestHeaders: {} },
        defaults,
        siteIdentity,
      ),
    ).toEqual(defaults);
  });

  test("a user agent alone from the site identity keeps the profile's client hints", () => {
    expect(
      browserProfileRequestHeaders(
        { url: "https://example.com/", requestHeaders: { "User-Agent": "ChromeUA" } },
        defaults,
        { urlPatterns: [], resolve: () => ({ userAgent: "ElectronUA" }) },
      ),
    ).toEqual({ "User-Agent": "ElectronUA", ...defaults });
  });

  test("a tab with device emulation keeps its emulated identity on a listed site", () => {
    setPaseoBrowserClientHintOverride(9, null);
    try {
      expect(
        browserProfileRequestHeaders(
          {
            url: "https://www.coupang.com/",
            webContentsId: 9,
            requestHeaders: { "User-Agent": "iPhone" },
          },
          defaults,
          siteIdentity,
        ),
      ).toBeNull();
    } finally {
      clearPaseoBrowserClientHintOverride(9);
    }
  });

  test("registers one listener on the browser profile session, filtered to secure URLs", () => {
    const registered: Array<{ partition: string; urls: string[] }> = [];
    let listener:
      | ((
          details: { url: string; webContentsId?: number; requestHeaders: Record<string, string> },
          callback: (response: { requestHeaders?: Record<string, string> }) => void,
        ) => void)
      | null = null;
    installPaseoBrowserClientHints(
      {
        fromPartition: (partition) => ({
          webRequest: {
            onBeforeSendHeaders: (filter, next) => {
              registered.push({ partition, urls: filter.urls });
              listener = next;
            },
          },
        }),
      },
      {
        brands: chromiumBrandVersionList("146.0.7680.216", "major"),
        mobile: false,
        platform: "macOS",
      },
    );
    expect(registered).toHaveLength(1);
    expect(registered[0]?.partition).toBe(PASEO_BROWSER_PROFILE_PARTITION);
    expect(registered[0]?.urls).toContain("https://*/*");
    expect(registered[0]?.urls).not.toContain("http://*/*");

    const responses: unknown[] = [];
    listener?.({ url: "https://example.com/", requestHeaders: {} }, (response) =>
      responses.push(response),
    );
    listener?.({ url: "http://localhost.example/", requestHeaders: {} }, (response) =>
      responses.push(response),
    );
    expect(responses).toEqual([{ requestHeaders: defaults }, {}]);
  });

  test("the listener also covers the site identity's plain-http hosts", () => {
    let urls: string[] = [];
    installPaseoBrowserClientHints(
      {
        fromPartition: () => ({
          webRequest: {
            onBeforeSendHeaders: (filter) => {
              urls = filter.urls;
            },
          },
        }),
      },
      { brands: [], mobile: false, platform: "macOS" },
      siteIdentity,
    );
    expect(urls).toContain("https://*/*");
    expect(urls).toContain("http://*.coupang.com/*");
    expect(urls).not.toContain("http://*/*");
  });
});

class FakeProfileSession {
  public readonly storageClears: unknown[] = [];
  public cacheClears = 0;
  public authClears = 0;
  public storageClear: Promise<void> = Promise.resolve();

  public clearStorageData(options: unknown): Promise<void> {
    this.storageClears.push(options);
    return this.storageClear;
  }

  public clearCache(): Promise<void> {
    this.cacheClears += 1;
    return Promise.resolve();
  }

  public clearAuthCache(): Promise<void> {
    this.authClears += 1;
    return Promise.resolve();
  }
}

class FakeLiveGuest {
  public reloads = 0;

  public constructor(
    public readonly id: number,
    private readonly destroyed = false,
    private readonly reloadError: Error | null = null,
  ) {}

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public reload(): void {
    if (this.reloadError) {
      throw this.reloadError;
    }
    this.reloads += 1;
  }
}

class FakeWebContents extends FakeLiveGuest {
  public constructor(
    id: number,
    public readonly session: object,
    private readonly type: string,
    destroyed = false,
  ) {
    super(id, destroyed);
  }

  public getType(): string {
    return this.type;
  }
}

describe("listPaseoBrowserProfileGuests", () => {
  test("returns every live webview and popup in the shared profile", () => {
    const profileSession = {};
    const firstWindowGuest = new FakeWebContents(1, profileSession, "webview");
    const secondWindowGuest = new FakeWebContents(2, profileSession, "webview");
    const foreignProfileGuest = new FakeWebContents(3, {}, "webview");
    const popupWindow = new FakeWebContents(4, profileSession, "window");
    const destroyedGuest = new FakeWebContents(5, profileSession, "webview", true);

    const guests = listPaseoBrowserProfileGuests({
      profileSession,
      webContents: [
        firstWindowGuest,
        secondWindowGuest,
        foreignProfileGuest,
        popupWindow,
        destroyedGuest,
      ],
    });

    expect(guests).toEqual([firstWindowGuest, secondWindowGuest, popupWindow]);
  });
});

describe("legacy browser profiles", () => {
  test("accepts only unique saved browser ids and resolves their old partitions", () => {
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const fallbackId = "1700000000000-abcd";
    const browserIds = readLegacyPaseoBrowserIds([uuid, fallbackId, uuid, "not-a-browser-id", 123]);
    const partitions: string[] = [];
    const sessions = getPaseoBrowserProfileSessions(
      {
        fromPartition: (partition) => {
          partitions.push(partition);
          return new FakeProfileSession();
        },
      },
      browserIds,
    );

    expect(partitions).toEqual([
      "persist:paseo-browser",
      `persist:paseo-browser-${uuid}`,
      `persist:paseo-browser-${fallbackId}`,
    ]);
    expect(sessions).toHaveLength(3);
  });

  test("resolves one valid legacy profile for tab-close cleanup", () => {
    const partitions: string[] = [];
    const sessions = {
      fromPartition: (partition: string) => {
        partitions.push(partition);
        return new FakeProfileSession();
      },
    };

    expect(getLegacyPaseoBrowserProfileSession(sessions, "1700000000000-abcd")).not.toBeNull();
    expect(getLegacyPaseoBrowserProfileSession(sessions, "invalid")).toBeNull();
    expect(partitions).toEqual(["persist:paseo-browser-1700000000000-abcd"]);
  });
});

describe("clearPaseoBrowserProfile", () => {
  test("clears site data, HTTP cache, and auth before reloading live guests", async () => {
    const profile = new FakeProfileSession();
    const legacyProfile = new FakeProfileSession();
    let finishStorageClear: (() => void) | null = null;
    profile.storageClear = new Promise((resolve) => {
      finishStorageClear = resolve;
    });
    const firstGuest = new FakeLiveGuest(1);
    const secondGuest = new FakeLiveGuest(2);

    const clearing = clearPaseoBrowserProfile({
      profileSessions: [profile, legacyProfile],
      listGuests: () => [firstGuest, secondGuest],
      logReloadError: () => {},
    });

    expect(firstGuest.reloads).toBe(0);
    expect(secondGuest.reloads).toBe(0);
    finishStorageClear?.();
    await clearing;

    expect(profile.storageClears).toEqual([
      {
        storages: [
          "cookies",
          "filesystem",
          "indexdb",
          "localstorage",
          "serviceworkers",
          "cachestorage",
          "shadercache",
        ],
      },
    ]);
    expect(profile.cacheClears).toBe(1);
    expect(profile.authClears).toBe(1);
    expect(legacyProfile.storageClears).toEqual(profile.storageClears);
    expect(legacyProfile.cacheClears).toBe(1);
    expect(legacyProfile.authClears).toBe(1);
    expect(firstGuest.reloads).toBe(1);
    expect(secondGuest.reloads).toBe(1);
  });

  test("skips destroyed guests and logs individual reload failures", async () => {
    const profile = new FakeProfileSession();
    const destroyedGuest = new FakeLiveGuest(1, true);
    const reloadError = new Error("guest disappeared");
    const failedGuest = new FakeLiveGuest(2, false, reloadError);
    const reloadErrors: Array<{ guestId: number; error: unknown }> = [];

    await clearPaseoBrowserProfile({
      profileSessions: [profile],
      listGuests: () => [destroyedGuest, failedGuest],
      logReloadError: (guestId, error) => reloadErrors.push({ guestId, error }),
    });

    expect(destroyedGuest.reloads).toBe(0);
    expect(failedGuest.reloads).toBe(0);
    expect(reloadErrors).toEqual([{ guestId: 2, error: reloadError }]);
  });

  test("propagates clear failures without reloading guests", async () => {
    const profile = new FakeProfileSession();
    const clearError = new Error("profile locked");
    profile.storageClear = Promise.reject(clearError);
    const guest = new FakeLiveGuest(1);

    await expect(
      clearPaseoBrowserProfile({
        profileSessions: [profile],
        listGuests: () => [guest],
        logReloadError: () => {},
      }),
    ).rejects.toBe(clearError);
    expect(guest.reloads).toBe(0);
  });
});

describe("browser profile permissions (delta 93)", () => {
  test("denies notifications and keeps Electron's defaults for everything else", () => {
    let request:
      | ((wc: unknown, permission: string, callback: (granted: boolean) => void) => void)
      | null = null;
    let check: ((wc: unknown, permission: string) => boolean) | null = null;
    const partitions: string[] = [];
    installPaseoBrowserPermissionPolicy({
      fromPartition: (partition) => {
        partitions.push(partition);
        return {
          setPermissionRequestHandler: (handler) => {
            request = handler;
          },
          setPermissionCheckHandler: (handler) => {
            check = handler;
          },
        };
      },
    });
    expect(partitions).toEqual(["persist:paseo-browser"]);
    const granted = (permission: string) => {
      let result: boolean | null = null;
      request?.(null, permission, (value) => {
        result = value;
      });
      return result;
    };
    expect(granted("notifications")).toBe(false);
    expect(check?.(null, "notifications")).toBe(false);
    for (const permission of [
      "media",
      "clipboard-read",
      "clipboard-sanitized-write",
      "fullscreen",
      "pointerLock",
      "geolocation",
      "openExternal",
      "storage-access",
    ]) {
      expect(granted(permission)).toBe(true);
      expect(check?.(null, permission)).toBe(true);
    }
    // Electron's own check default refuses this one; it stays refused.
    expect(check?.(null, "deprecated-sync-clipboard-read")).toBe(false);
  });
});
