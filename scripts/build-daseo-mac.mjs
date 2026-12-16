import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FREE_PERCENT_FLOOR, PRESSURE_LEVEL_LIMIT, readMacMemory } from "./build-daseo-android.mjs";

// The Mac app build runs last on this Mac (David-Daniel 2026-12-16: "daseo 빌드는 최저 순위로").
// The 0.5.184 build (2026-12-16 09:57-10:14 KST) took swap from 2.5 to 13.8 GB while a dozen
// agents and HYM push checks were running. It cannot leave the Mac (it is signed with the local
// "Daseo Local Code Signing" identity), so it waits until memory has room, by the same signal and
// thresholds as the Android route and the HYM push gate, then runs at background priority
// (`taskpolicy -b`: efficiency cores, throttled disk; `nice 20`), so every other process goes first.
const POLL_MS = 60_000;
const CALM_READINGS = 2;

export function memoryHasRoom(memory) {
  const { freePercent, pressureLevel } = memory ?? {};
  if (!Number.isFinite(freePercent) || !Number.isFinite(pressureLevel)) return false;
  return pressureLevel < PRESSURE_LEVEL_LIMIT && freePercent >= FREE_PERCENT_FLOOR;
}

function describe(memory) {
  return `free ${memory.freePercent ?? "?"}%, level ${memory.pressureLevel ?? "?"}`;
}

async function waitForRoom({ maxWaitMinutes }) {
  const deadline = Date.now() + maxWaitMinutes * 60_000;
  let calm = 0;
  for (;;) {
    const memory = readMacMemory();
    calm = memoryHasRoom(memory) ? calm + 1 : 0;
    let state = "waiting";
    if (calm >= CALM_READINGS) state = "room, starting";
    else if (calm > 0) state = "room, confirming";
    console.log(`[build-daseo-mac] ${new Date().toISOString()} ${describe(memory)}: ${state}`);
    if (calm >= CALM_READINGS) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Mac memory had no room for ${maxWaitMinutes} min (needs level < ${PRESSURE_LEVEL_LIMIT} and free >= ${FREE_PERCENT_FLOOR}%); nothing was built. Run again later, or pass --no-wait.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status ?? result.signal}`);
  }
}

export async function buildMac(args) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const maxArg = args.find((arg) => arg.startsWith("--max-wait-min="));
  const maxWaitMinutes = maxArg ? Number(maxArg.split("=")[1]) : 360;
  if (!Number.isFinite(maxWaitMinutes) || maxWaitMinutes < 0)
    throw new Error("--max-wait-min=<minutes> takes a number");
  if (!args.includes("--no-wait")) await waitForRoom({ maxWaitMinutes });
  const low = ["-b", "nice", "-n", "20"];
  run("taskpolicy", [...low, "npm", "run", "brand:check"], root);
  run(
    "taskpolicy",
    [
      ...low,
      "npm",
      "run",
      "build:desktop",
      "--",
      "--publish",
      "never",
      "--mac",
      "--arm64",
      "--dir",
    ],
    root,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildMac(process.argv.slice(2)).catch((error) => {
    console.error(`[build-daseo-mac] ${error.message}`);
    process.exit(1);
  });
}
