/**
 * Daseo delta 85: web links that open in the site's own Android app instead of the browser.
 * Coupang answers the phone's browser with its block page, while its app shows the same
 * product. Each entry is a registrable domain: the host itself and its subdomains match.
 */
export const ANDROID_APP_LINK_PACKAGES: ReadonlyArray<{
  domain: string;
  packageName: string;
}> = [{ domain: "coupang.com", packageName: "com.coupang.mobile" }];

const WEB_PROTOCOLS = new Set(["http:", "https:"]);

function parseWebUrl(url: string): { parsed: URL; host: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!WEB_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  return { parsed, host: parsed.hostname.toLowerCase().replace(/\.$/, "") };
}

/** The Android package that should open `url`, or null when the browser should. */
export function resolveAndroidAppPackage(url: string): string | null {
  const web = parseWebUrl(url);
  if (!web) {
    return null;
  }
  const { host } = web;
  for (const entry of ANDROID_APP_LINK_PACKAGES) {
    if (host === entry.domain || host.endsWith(`.${entry.domain}`)) {
      return entry.packageName;
    }
  }
  return null;
}

const COUPANG_PRODUCT_PATHS: ReadonlyArray<{ hosts: ReadonlySet<string>; path: RegExp }> = [
  { hosts: new Set(["coupang.com", "www.coupang.com"]), path: /^\/vp\/products\/(\d+)\/?$/ },
  { hosts: new Set(["m.coupang.com"]), path: /^\/vm\/products\/(\d+)\/?$/ },
];
const COUPANG_SEARCH_PATHS: ReadonlyArray<{ hosts: ReadonlySet<string>; path: string }> = [
  { hosts: new Set(["coupang.com", "www.coupang.com"]), path: "/np/search" },
  { hosts: new Set(["m.coupang.com"]), path: "/nm/search" },
];
const COUPANG_OPTION_PARAMS = ["itemId", "vendorItemId"] as const;
const DIGITS = /^\d+$/;

/**
 * The raw value of the first `name` parameter in a `?a=1&b=2` query, or null when absent. Reads
 * the raw string because React Native's `URLSearchParams` polyfill throws on malformed
 * percent-encoding.
 */
function readRawParam(search: string, name: string): string | null {
  for (const pair of search.replace(/^\?/, "").split("&")) {
    const separator = pair.indexOf("=");
    const key = separator === -1 ? pair : pair.slice(0, separator);
    if (key === name) {
      return separator === -1 ? "" : pair.slice(separator + 1);
    }
  }
  return null;
}

/** The first value of `name` when it is all digits, else null; an all-digit value needs no decoding. */
function readDigitParam(search: string, name: string): string | null {
  const value = readRawParam(search, name);
  return value !== null && DIGITS.test(value) ? value : null;
}

/**
 * The search words of `q` decoded as a form value (`+` is a space), re-encoded for the app's link;
 * null when `q` is missing, blank, or its encoding is malformed (decodeURIComponent and
 * encodeURIComponent both throw on broken input).
 */
function readSearchQuery(search: string): string | null {
  const raw = readRawParam(search, "q");
  if (raw === null) {
    return null;
  }
  try {
    const words = decodeURIComponent(raw.replace(/\+/g, " "));
    return words.trim() === "" ? null : encodeURIComponent(words);
  } catch {
    return null;
  }
}

/**
 * The URL to hand to the site's Android app for `url`; `url` itself when no rule applies.
 * The Coupang app takes only `link.coupang.com` among https links, so product and search pages
 * become its own `coupang://` links (Coupang app 9.5.3, Daseo delta 158): a product page opens
 * the product's detail page with `coupang://product?pId=<id>`, carrying `itemId` and
 * `vendorItemId` because they select the product option, and a search page opens the app's
 * search with `coupang://search?q=<words>` (filters and page are dropped). Use the result only
 * for the app attempt: the browser fallback keeps the original URL.
 */
export function toAndroidAppUrl(url: string): string {
  const web = parseWebUrl(url);
  if (!web) {
    return url;
  }
  const { parsed, host } = web;
  for (const rule of COUPANG_SEARCH_PATHS) {
    if (rule.hosts.has(host) && parsed.pathname.replace(/\/$/, "") === rule.path) {
      const query = readSearchQuery(parsed.search);
      return query ? `coupang://search?q=${query}` : url;
    }
  }
  for (const rule of COUPANG_PRODUCT_PATHS) {
    if (!rule.hosts.has(host)) {
      continue;
    }
    const productId = rule.path.exec(parsed.pathname)?.[1];
    if (!productId) {
      return url;
    }
    let appUrl = `coupang://product?pId=${productId}`;
    for (const name of COUPANG_OPTION_PARAMS) {
      const value = readDigitParam(parsed.search, name);
      if (value) {
        appUrl += `&${name}=${value}`;
      }
    }
    return appUrl;
  }
  return url;
}
