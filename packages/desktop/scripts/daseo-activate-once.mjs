import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  adbRunner,
  checkPairedRelease,
  defaultPhoneStatePath,
  persistPhoneTargetAndLaunch,
  syncPhoneRelease,
} from "../../../scripts/daseo-paired-release.mjs";

export class DaseoActivationLaunchError extends Error {
  constructor(message) {
    super(message);
    this.name = "DaseoActivationLaunchError";
  }
}

export function launchDaseoActivationOnce({
  scriptPath,
  spawnProcess = spawn,
  inheritedEnv = process.env,
  forceNow = false,
}) {
  if (!path.isAbsolute(scriptPath)) {
    throw new DaseoActivationLaunchError("The Daseo activation script path must be absolute.");
  }
  if (!statSync(scriptPath).isFile()) {
    throw new DaseoActivationLaunchError(
      `The Daseo activation script is not a file: ${scriptPath}`,
    );
  }

  const env = { ...inheritedEnv };
  // The new app, its daemon, and every session inherit this environment. A test adb meant for one
  // arming run stayed in all of them, so later phone installs read as "not reachable" (2026-12-27).
  delete env.DASEO_PHONE_ADB;
  // The activation script runs the repository's activation gate with this Node (delta 44).
  env.DASEO_NODE ??= process.execPath;
  if (forceNow) {
    env.FORCE_NOW = "1";
  } else {
    delete env.FORCE_NOW;
  }

  const child = spawnProcess("/bin/zsh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env,
  });
  if (child.pid === undefined) {
    throw new DaseoActivationLaunchError("The Daseo activation process did not start.");
  }
  child.unref();
  return child.pid;
}

/**
 * The official way to arm a Daseo activation (DASEO.md "Product version policy"): refuse before
 * arming unless the staged Mac app and the published APK form one verified pair, persist the APK
 * as the Fold's target, start the idle-gated Mac activation, then try the Fold once. `forceNow` only
 * skips the idle wait inside the script; it never skips the pairing check. A phone that is
 * offline or using Daseo leaves the release queued for `daseo-paired-release.mjs phone-sync`.
 */
export async function armPairedDaseoActivation({
  scriptPath,
  forceNow = false,
  releaseDir,
  phoneStatePath = defaultPhoneStatePath(),
  check = checkPairedRelease,
  launch = launchDaseoActivationOnce,
  persistAndLaunch = persistPhoneTargetAndLaunch,
  syncPhone = syncPhoneRelease,
  adb = adbRunner(),
}) {
  if (!path.isAbsolute(scriptPath)) {
    throw new DaseoActivationLaunchError("The Daseo activation script path must be absolute.");
  }
  const pair = check({ scriptPath, releaseDir });
  const pid = persistAndLaunch({
    statePath: phoneStatePath,
    pair,
    launch: () => launch({ scriptPath, forceNow }),
  });
  let phone;
  try {
    phone = await syncPhone({ statePath: phoneStatePath, adb });
  } catch (error) {
    phone = { state: "error", detail: error.message, version: pair.version };
  }
  return { pid, pair, phone };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [scriptPath, ...flags] = process.argv.slice(2);
  if (!scriptPath || flags.some((flag) => flag !== "--force-now")) {
    throw new DaseoActivationLaunchError(
      "Usage: daseo-activate-once.mjs <absolute-script-path> [--force-now]",
    );
  }
  const { pid, pair, phone } = await armPairedDaseoActivation({
    scriptPath,
    forceNow: flags.includes("--force-now"),
    releaseDir: process.env.DASEO_RELEASE_DIR || undefined,
    phoneStatePath: process.env.DASEO_PHONE_RELEASE_STATE || defaultPhoneStatePath(),
    adb: adbRunner(process.env.DASEO_PHONE_ADB || undefined),
  });
  process.stdout.write(
    `Paired release ${pair.version} verified (Mac ${pair.macCommit}, APK ${pair.androidCommit}).\n` +
      `Started one-shot Daseo activation as pid ${pid}.\n` +
      `Fold: ${phone.state}${phone.detail ? ` (${phone.detail})` : ""}.\n`,
  );
  if (phone.state === "error") process.exitCode = 3;
}
