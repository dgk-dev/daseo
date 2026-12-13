#!/usr/bin/env node
// Local fork (DASEO.md "Product version policy"): every Daseo release ships the Mac app and the
// Fold APK together, under one product version, from one release commit. This module is the gate
// the official activation launcher (packages/desktop/scripts/daseo-activate-once.mjs) runs before
// it arms a Mac activation, and the phone half of that release: the verified APK is queued for
// David-Daniel's Fold and installed when the phone is reachable and Daseo is not in use on it.
//
//   node scripts/daseo-paired-release.mjs check <absolute activation script>   (read-only)
//   node scripts/daseo-paired-release.mjs phone-sync                           (idempotent retry)
//
// The activation script is read as text and never sourced or executed here.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyDaseoApk } from "./build-daseo-android.mjs";

const require = createRequire(import.meta.url);
const { getNativeReleaseVersion } = require("../packages/app/native-release-version.js");

export const PACKAGE_ID = "sh.paseo.dgk";
// David-Daniel's Galaxy Fold over Tailscale, always addressed by serial: `phone` picks the first
// adb device, which can be another one.
export const PHONE_SERIAL = "100.125.123.120:5555";
const DEFAULT_ADB = "/opt/homebrew/bin/adb";
const STALE_LOCK_MS = 15 * 60_000;
const TIMEOUTS = { state: 10_000, shell: 20_000, install: 240_000 };

// The one release whose two artifacts come from different commits: on 2026-12-14 the Fold was
// backfilled to 0.5.180 from e07800c55, which differs from the Mac's 35fc31652 only in DASEO.md.
// Pinned to that exact pair; every other version needs one commit.
const HISTORICAL_SPLIT_PAIRS = Object.freeze({
  "0.5.180": Object.freeze({
    mac: "35fc31652a35c4641ae0351553feb3d12d134167",
    android: "e07800c55d6f7f38a93196e58a510adb762bb7db",
  }),
});

export class PairedReleaseError extends Error {
  constructor(message) {
    super(message);
    this.name = "PairedReleaseError";
  }
}

export function readActivationTarget(scriptText, home = os.homedir()) {
  const value = (name) => {
    const match = new RegExp(`^${name}="([^"\\n]*)"$`, "m").exec(scriptText);
    if (!match) throw new PairedReleaseError(`The activation script does not set ${name}.`);
    return match[1];
  };
  const stagedApp = value("STAGED_APP").replace(/^(\$HOME|\$\{HOME\})(?=\/)/, home);
  const target = {
    stagedApp,
    version: value("EXPECTED_VERSION"),
    macBuild: value("EXPECTED_BUILD"),
    commit: value("EXPECTED_COMMIT"),
  };
  if (!path.isAbsolute(stagedApp) || stagedApp.includes("$"))
    throw new PairedReleaseError(`Unsupported STAGED_APP value: ${stagedApp}`);
  if (!/^[a-f0-9]{40}$/.test(target.commit))
    throw new PairedReleaseError(`EXPECTED_COMMIT is not a full commit: ${target.commit}`);
  return target;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * Accept the activation only when the staged Mac app, the published Mac zip and APK, the release
 * manifest, and the download page all name this version and its release commit, and the APK
 * passes the build's own identity and signer check. Throws PairedReleaseError otherwise.
 */
export function checkPairedRelease({
  scriptPath,
  releaseDir = path.join(os.homedir(), "paseo-builds"),
  home = os.homedir(),
  verifyApk = verifyDaseoApk,
}) {
  const target = readActivationTarget(readFileSync(scriptPath, "utf8"), home);
  const { version, commit } = target;
  const versionCode = getNativeReleaseVersion(version).androidVersionCode;
  const androidCommit =
    HISTORICAL_SPLIT_PAIRS[version]?.mac === commit
      ? HISTORICAL_SPLIT_PAIRS[version].android
      : commit;
  const expected = { ...target, versionCode, androidCommit };
  const fail = (reason) => {
    throw new PairedReleaseError(`Daseo ${version} is not a paired release: ${reason}`);
  };

  const stagedProblem = stagedMacProblem(expected);
  if (stagedProblem) fail(stagedProblem);
  const manifestFile = path.join(releaseDir, `Daseo-${version}-release.json`);
  const manifest = readJson(manifestFile);
  if (!manifest) fail(`no release manifest ${manifestFile}`);
  const manifestError = manifestProblem(manifest, expected);
  if (manifestError) fail(manifestError);
  const apk = path.join(releaseDir, manifest.android.file);
  const published = publishedFilesProblem(releaseDir, manifest);
  if (published) fail(published);

  try {
    verifyApk({ apk, version, commit: androidCommit });
  } catch (error) {
    fail(`APK verification failed: ${error.message}`);
  }
  return {
    version,
    versionCode,
    macCommit: commit,
    androidCommit,
    apk,
    apkSha256: manifest.android.sha256,
  };
}

function stagedMacProblem({ stagedApp, version, commit, macBuild }) {
  const marker = readJson(path.join(stagedApp, "Contents/Resources/daseo-distribution.json"));
  if (!marker) return `the staged Mac app ${stagedApp} has no Daseo distribution marker`;
  const matches =
    marker.distribution === "daseo" &&
    marker.sourceCommit === commit &&
    marker.displayVersion === version &&
    marker.macBuildVersion === macBuild;
  return matches
    ? null
    : `the staged Mac app is ${marker.displayVersion} (${marker.macBuildVersion}) from ${marker.sourceCommit}, the script expects ${version} (${macBuild}) from ${commit}`;
}

function manifestProblem(manifest, { version, commit, macBuild, versionCode, androidCommit }) {
  const { mac, android } = manifest;
  if (manifest.displayVersion !== version || manifest.sourceCommit !== commit)
    return `the manifest names ${manifest.displayVersion} from ${manifest.sourceCommit}`;
  const macMatches =
    mac?.file === `Daseo-${version}-mac-arm64.zip` &&
    mac.sourceCommit === commit &&
    mac.buildNumber === macBuild;
  if (!macMatches) return "the manifest's mac entry does not match the staged Mac app";
  const androidMatches =
    android?.file === `Daseo-${version}.apk` &&
    android.sourceCommit === androidCommit &&
    android.versionCode === versionCode &&
    android.packageId === PACKAGE_ID;
  return androidMatches
    ? null
    : `the manifest's android entry must be Daseo-${version}.apk, ${PACKAGE_ID} versionCode ${versionCode}, from ${androidCommit}`;
}

function publishedFilesProblem(releaseDir, { mac, android }) {
  for (const entry of [mac, android]) {
    const file = path.join(releaseDir, entry.file);
    if (!existsSync(file)) return `${file} is not published`;
    if (sha256File(file) !== entry.sha256)
      return `${entry.file} does not match the manifest sha256`;
  }
  const pagePath = path.join(releaseDir, "index.html");
  const page = existsSync(pagePath) ? readFileSync(pagePath, "utf8") : "";
  const unlinked = [mac.file, android.file].find((file) => !page.includes(`href="./${file}"`));
  return unlinked ? `the download page has no link to ${unlinked}` : null;
}

// ---------------------------------------------------------------------------------------------
// Phone half: one state file holds the latest accepted pair for the Fold.

export function defaultPhoneStatePath(home = os.homedir()) {
  return path.join(home, ".paseo", "daseo-phone-release.json");
}

function writeTextAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function writeJsonAtomic(file, value) {
  writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Write `pair` as the Fold's target. Callers outside tests go through
 * persistPhoneTargetAndLaunch, which holds the state lock around this write.
 */
export function queuePhoneRelease({ statePath, pair, now = () => Date.now() }) {
  const at = new Date(now()).toISOString();
  const record = {
    schemaVersion: 1,
    packageId: PACKAGE_ID,
    serial: PHONE_SERIAL,
    version: pair.version,
    versionCode: pair.versionCode,
    sourceCommit: pair.androidCommit,
    apk: pair.apk,
    sha256: pair.apkSha256,
    queuedAt: at,
    state: "queued",
    detail: "waiting for the Fold",
    attempts: 0,
    updatedAt: at,
  };
  writeJsonAtomic(statePath, record);
  return record;
}

/**
 * The arming step's phone half, run before the Mac activation starts: under the state lock,
 * refuse a target older than the one already queued, persist the new target, then call `launch`.
 * A busy lock or a failed write throws before `launch` runs. If `launch` throws, the previous
 * target is put back (or, if that write fails too, the new one is marked `withdrawn`, which
 * sync never installs), so a Mac that never started cannot leave a phone-only release behind.
 */
export function persistPhoneTargetAndLaunch({ statePath, pair, launch, now = () => Date.now() }) {
  const lockPath = `${statePath}.lock`;
  const token = takeLock(lockPath, now);
  if (!token)
    throw new PairedReleaseError(
      `another Daseo phone release step holds ${lockPath}; nothing was armed, try again`,
    );
  try {
    const previousText = existsSync(statePath) ? readFileSync(statePath, "utf8") : null;
    const previous = previousText === null ? null : parseJson(previousText);
    if (
      isPhoneRecord(previous) &&
      previous.state !== "withdrawn" &&
      previous.versionCode > pair.versionCode
    )
      throw new PairedReleaseError(
        `the Fold's queued target ${previous.version} is newer than ${pair.version}; nothing was armed`,
      );
    queuePhoneRelease({ statePath, pair, now });
    try {
      return launch();
    } catch (error) {
      restorePhoneTarget({ statePath, previousText, error, now });
      throw error;
    }
  } finally {
    releaseLock(lockPath, token);
  }
}

function restorePhoneTarget({ statePath, previousText, error, now }) {
  try {
    if (previousText === null) rmSync(statePath, { force: true });
    else writeTextAtomic(statePath, previousText);
  } catch {
    try {
      writeJsonAtomic(statePath, {
        ...readJson(statePath),
        state: "withdrawn",
        detail: `the Mac activation did not start: ${error.message}`,
        updatedAt: new Date(now()).toISOString(),
      });
    } catch {
      // Both writes failed; the caller still sees the launch error and nothing was armed.
    }
  }
}

export function adbRunner(adbPath = DEFAULT_ADB) {
  return (args, timeoutMs) =>
    new Promise((resolve) => {
      execFile(
        adbPath,
        ["-s", PHONE_SERIAL, ...args],
        { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
        (error, stdout, stderr) =>
          resolve({ ok: !error, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }),
      );
    });
}

/** { versionCode, versionName } of the first package section, or null when absent. */
export function parseInstalledPackage(dumpsys) {
  const code = /versionCode=(\d+)/.exec(dumpsys);
  if (!code) return null;
  return {
    versionCode: Number(code[1]),
    versionName: /versionName=(\S+)/.exec(dumpsys)?.[1] ?? null,
  };
}

const WAKEFULNESS = new Set(["Awake", "Asleep", "Dozing", "Dreaming"]);

/** true / false, or null (treated as in use) when the phone's answers cannot be read. */
export function daseoInUse(powerDump, activityDump) {
  const wakefulness = /mWakefulness=(\w+)/.exec(powerDump)?.[1];
  if (!WAKEFULNESS.has(wakefulness)) return null;
  if (wakefulness !== "Awake") return false;
  const resumed = activityDump
    .split("\n")
    .filter((line) => /ResumedActivity/.test(line) && /ActivityRecord\{/.test(line));
  if (resumed.length === 0) return null;
  return resumed.some((line) => line.includes(` ${PACKAGE_ID}/`));
}

// The lock file is created complete (written aside, then hard-linked into place), so a reader
// never sees an empty lock and mistakes a live holder for a stale one.
function takeLock(lockPath, now) {
  const token = `${process.pid}-${randomUUID()}`;
  const draft = `${lockPath}.${token}`;
  writeFileSync(draft, JSON.stringify({ pid: process.pid, at: now(), token }));
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(draft, lockPath);
        return token;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const held = readJson(lockPath);
      if (lockIsLive(held, now) || !evictStaleLock(lockPath, held)) return null;
    }
    return null;
  } finally {
    rmSync(draft, { force: true });
  }
}

function lockIsLive(held, now) {
  if (!held?.pid || now() - Number(held.at) >= STALE_LOCK_MS) return false;
  try {
    return process.kill(held.pid, 0);
  } catch (error) {
    return error.code === "EPERM";
  }
}

// Move the stale lock aside atomically and confirm it is the one judged stale; a fresh lock
// another process took in the meantime goes back (if the slot is still free) and we step aside.
function evictStaleLock(lockPath, held) {
  const aside = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
  try {
    renameSync(lockPath, aside);
  } catch (error) {
    return error.code === "ENOENT";
  }
  const moved = readJson(aside);
  const same = (moved?.token ?? null) === (held?.token ?? null) && moved?.pid === held?.pid;
  if (!same) {
    try {
      linkSync(aside, lockPath);
    } catch {
      // The slot was taken again; that holder owns it.
    }
  }
  rmSync(aside, { force: true });
  return same;
}

function releaseLock(lockPath, token) {
  if (readJson(lockPath)?.token === token) rmSync(lockPath, { force: true });
}

const TERMINAL_STATES = new Set(["installed", "skipped", "withdrawn"]);

/**
 * One bounded attempt to bring the Fold to the queued release. Never downgrades, never reinstalls
 * an equal version, never installs while Daseo is in use on an awake phone (or when that cannot
 * be read), and never installs on a device without Daseo. Result states: idle (nothing queued),
 * busy (another step holds the lock), queued (phone unreachable or Daseo in use; try again
 * later), installed (this exact version is on the phone), skipped (the phone already has a newer
 * versionCode; this release was not installed), withdrawn (its Mac activation never started),
 * error (retried on the next call).
 */
export async function syncPhoneRelease({ statePath, adb = adbRunner(), now = () => Date.now() }) {
  const record = readJson(statePath);
  if (record === null && !existsSync(statePath)) return { state: "idle" };
  if (!isPhoneRecord(record))
    return { state: "error", detail: `unreadable phone release record ${statePath}` };
  if (TERMINAL_STATES.has(record.state))
    return { state: record.state, detail: record.detail, version: record.version };

  const lockPath = `${statePath}.lock`;
  const token = takeLock(lockPath, now);
  if (!token) return { state: "busy", version: record.version };
  try {
    const [state, detail] = await attemptPhoneInstall(record, adb);
    const current = readJson(statePath);
    const superseded = current?.sha256 !== record.sha256;
    if (!superseded) {
      writeJsonAtomic(statePath, {
        ...current,
        state,
        detail,
        attempts: Number(current.attempts ?? 0) + 1,
        updatedAt: new Date(now()).toISOString(),
      });
    }
    return { state, detail, version: record.version, ...(superseded ? { superseded } : {}) };
  } finally {
    releaseLock(lockPath, token);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isPhoneRecord(record) {
  return (
    record?.schemaVersion === 1 &&
    record.packageId === PACKAGE_ID &&
    typeof record.version === "string" &&
    Number.isSafeInteger(record.versionCode) &&
    /^[a-f0-9]{64}$/.test(String(record.sha256)) &&
    typeof record.apk === "string"
  );
}

async function installedPackage(adb) {
  const result = await adb(["shell", "dumpsys", "package", PACKAGE_ID], TIMEOUTS.shell);
  return result.ok ? parseInstalledPackage(result.stdout) : null;
}

function describe(pkg) {
  return `${pkg.versionName ?? "unknown versionName"} (versionCode ${pkg.versionCode})`;
}

/** Returns [state, detail] for one attempt; the caller records it. */
async function attemptPhoneInstall(record, adb) {
  if (!existsSync(record.apk) || sha256File(record.apk) !== record.sha256)
    return ["error", `${record.apk} is missing or changed since it was verified`];
  const reach = await adb(["get-state"], TIMEOUTS.state);
  if (!reach.ok || reach.stdout.trim() !== "device")
    return ["queued", "the Fold is not reachable over adb; waiting for it to reconnect"];
  const before = await installedPackage(adb);
  if (before === null)
    return ["error", `${PACKAGE_ID} is not installed on ${PHONE_SERIAL}; not installing`];
  const isTarget = (pkg) =>
    pkg?.versionCode === record.versionCode && pkg.versionName === record.version;
  if (before.versionCode > record.versionCode)
    return [
      "skipped",
      `the Fold already has newer ${describe(before)}; ${record.version} was not installed`,
    ];
  if (before.versionCode === record.versionCode)
    return isTarget(before)
      ? ["installed", `${describe(before)} already installed`]
      : ["error", `the Fold has ${describe(before)}, expected ${record.version}; not reinstalling`];
  const power = await adb(["shell", "dumpsys", "power"], TIMEOUTS.shell);
  const activity = await adb(["shell", "dumpsys", "activity", "activities"], TIMEOUTS.shell);
  const inUse = power.ok && activity.ok ? daseoInUse(power.stdout, activity.stdout) : null;
  if (inUse === null) return ["error", "could not read whether Daseo is in use on the Fold"];
  if (inUse)
    return ["queued", "Daseo is in use on the Fold; waiting for it to go to the background"];
  const install = await adb(["install", "-r", record.apk], TIMEOUTS.install);
  const after = await installedPackage(adb);
  if (isTarget(after)) return ["installed", `installed ${describe(after)}`];
  const output = `${install.stdout}${install.stderr}`.trim().split("\n").slice(-2).join(" ");
  return [
    "error",
    `install did not land (the Fold has ${after ? describe(after) : "no Daseo"}): ${output}`,
  ];
}

export function phoneSyncExitCode(result) {
  return result.state === "error" ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, scriptPath] = process.argv.slice(2);
  const statePath = process.env.DASEO_PHONE_RELEASE_STATE || defaultPhoneStatePath();
  if (command === "check" && scriptPath && path.isAbsolute(scriptPath)) {
    const pair = checkPairedRelease({
      scriptPath,
      releaseDir: process.env.DASEO_RELEASE_DIR || undefined,
    });
    console.log(JSON.stringify({ paired: true, ...pair }));
  } else if (command === "phone-sync" && !scriptPath) {
    const result = await syncPhoneRelease({
      statePath,
      adb: adbRunner(process.env.DASEO_PHONE_ADB || DEFAULT_ADB),
    });
    console.log(JSON.stringify(result));
    process.exitCode = phoneSyncExitCode(result);
  } else {
    console.error(
      "Usage: daseo-paired-release.mjs check <absolute activation script> | phone-sync",
    );
    process.exitCode = 2;
  }
}
