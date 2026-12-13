import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { verifyDaseoApk } from "./build-daseo-android.mjs";
import {
  PHONE_SERIAL,
  checkPairedRelease,
  daseoInUse,
  persistPhoneTargetAndLaunch,
  queuePhoneRelease,
  readActivationTarget,
  syncPhoneRelease,
} from "./daseo-paired-release.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAC = "35fc31652a35c4641ae0351553feb3d12d134167";
const SPLIT_ANDROID = "e07800c55d6f7f38a93196e58a510adb762bb7db";
const COMMIT = "c3".repeat(20);
const REAL_APK = path.join(process.env.HOME ?? "", "paseo-builds/Daseo-0.5.180.apk");
const sha = (data) => createHash("sha256").update(data).digest("hex");

function tempDir(t, prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function activationScript(stagedApp, version, commit, body = "exit 0") {
  return [
    "#!/bin/zsh",
    `STAGED_APP="${stagedApp}"`,
    `EXPECTED_VERSION="${version}"`,
    `EXPECTED_BUILD="5${version.split(".").at(-1).padStart(3, "0")}"`,
    `EXPECTED_COMMIT="${commit}"`,
    body,
    "",
  ].join("\n");
}

/** A release directory, staged Mac app and activation script that form a valid pair. */
function fixture(t, { version = "0.5.181", commit = COMMIT, androidCommit = commit, apk } = {}) {
  const dir = tempDir(t, "daseo-pair-");
  const releaseDir = path.join(dir, "builds");
  const stagedApp = path.join(dir, `Paseo Local Patch ${version}.app`);
  mkdirSync(path.join(stagedApp, "Contents/Resources"), { recursive: true });
  mkdirSync(releaseDir);
  const macBuild = `5${version.split(".").at(-1).padStart(3, "0")}`;
  writeFileSync(
    path.join(stagedApp, "Contents/Resources/daseo-distribution.json"),
    JSON.stringify({
      schemaVersion: 1,
      distribution: "daseo",
      updates: "signed-local-artifact",
      sourceCommit: commit,
      displayVersion: version,
      macBuildVersion: macBuild,
    }),
  );
  const zip = `Daseo-${version}-mac-arm64.zip`;
  const apkName = `Daseo-${version}.apk`;
  writeFileSync(path.join(releaseDir, zip), "mac zip bytes");
  if (apk) symlinkSync(apk, path.join(releaseDir, apkName));
  else writeFileSync(path.join(releaseDir, apkName), "apk bytes");
  const manifest = {
    schemaVersion: 1,
    product: "Daseo",
    displayVersion: version,
    sourceCommit: commit,
    mac: {
      file: zip,
      sourceCommit: commit,
      buildNumber: macBuild,
      sha256: sha(readFileSync(path.join(releaseDir, zip))),
    },
    android: {
      file: apkName,
      sourceCommit: androidCommit,
      versionCode: 5000 + Number(version.split(".").at(-1)),
      packageId: "sh.paseo.dgk",
      sha256: sha(readFileSync(path.join(releaseDir, apkName))),
    },
  };
  const write = () =>
    writeFileSync(path.join(releaseDir, `Daseo-${version}-release.json`), JSON.stringify(manifest));
  write();
  writeFileSync(
    path.join(releaseDir, "index.html"),
    `<a href="./${apkName}">apk</a><a href="./${zip}">mac</a>`,
  );
  const scriptPath = path.join(dir, `activate-daseo-${version}.sh`);
  writeFileSync(scriptPath, activationScript(stagedApp, version, commit));
  return { dir, releaseDir, stagedApp, scriptPath, manifest, write };
}

test("reads the activation target as text and expands only a leading $HOME", () => {
  const target = readActivationTarget(
    activationScript("$HOME/Applications/Paseo Local Patch 0.5.181.app", "0.5.181", COMMIT),
    "/Users/me",
  );
  assert.deepEqual(target, {
    stagedApp: "/Users/me/Applications/Paseo Local Patch 0.5.181.app",
    version: "0.5.181",
    macBuild: "5181",
    commit: COMMIT,
  });
  assert.throws(() => readActivationTarget('#!/bin/zsh\nEXPECTED_VERSION="0.5.181"\n'));
  assert.throws(() =>
    readActivationTarget(activationScript("/Applications/$X.app", "0.5.181", COMMIT)),
  );
  assert.throws(() => readActivationTarget(activationScript("/a.app", "0.5.181", "abc")));
});

test("accepts a pair whose Mac app, files, manifest, page and APK name one commit", (t) => {
  const f = fixture(t);
  const calls = [];
  const pair = checkPairedRelease({
    scriptPath: f.scriptPath,
    releaseDir: f.releaseDir,
    verifyApk: (args) => calls.push(args),
  });
  assert.equal(pair.version, "0.5.181");
  assert.equal(pair.versionCode, 5181);
  assert.equal(pair.androidCommit, COMMIT);
  assert.deepEqual(calls, [
    { apk: path.join(f.releaseDir, "Daseo-0.5.181.apk"), version: "0.5.181", commit: COMMIT },
  ]);
});

test("refuses every missing or mismatched half before arming", async (t) => {
  const ok = () => {};
  const refuse = (f, pattern, verifyApk = ok) =>
    assert.throws(
      () => checkPairedRelease({ scriptPath: f.scriptPath, releaseDir: f.releaseDir, verifyApk }),
      pattern,
    );

  const noApk = fixture(t);
  rmSync(path.join(noApk.releaseDir, "Daseo-0.5.181.apk"));
  refuse(noApk, /Daseo-0\.5\.181\.apk is not published/);

  const noManifest = fixture(t);
  rmSync(path.join(noManifest.releaseDir, "Daseo-0.5.181-release.json"));
  refuse(noManifest, /no release manifest/);

  const macOnly = fixture(t);
  delete macOnly.manifest.android;
  macOnly.write();
  refuse(macOnly, /android entry/);

  const splitCommit = fixture(t, { androidCommit: "d4".repeat(20) });
  refuse(splitCommit, /android entry/);

  const wrongStaged = fixture(t);
  writeFileSync(
    wrongStaged.scriptPath,
    activationScript(wrongStaged.stagedApp, "0.5.181", "e5".repeat(20)),
  );
  refuse(wrongStaged, /staged Mac app is 0\.5\.181/);

  const changedApk = fixture(t);
  writeFileSync(path.join(changedApk.releaseDir, "Daseo-0.5.181.apk"), "other bytes");
  refuse(changedApk, /does not match the manifest sha256/);

  const noLink = fixture(t);
  writeFileSync(
    path.join(noLink.releaseDir, "index.html"),
    '<a href="./Daseo-0.5.181-mac-arm64.zip">',
  );
  refuse(noLink, /no link to Daseo-0\.5\.181\.apk/);

  const badApk = fixture(t);
  refuse(badApk, /APK verification failed: signer/, () => {
    throw new Error("signer differs");
  });
});

test("only the exact 0.5.180 backfill may pair two commits", (t) => {
  const historical = fixture(t, { version: "0.5.180", commit: MAC, androidCommit: SPLIT_ANDROID });
  const seen = [];
  const pair = checkPairedRelease({
    scriptPath: historical.scriptPath,
    releaseDir: historical.releaseDir,
    verifyApk: (args) => seen.push(args.commit),
  });
  assert.equal(pair.androidCommit, SPLIT_ANDROID);
  assert.deepEqual(seen, [SPLIT_ANDROID]);

  const sameSplitLater = fixture(t, {
    version: "0.5.181",
    commit: MAC,
    androidCommit: SPLIT_ANDROID,
  });
  assert.throws(
    () =>
      checkPairedRelease({
        scriptPath: sameSplitLater.scriptPath,
        releaseDir: sameSplitLater.releaseDir,
        verifyApk: () => {},
      }),
    /android entry/,
  );
});

test(
  "the real verifier accepts the published 0.5.180 APK and rejects a wrong version",
  {
    skip: !existsSync(REAL_APK) && "no published 0.5.180 APK on this machine",
  },
  () => {
    assert.doesNotThrow(() =>
      verifyDaseoApk({ apk: REAL_APK, version: "0.5.180", commit: SPLIT_ANDROID }),
    );
    assert.throws(
      () => verifyDaseoApk({ apk: REAL_APK, version: "0.5.181", commit: SPLIT_ANDROID }),
      /identity, version, source commit/,
    );
    assert.throws(() => verifyDaseoApk({ apk: REAL_APK, version: "0.5.180", commit: MAC }));
  },
);

// ---------------------------------------------------------------------------------------------

/** An adb stand-in for the Fold: `phone` is mutable state, `calls` records each command. */
function fakeFold(phone) {
  const calls = [];
  const adb = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "get-state")
      return phone.online
        ? { ok: true, stdout: "device\n", stderr: "" }
        : { ok: false, stdout: "", stderr: "offline" };
    if (args[0] === "install") {
      if (phone.installFails) return { ok: false, stdout: "", stderr: "Failure [INSTALL_FAILED]" };
      phone.versionCode = phone.target;
      phone.versionName = phone.installedName;
      return { ok: true, stdout: "Success\n", stderr: "" };
    }
    if (args.join(" ") === "shell dumpsys package sh.paseo.dgk")
      return {
        ok: true,
        stdout: phone.versionCode
          ? `    versionCode=${phone.versionCode} minSdk=24 targetSdk=36\n    versionName=${phone.versionName ?? `0.5.${phone.versionCode - 5000}`}\n`
          : "",
        stderr: "",
      };
    if (args.join(" ") === "shell dumpsys power")
      return {
        ok: true,
        stdout: phone.power ?? `  mWakefulness=${phone.awake ? "Awake" : "Asleep"}\n`,
        stderr: "",
      };
    if (args.join(" ") === "shell dumpsys activity activities")
      return {
        ok: true,
        stdout: `  topResumedActivity=ActivityRecord{1 u0 ${phone.foreground ?? "com.sec.android.app.launcher"}/.Main t1}\n`,
        stderr: "",
      };
    throw new Error(`unexpected adb call ${args.join(" ")}`);
  };
  return { adb, calls };
}

function queued(t, versionCode = 5181) {
  const dir = tempDir(t, "daseo-phone-");
  const apk = path.join(dir, "Daseo-0.5.181.apk");
  writeFileSync(apk, "verified apk");
  const statePath = path.join(dir, "daseo-phone-release.json");
  queuePhoneRelease({
    statePath,
    pair: {
      version: "0.5.181",
      versionCode,
      androidCommit: COMMIT,
      apk,
      apkSha256: sha("verified apk"),
    },
  });
  return { dir, apk, statePath, state: () => JSON.parse(readFileSync(statePath, "utf8")) };
}

test("offline phone stays queued, installs on reconnect, then repeated calls do nothing", async (t) => {
  const q = queued(t);
  const phone = { online: false, versionCode: 5179, target: 5181 };
  const fold = fakeFold(phone);

  assert.equal((await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state, "queued");
  assert.equal(q.state().state, "queued");
  assert.equal(q.state().serial, PHONE_SERIAL);

  phone.online = true;
  const result = await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb });
  assert.equal(result.state, "installed");
  assert.equal(phone.versionCode, 5181);
  assert.equal(fold.calls.filter((c) => c.startsWith("install -r ")).length, 1);
  assert.ok(!fold.calls.some((c) => / -d\b/.test(c)));

  const callsBefore = fold.calls.length;
  for (let i = 0; i < 3; i += 1)
    assert.equal(
      (await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state,
      "installed",
    );
  assert.equal(fold.calls.length, callsBefore);
  assert.equal(existsSync(`${q.statePath}.lock`), false);
});

test("never reinstalls an equal version, and a newer phone is skipped, not marked installed", async (t) => {
  const equal = queued(t);
  const equalFold = fakeFold({ online: true, versionCode: 5181, target: 5181 });
  const same = await syncPhoneRelease({ statePath: equal.statePath, adb: equalFold.adb });
  assert.equal(same.state, "installed");
  assert.match(same.detail, /0\.5\.181 \(versionCode 5181\) already installed/);
  assert.ok(!equalFold.calls.some((c) => c.startsWith("install")));

  const newer = queued(t);
  const newerFold = fakeFold({ online: true, versionCode: 5190, target: 5181 });
  const skipped = await syncPhoneRelease({ statePath: newer.statePath, adb: newerFold.adb });
  assert.equal(skipped.state, "skipped");
  assert.match(skipped.detail, /newer 0\.5\.190 \(versionCode 5190\); 0\.5\.181 was not installed/);
  assert.equal(newer.state().state, "skipped");
  assert.ok(!newerFold.calls.some((c) => c.startsWith("install")));
  const calls = newerFold.calls.length;
  assert.equal(
    (await syncPhoneRelease({ statePath: newer.statePath, adb: newerFold.adb })).state,
    "skipped",
  );
  assert.equal(newerFold.calls.length, calls);
});

test("a matching versionCode with another versionName is never reported installed", async (t) => {
  const before = queued(t);
  const beforeFold = fakeFold({
    online: true,
    versionCode: 5181,
    versionName: "0.5.181-dev",
    target: 5181,
  });
  const mismatch = await syncPhoneRelease({ statePath: before.statePath, adb: beforeFold.adb });
  assert.equal(mismatch.state, "error");
  assert.match(mismatch.detail, /0\.5\.181-dev .*expected 0\.5\.181; not reinstalling/);
  assert.ok(!beforeFold.calls.some((c) => c.startsWith("install")));

  const after = queued(t);
  const afterFold = fakeFold({
    online: true,
    versionCode: 5179,
    target: 5181,
    installedName: "9.9.9",
  });
  const landed = await syncPhoneRelease({ statePath: after.statePath, adb: afterFold.adb });
  assert.equal(landed.state, "error");
  assert.match(landed.detail, /install did not land \(the Fold has 9\.9\.9/);
});

test("waits while Daseo is the app in use, installs once it is in the background", async (t) => {
  const q = queued(t);
  const phone = {
    online: true,
    versionCode: 5179,
    target: 5181,
    awake: true,
    foreground: "sh.paseo.dgk",
  };
  const fold = fakeFold(phone);
  const busy = await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb });
  assert.equal(busy.state, "queued");
  assert.match(busy.detail, /in use/);
  assert.ok(!fold.calls.some((c) => c.startsWith("install")));

  phone.foreground = "com.sec.android.app.launcher";
  assert.equal(
    (await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state,
    "installed",
  );
});

test("Daseo in the foreground of a sleeping phone does not block; unreadable state does", () => {
  const daseo = "  topResumedActivity=ActivityRecord{1 u0 sh.paseo.dgk/.MainActivity t9}";
  const upstream = "  topResumedActivity=ActivityRecord{1 u0 sh.paseo/.MainActivity t9}";
  assert.equal(daseoInUse("mWakefulness=Asleep", daseo), false);
  assert.equal(daseoInUse("mWakefulness=Awake", daseo), true);
  assert.equal(daseoInUse("mWakefulness=Awake", upstream), false);
  assert.equal(daseoInUse("mWakefulness=Dozing", daseo), false);
  assert.equal(daseoInUse("", daseo), null);
  assert.equal(daseoInUse("mWakefulness=Unknown", daseo), null);
  assert.equal(daseoInUse("mWakefulness=Awake", "nothing here"), null);
  assert.equal(
    daseoInUse("mWakefulness=Awake", "  topResumedActivity=null\n  mResumedActivity: null"),
    null,
  );
  assert.equal(daseoInUse("mWakefulness=Awake", `  mResumedActivity: null\n${upstream}`), false);
});

test("refuses a device without Daseo, a changed APK, a failed install and unreadable state", async (t) => {
  const stranger = queued(t);
  const strangerFold = fakeFold({ online: true, versionCode: null, target: 5181 });
  const none = await syncPhoneRelease({ statePath: stranger.statePath, adb: strangerFold.adb });
  assert.equal(none.state, "error");
  assert.match(none.detail, /not installed/);
  assert.ok(!strangerFold.calls.some((c) => c.startsWith("install")));

  const swapped = queued(t);
  writeFileSync(swapped.apk, "something else");
  const swappedFold = fakeFold({ online: true, versionCode: 5179, target: 5181 });
  assert.equal(
    (await syncPhoneRelease({ statePath: swapped.statePath, adb: swappedFold.adb })).state,
    "error",
  );
  assert.deepEqual(swappedFold.calls, []);

  const failing = queued(t);
  const failure = await syncPhoneRelease({
    statePath: failing.statePath,
    adb: fakeFold({ online: true, versionCode: 5179, target: 5181, installFails: true }).adb,
  });
  assert.equal(failure.state, "error");
  assert.match(failure.detail, /INSTALL_FAILED/);
  assert.equal(failing.state().attempts, 1);

  const unreadable = queued(t);
  const unreadableFold = fakeFold({
    online: true,
    versionCode: 5179,
    target: 5181,
    power: "garbage",
  });
  assert.equal(
    (await syncPhoneRelease({ statePath: unreadable.statePath, adb: unreadableFold.adb })).state,
    "error",
  );
  assert.ok(!unreadableFold.calls.some((c) => c.startsWith("install")));

  const corrupt = queued(t);
  writeFileSync(corrupt.statePath, "{");
  assert.equal(
    (await syncPhoneRelease({ statePath: corrupt.statePath, adb: fakeFold({}).adb })).state,
    "error",
  );

  assert.equal(
    (
      await syncPhoneRelease({
        statePath: path.join(corrupt.dir, "none.json"),
        adb: fakeFold({}).adb,
      })
    ).state,
    "idle",
  );
});

test("a live lock makes a second sync step aside; a stale one is taken over", async (t) => {
  const q = queued(t);
  writeFileSync(`${q.statePath}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }));
  const fold = fakeFold({ online: true, versionCode: 5179, target: 5181 });
  assert.equal((await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state, "busy");
  assert.deepEqual(fold.calls, []);

  writeFileSync(`${q.statePath}.lock`, JSON.stringify({ pid: 999_999, at: Date.now() }));
  assert.equal(
    (await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state,
    "installed",
  );
  assert.deepEqual(readdirSync(q.dir).sort(), ["Daseo-0.5.181.apk", "daseo-phone-release.json"]);
});

test("a newer queued release is not overwritten by an older sync's result", async (t) => {
  const q = queued(t);
  const phone = { online: true, versionCode: 5179, target: 5181 };
  const base = fakeFold(phone);
  const adb = async (args) => {
    if (args[0] === "install") {
      const apk2 = path.join(q.dir, "Daseo-0.5.182.apk");
      writeFileSync(apk2, "newer");
      queuePhoneRelease({
        statePath: q.statePath,
        pair: {
          version: "0.5.182",
          versionCode: 5182,
          androidCommit: COMMIT,
          apk: apk2,
          apkSha256: sha("newer"),
        },
      });
    }
    return base.adb(args);
  };
  const result = await syncPhoneRelease({ statePath: q.statePath, adb });
  assert.equal(result.superseded, true);
  assert.equal(q.state().version, "0.5.182");
  assert.equal(q.state().state, "queued");
});

function pairFor(dir, version, versionCode) {
  const apk = path.join(dir, `Daseo-${version}.apk`);
  writeFileSync(apk, `apk ${version}`);
  return { version, versionCode, androidCommit: COMMIT, apk, apkSha256: sha(`apk ${version}`) };
}

test("the Fold's target is on disk before the Mac activation starts", (t) => {
  const dir = tempDir(t, "daseo-persist-");
  const statePath = path.join(dir, "phone.json");
  const pid = persistPhoneTargetAndLaunch({
    statePath,
    pair: pairFor(dir, "0.5.181", 5181),
    launch: () => {
      const onDisk = JSON.parse(readFileSync(statePath, "utf8"));
      assert.equal(onDisk.version, "0.5.181");
      assert.equal(onDisk.state, "queued");
      assert.ok(existsSync(`${statePath}.lock`));
      return 77;
    },
  });
  assert.equal(pid, 77);
  assert.equal(existsSync(`${statePath}.lock`), false);
});

test("a busy lock or a failed write starts nothing", (t) => {
  const dir = tempDir(t, "daseo-persist-busy-");
  const statePath = path.join(dir, "phone.json");
  const previous = queuePhoneRelease({ statePath, pair: pairFor(dir, "0.5.180", 5180) });
  writeFileSync(
    `${statePath}.lock`,
    JSON.stringify({ pid: process.pid, at: Date.now(), token: "x" }),
  );
  let launched = 0;
  const launch = () => {
    launched += 1;
    return 1;
  };
  assert.throws(
    () => persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.181", 5181), launch }),
    /holds .*nothing was armed/,
  );
  assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), previous);
  rmSync(`${statePath}.lock`);

  assert.throws(() =>
    persistPhoneTargetAndLaunch({
      statePath: path.join(dir, "missing-dir", "phone.json"),
      pair: pairFor(dir, "0.5.181", 5181),
      launch,
    }),
  );
  assert.equal(launched, 0);
});

test("a launch that throws puts the previous target back, or removes a first one", (t) => {
  const dir = tempDir(t, "daseo-persist-fail-");
  const statePath = path.join(dir, "phone.json");
  const boom = () => {
    throw new Error("spawn failed");
  };
  assert.throws(
    () =>
      persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.181", 5181), launch: boom }),
    /spawn failed/,
  );
  assert.equal(existsSync(statePath), false);

  queuePhoneRelease({ statePath, pair: pairFor(dir, "0.5.180", 5180) });
  const previousText = readFileSync(statePath, "utf8");
  assert.throws(
    () =>
      persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.181", 5181), launch: boom }),
    /spawn failed/,
  );
  assert.equal(readFileSync(statePath, "utf8"), previousText);
  assert.equal(existsSync(`${statePath}.lock`), false);
});

test("an older arming cannot replace a newer queued target; a withdrawn one does not block", (t) => {
  const dir = tempDir(t, "daseo-persist-older-");
  const statePath = path.join(dir, "phone.json");
  queuePhoneRelease({ statePath, pair: pairFor(dir, "0.5.182", 5182) });
  let launched = 0;
  const launch = () => (launched += 1);
  assert.throws(
    () => persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.181", 5181), launch }),
    /queued target 0\.5\.182 is newer than 0\.5\.181/,
  );
  assert.equal(launched, 0);
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).version, "0.5.182");

  persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.182", 5182), launch });
  assert.equal(launched, 1);

  const current = JSON.parse(readFileSync(statePath, "utf8"));
  writeFileSync(statePath, JSON.stringify({ ...current, state: "withdrawn" }));
  persistPhoneTargetAndLaunch({ statePath, pair: pairFor(dir, "0.5.181", 5181), launch });
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).version, "0.5.181");
});

test("a withdrawn target is never installed", async (t) => {
  const q = queued(t);
  writeFileSync(q.statePath, JSON.stringify({ ...q.state(), state: "withdrawn" }));
  const fold = fakeFold({ online: true, versionCode: 5179, target: 5181 });
  assert.equal(
    (await syncPhoneRelease({ statePath: q.statePath, adb: fold.adb })).state,
    "withdrawn",
  );
  assert.deepEqual(fold.calls, []);
});

// ---------------------------------------------------------------------------------------------
// The real CLIs, with a fixture activation script (it only touches a file) and a fake adb.

function run(args, env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      args,
      { cwd: root, env: { ...process.env, ...env }, timeout: 120_000 },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

function fakeAdbBinary(dir) {
  const bin = path.join(dir, "adb");
  writeFileSync(path.join(dir, "mode"), "offline\n");
  writeFileSync(path.join(dir, "installed"), "5179\n");
  writeFileSync(
    bin,
    `#!/bin/sh
D='${dir}'
echo "$*" >> "$D/adb.log"
[ "$1" = "-s" ] && [ "$2" = "${PHONE_SERIAL}" ] || { echo "wrong serial" >&2; exit 9; }
shift 2
case "$1" in
  get-state) [ "$(cat "$D/mode")" = online ] || { echo "error: device offline" >&2; exit 1; }; echo device ;;
  install) [ "$2" = "-r" ] || exit 8; echo 5180 > "$D/installed"; echo Success ;;
  shell)
    case "$3" in
      package) c=$(cat "$D/installed"); echo "    versionCode=$c minSdk=24"; echo "    versionName=0.5.$((c - 5000))" ;;
      power) echo "  mWakefulness=Asleep" ;;
      activity) echo "  topResumedActivity=ActivityRecord{1 u0 sh.paseo.dgk/.MainActivity t1}" ;;
    esac ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

test("the activation CLI refuses an unpaired release before arming, even with --force-now", async (t) => {
  const f = fixture(t);
  rmSync(path.join(f.releaseDir, "Daseo-0.5.181.apk"));
  const armed = path.join(f.dir, "armed");
  writeFileSync(f.scriptPath, activationScript(f.stagedApp, "0.5.181", COMMIT, `touch "${armed}"`));
  const adb = fakeAdbBinary(f.dir);
  const statePath = path.join(f.dir, "phone.json");
  const result = await run(
    ["packages/desktop/scripts/daseo-activate-once.mjs", f.scriptPath, "--force-now"],
    { DASEO_RELEASE_DIR: f.releaseDir, DASEO_PHONE_RELEASE_STATE: statePath, DASEO_PHONE_ADB: adb },
  );
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /not a paired release: .*Daseo-0\.5\.181\.apk is not published/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(existsSync(armed), false);
  assert.equal(existsSync(statePath), false);
  assert.equal(existsSync(path.join(f.dir, "adb.log")), false);
});

test(
  "the activation CLI arms a real verified pair, queues the Fold, and phone-sync catches up",
  {
    skip: !existsSync(REAL_APK) && "no published 0.5.180 APK on this machine",
  },
  async (t) => {
    const f = fixture(t, { version: "0.5.180", commit: SPLIT_ANDROID, apk: REAL_APK });
    const armed = path.join(f.dir, "armed");
    writeFileSync(
      f.scriptPath,
      activationScript(f.stagedApp, "0.5.180", SPLIT_ANDROID, `touch "${armed}"`),
    );
    const adb = fakeAdbBinary(f.dir);
    const env = {
      DASEO_RELEASE_DIR: f.releaseDir,
      DASEO_PHONE_RELEASE_STATE: path.join(f.dir, "phone.json"),
      DASEO_PHONE_ADB: adb,
    };
    const armedRun = await run(
      ["packages/desktop/scripts/daseo-activate-once.mjs", f.scriptPath],
      env,
    );
    assert.equal(armedRun.code, 0, armedRun.stderr);
    assert.match(armedRun.stdout, /Paired release 0\.5\.180 verified/);
    assert.match(armedRun.stdout, /Fold: queued \(the Fold is not reachable/);
    for (let i = 0; i < 20 && !existsSync(armed); i += 1)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(existsSync(armed), true);

    writeFileSync(path.join(f.dir, "mode"), "online\n");
    const first = await run(["scripts/daseo-paired-release.mjs", "phone-sync"], env);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout).state, "installed");
    assert.equal(readFileSync(path.join(f.dir, "installed"), "utf8").trim(), "5180");
    const installs = () =>
      readFileSync(path.join(f.dir, "adb.log"), "utf8")
        .split("\n")
        .filter((l) => l.includes(" install ")).length;
    assert.equal(installs(), 1);

    const again = await run(["scripts/daseo-paired-release.mjs", "phone-sync"], env);
    assert.equal(JSON.parse(again.stdout).state, "installed");
    assert.equal(installs(), 1);

    const check = await run(["scripts/daseo-paired-release.mjs", "check", f.scriptPath], env);
    assert.equal(check.code, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).paired, true);
  },
);
