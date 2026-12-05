import { execFile } from "node:child_process";
import log from "electron-log/main";

// Daseo delta 158. A Coupang product link clicked in Daseo opens in the Mac's default browser,
// Google Chrome. A Chrome profile that has not visited Coupang recently gets Coupang's block page
// (title exactly "쿠팡!") on a direct product URL, and a reload stays blocked; opening the home
// page first and then the same URL loads the product (measured 2026-12-06 in three profiles).
// After such a click, Daseo looks for that tab once or twice and, only when it shows the block
// page, does that home-page round trip.

const COUPANG_DOMAIN = "coupang.com";
const COUPANG_HOME_URL = "https://www.coupang.com/";
const COUPANG_BLOCKED_TITLE = "쿠팡!";
/** When the tab is looked for after the click: the page has usually loaded by the first. */
export const COUPANG_RECOVERY_DELAYS_MS = [2_500, 6_000] as const;
const OSASCRIPT_TIMEOUT_MS = 12_000;

/**
 * Fixed script; every value comes in as an argument. A tab qualifies when its URL is the prefix
 * itself or the prefix followed by a query, fragment, or slash (Coupang adds query parameters on
 * redirect), and its title is the block page's. The tab is addressed by its ids, so tabs opening
 * or closing meanwhile do not move the second change to another tab. Only reads URLs and titles
 * and sets a URL; Chrome's "execute JavaScript" is not needed.
 */
export const COUPANG_RECOVERY_SCRIPT = `on run argv
  set prefix to item 1 of argv
  set homeUrl to item 2 of argv
  set targetUrl to item 3 of argv
  set blockedTitle to item 4 of argv
  if application "Google Chrome" is not running then return "not-running"
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        set u to URL of t
        if u is prefix or u starts with (prefix & "?") or u starts with (prefix & "#") or u starts with (prefix & "/") then
          if title of t is blockedTitle then
            set windowId to id of w
            set tabId to id of t
            set URL of tab id tabId of window id windowId to homeUrl
            delay 3
            set URL of tab id tabId of window id windowId to targetUrl
            return "recovered"
          end if
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run`;

/**
 * The script arguments for a clicked URL, or null when it does not qualify: http(s), on
 * coupang.com or a subdomain, with a path other than `/`. The prefix is https plus host plus
 * path without a trailing slash; the target is the URL as clicked.
 */
export function coupangRecoveryArgs(url: string): string[] | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== COUPANG_DOMAIN && !host.endsWith(`.${COUPANG_DOMAIN}`)) return null;
  const path = parsed.pathname.replace(/\/+$/, "");
  if (path === "") return null;
  return [`https://${host}${path}`, COUPANG_HOME_URL, url, COUPANG_BLOCKED_TITLE];
}

export interface CoupangRecoveryDeps {
  platform: NodeJS.Platform;
  /** Runs the script with these arguments; resolves its output. */
  runScript(args: string[]): Promise<string>;
  schedule(callback: () => void, delayMs: number): void;
  logDebug(message: string, data?: Record<string, unknown>): void;
}

/**
 * Starts the background recovery for one clicked URL (macOS only); returns at once. At most one
 * recovery per click: the second look is skipped once the first recovered the tab or while the
 * first is still running.
 */
export function startCoupangLinkRecovery(url: string, deps: CoupangRecoveryDeps): void {
  if (deps.platform !== "darwin") return;
  const args = coupangRecoveryArgs(url);
  if (!args) return;
  let done = false;
  let inFlight = false;
  const look = async (delayMs: number): Promise<void> => {
    // A look still running may be in the middle of its round trip.
    if (done || inFlight) return;
    inFlight = true;
    try {
      const result = (await deps.runScript(args)).trim();
      if (result === "recovered") done = true;
      deps.logDebug("[coupang-recovery] look", { delayMs, result });
    } catch (error) {
      deps.logDebug("[coupang-recovery] script failed", { delayMs, error: String(error) });
    } finally {
      inFlight = false;
    }
  };
  for (const delayMs of COUPANG_RECOVERY_DELAYS_MS) {
    deps.schedule(() => void look(delayMs), delayMs);
  }
}

function runOsascript(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "osascript",
      ["-e", COUPANG_RECOVERY_SCRIPT, ...args],
      { timeout: OSASCRIPT_TIMEOUT_MS },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

export const defaultCoupangRecoveryDeps: CoupangRecoveryDeps = {
  platform: process.platform,
  runScript: runOsascript,
  schedule: (callback, delayMs) => {
    setTimeout(callback, delayMs).unref?.();
  },
  logDebug: (message, data) => log.debug(message, data),
};
