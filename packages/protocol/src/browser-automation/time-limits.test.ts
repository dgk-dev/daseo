import { describe, expect, it } from "vitest";
import {
  BROWSER_AUTOMATION_COMMAND_NAMES,
  type BrowserAutomationCommand,
  type BrowserAutomationCommandName,
} from "./rpc-schemas.js";
import {
  BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS,
  BROWSER_NAVIGATION_COMMIT_LIMIT_MS,
  BROWSER_PAGE_FUNCTION_LIMIT_MS,
  browserDaemonTimeLimitMs,
  browserDesktopTimeLimitMs,
} from "./time-limits.js";

function command(name: BrowserAutomationCommandName, args: object = {}): BrowserAutomationCommand {
  return { command: name, args } as BrowserAutomationCommand;
}

describe("browser command time limits (delta 190)", () => {
  it.each(BROWSER_AUTOMATION_COMMAND_NAMES)(
    "the daemon waits longer for %s than the desktop may take",
    (name) => {
      for (const args of [{}, { snapshot: true }, { fullPage: true }, { timeoutMs: 30_000 }]) {
        const sent = command(name, args);
        expect(browserDesktopTimeLimitMs(sent)).toBeGreaterThan(0);
        expect(browserDaemonTimeLimitMs(sent)).toBeGreaterThan(browserDesktopTimeLimitMs(sent));
      }
    },
  );

  it("leaves each command room for what it waits for itself", () => {
    const limits: Array<[BrowserAutomationCommand, number]> = [
      [command("screenshot", { fullPage: true }), BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS],
      [command("evaluate"), BROWSER_PAGE_FUNCTION_LIMIT_MS],
      [command("read"), BROWSER_PAGE_FUNCTION_LIMIT_MS],
      [command("navigate"), BROWSER_NAVIGATION_COMMIT_LIMIT_MS],
      [command("wait", { timeoutMs: 30_000 }), 30_000],
      [command("settle", { timeoutMs: 30_000 }), 30_000],
    ];
    for (const [sent, own] of limits) {
      expect(browserDesktopTimeLimitMs(sent)).toBeGreaterThan(own);
    }
  });

  it("adds the page snapshot an action asked for", () => {
    const plain = browserDesktopTimeLimitMs(command("click"));
    expect(browserDesktopTimeLimitMs(command("click", { snapshot: true })) - plain).toBe(11_000);
  });
});
