import { describe, expect, test } from "vitest";
import {
  COUPANG_RECOVERY_DELAYS_MS,
  COUPANG_RECOVERY_SCRIPT,
  type CoupangRecoveryDeps,
  coupangRecoveryArgs,
  startCoupangLinkRecovery,
} from "./coupang-link-recovery.js";

const PRODUCT = "https://www.coupang.com/vp/products/7335597976?itemId=1&vendorItemId=2";

describe("coupangRecoveryArgs", () => {
  test("a product link gives the host+path prefix, the home page, the URL as clicked, and the block title", () => {
    expect(coupangRecoveryArgs(PRODUCT)).toEqual([
      "https://www.coupang.com/vp/products/7335597976",
      "https://www.coupang.com/",
      PRODUCT,
      "쿠팡!",
    ]);
  });

  test("normalizes host case, trailing dot and slash, and http", () => {
    expect(coupangRecoveryArgs("http://M.Coupang.com./vm/products/1/")?.[0]).toBe(
      "https://m.coupang.com/vm/products/1",
    );
    expect(coupangRecoveryArgs("https://www.coupang.com/np/search?q=a")?.[0]).toBe(
      "https://www.coupang.com/np/search",
    );
  });

  test.each([
    "https://www.coupang.com/",
    "https://www.coupang.com",
    "https://www.coupang.com/?src=1",
    "https://coupang.com.evil.example/vp/products/1",
    "https://notcoupang.com/vp/products/1",
    "https://www.danawa.com/vp/products/1",
    "coupang://product?pId=1",
    "slack://channel?team=T1&id=C1&message=1795129200.272279",
    "not a url",
  ])("does not qualify %j", (url) => {
    expect(coupangRecoveryArgs(url)).toBeNull();
  });
});

test("the script takes every value as an argument", () => {
  expect(COUPANG_RECOVERY_SCRIPT).toMatch(/^on run argv/);
  expect(COUPANG_RECOVERY_SCRIPT).not.toContain("coupang.com");
  expect(COUPANG_RECOVERY_SCRIPT).not.toContain("execute");
});

function harness(outputs: Array<string | Error>, platform: NodeJS.Platform = "darwin") {
  const timers: Array<{ delayMs: number; callback: () => void }> = [];
  const runs: string[][] = [];
  const pending: Array<(value: string) => void> = [];
  const deps: CoupangRecoveryDeps = {
    platform,
    runScript: (args) => {
      runs.push(args);
      const next = outputs.shift();
      if (next === undefined) return new Promise((resolve) => pending.push(resolve));
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    schedule: (callback, delayMs) => timers.push({ delayMs, callback }),
    logDebug: () => {},
  };
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { deps, timers, runs, pending, flush };
}

describe("startCoupangLinkRecovery", () => {
  test("schedules two looks and never runs anything at once", () => {
    const h = harness([]);
    startCoupangLinkRecovery(PRODUCT, h.deps);
    expect(h.timers.map((timer) => timer.delayMs)).toEqual([...COUPANG_RECOVERY_DELAYS_MS]);
    expect(h.runs).toEqual([]);
  });

  test("the second look is skipped once the first recovered the tab", async () => {
    const h = harness(["recovered\n"]);
    startCoupangLinkRecovery(PRODUCT, h.deps);
    h.timers[0]?.callback();
    await h.flush();
    h.timers[1]?.callback();
    expect(h.runs).toHaveLength(1);
  });

  test("looks again when the first found no blocked tab or failed", async () => {
    for (const first of ["none", new Error("Chrome not scriptable")]) {
      const h = harness([first, "none"]);
      startCoupangLinkRecovery(PRODUCT, h.deps);
      h.timers[0]?.callback();
      await h.flush();
      h.timers[1]?.callback();
      await h.flush();
      expect(h.runs).toHaveLength(2);
    }
  });

  test("the second look is skipped while the first is still running", async () => {
    const h = harness([]);
    startCoupangLinkRecovery(PRODUCT, h.deps);
    h.timers[0]?.callback();
    h.timers[1]?.callback();
    expect(h.runs).toHaveLength(1);
  });

  test("does nothing off macOS or for links that do not qualify", () => {
    const linux = harness([], "linux");
    startCoupangLinkRecovery(PRODUCT, linux.deps);
    const home = harness([]);
    startCoupangLinkRecovery("https://www.coupang.com/", home.deps);
    expect(linux.timers).toEqual([]);
    expect(home.timers).toEqual([]);
  });
});
