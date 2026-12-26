import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { armPairedDaseoActivation, launchDaseoActivationOnce } from "./daseo-activate-once.mjs";

const tempRoots = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("Daseo one-shot activation", () => {
  test("launches the activation script once without a launchd supervisor", () => {
    // Given: a release activation script and a process seam that records launches.
    const root = mkdtempSync(path.join(os.tmpdir(), "daseo-activate-once-test-"));
    tempRoots.push(root);
    const scriptPath = path.join(root, "activate.sh");
    writeFileSync(scriptPath, "#!/bin/zsh\nexit 0\n");
    const unref = vi.fn();
    const spawnProcess = vi.fn(() => ({ pid: 4242, unref }));

    // When: the signed release activation is detached from the current agent.
    const pid = launchDaseoActivationOnce({
      scriptPath,
      spawnProcess,
      inheritedEnv: { PATH: "/usr/bin", FORCE_NOW: "1", DASEO_PHONE_ADB: "/usr/bin/false" },
    });

    // Then: one unsupervised zsh process owns the activation, inherited force state cannot bypass
    // the script's idle gate, and a one-run adb override does not reach the new app.
    expect(pid).toBe(4242);
    expect(spawnProcess).toHaveBeenCalledOnce();
    expect(spawnProcess).toHaveBeenCalledWith("/bin/zsh", [scriptPath], {
      detached: true,
      stdio: "ignore",
      env: { PATH: "/usr/bin", DASEO_NODE: process.execPath },
    });
    expect(unref).toHaveBeenCalledOnce();
  });

  test("forces immediate activation only when explicitly requested", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "daseo-activate-once-force-test-"));
    tempRoots.push(root);
    const scriptPath = path.join(root, "activate.sh");
    writeFileSync(scriptPath, "#!/bin/zsh\nexit 0\n");
    const spawnProcess = vi.fn(() => ({ pid: 4243, unref: vi.fn() }));

    launchDaseoActivationOnce({
      scriptPath,
      spawnProcess,
      inheritedEnv: { PATH: "/usr/bin" },
      forceNow: true,
    });

    expect(spawnProcess).toHaveBeenCalledWith("/bin/zsh", [scriptPath], {
      detached: true,
      stdio: "ignore",
      env: { PATH: "/usr/bin", DASEO_NODE: process.execPath, FORCE_NOW: "1" },
    });
  });

  test("an unpaired release is refused before anything is armed, --force-now included", async () => {
    const launch = vi.fn();
    const persistAndLaunch = vi.fn();
    const syncPhone = vi.fn();
    const check = vi.fn(() => {
      throw new Error("Daseo 0.5.181 is not a paired release: Daseo-0.5.181.apk is not published");
    });

    await expect(
      armPairedDaseoActivation({
        scriptPath: "/tmp/activate-daseo-0.5.181.sh",
        forceNow: true,
        releaseDir: "/tmp/builds",
        phoneStatePath: "/tmp/phone.json",
        check,
        launch,
        persistAndLaunch,
        syncPhone,
      }),
    ).rejects.toThrow(/not a paired release/);
    expect(launch).not.toHaveBeenCalled();
    expect(persistAndLaunch).not.toHaveBeenCalled();
    expect(syncPhone).not.toHaveBeenCalled();
  });

  test("a verified pair persists the Fold target, then arms the Mac; a phone failure does not undo it", async () => {
    const order = [];
    const pair = { version: "0.5.181", macCommit: "a", androidCommit: "a" };
    const result = await armPairedDaseoActivation({
      scriptPath: "/tmp/activate-daseo-0.5.181.sh",
      releaseDir: "/tmp/builds",
      phoneStatePath: "/tmp/phone.json",
      check: (args) => {
        order.push(["check", args]);
        return pair;
      },
      launch: (args) => {
        order.push(["launch", args]);
        return 4244;
      },
      persistAndLaunch: ({ launch: start, ...args }) => {
        order.push(["persist", args]);
        return start();
      },
      syncPhone: async () => {
        order.push(["sync"]);
        throw new Error("adb missing");
      },
      adb: vi.fn(),
    });

    expect(order.map(([step]) => step)).toEqual(["check", "persist", "launch", "sync"]);
    expect(order[0][1]).toEqual({
      scriptPath: "/tmp/activate-daseo-0.5.181.sh",
      releaseDir: "/tmp/builds",
    });
    expect(order[1][1]).toEqual({ statePath: "/tmp/phone.json", pair });
    expect(order[2][1]).toEqual({ scriptPath: "/tmp/activate-daseo-0.5.181.sh", forceNow: false });
    expect(result).toEqual({
      pid: 4244,
      pair,
      phone: { state: "error", detail: "adb missing", version: "0.5.181" },
    });
  });
});
