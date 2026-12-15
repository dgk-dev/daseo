import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  type AutomationPolicy,
  type QuietCheckProcessResult,
  assertValidLandingDirective,
  interpretQuietCheckResult,
  parseAutomationPolicy,
  parseLandingDirective,
  promptSha256,
  readAutomationPolicy,
  resolveQuietCheckEnrolment,
  resolveScheduleLanding,
  runQuietCheckProcess,
} from "./automation-policy.js";

const HOME = "/Users/tester";
const COMPANY = "/Users/tester/ws/hym";

function enabledPolicy(overrides: Record<string, unknown> = {}): AutomationPolicy {
  const state = parseAutomationPolicy(
    {
      version: 1,
      home: HOME,
      company: COMPANY,
      companyRoots: ["/Users/tester/ws/hdex-cafe24", "/Users/tester/ws/dfcorp-site"],
      ...overrides,
    },
    HOME,
  );
  if (state.status !== "enabled") throw new Error(`policy not enabled: ${JSON.stringify(state)}`);
  return state.policy;
}

function processResult(overrides: Partial<QuietCheckProcessResult>): QuietCheckProcessResult {
  return {
    exitCode: 0,
    signal: null,
    stdout: "",
    stdoutOverflow: false,
    timedOut: false,
    spawnError: null,
    ...overrides,
  };
}

describe("automation policy file", () => {
  test("is enabled only for this user's home", () => {
    expect(
      parseAutomationPolicy({ version: 1, home: "/Users/other", company: COMPANY }, HOME),
    ).toMatchObject({ status: "disabled" });
  });

  test("reports malformed files as invalid instead of passing them", () => {
    expect(parseAutomationPolicy({ version: 2, home: HOME, company: COMPANY }, HOME)).toMatchObject(
      { status: "invalid" },
    );
    expect(
      parseAutomationPolicy({ version: 1, home: HOME, company: COMPANY, extra: true }, HOME),
    ).toMatchObject({ status: "invalid" });
    expect(
      parseAutomationPolicy(
        { version: 1, home: HOME, company: COMPANY, quietChecks: { a: "ABC" } },
        HOME,
      ),
    ).toMatchObject({ status: "invalid" });
    expect(
      parseAutomationPolicy(
        { version: 1, home: HOME, company: COMPANY, landingByScheduleId: { a: "automations" } },
        HOME,
      ),
    ).toMatchObject({ status: "invalid" });
    expect(parseAutomationPolicy({ version: 1, home: HOME, company: "/opt/hym" }, HOME)).toEqual({
      status: "invalid",
      error: "company: must be a folder inside home",
    });
    expect(
      parseAutomationPolicy(
        { version: 1, home: HOME, company: COMPANY, hideEmptyProjects: [COMPANY] },
        HOME,
      ),
    ).toMatchObject({ status: "invalid" });
  });

  describe("on disk", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "automation-policy-test-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    test("an absent file means legacy behavior", async () => {
      expect(await readAutomationPolicy({ paseoHome: dir, homeDir: HOME })).toEqual({
        status: "absent",
      });
    });

    test("a file that is not JSON is invalid", async () => {
      await writeFile(join(dir, "automation-policy.json"), "{ nope");
      expect(await readAutomationPolicy({ paseoHome: dir, homeDir: HOME })).toMatchObject({
        status: "invalid",
      });
    });
  });
});

describe("landing", () => {
  const policy = enabledPolicy({ landingByScheduleId: { e7556b20: "hym" } });
  const land = (cwd: string, prompt = "check", scheduleId = "s1") =>
    resolveScheduleLanding({ policy, scheduleId, prompt, cwd });

  test("company roots and their descendants land in the company workspace", () => {
    expect(land(COMPANY)).toEqual({ root: COMPANY, reason: "company-root" });
    expect(land("/Users/tester/ws/hym/apps/office")).toEqual({
      root: COMPANY,
      reason: "company-root",
    });
    expect(land("/Users/tester/ws/hdex-cafe24")).toEqual({ root: COMPANY, reason: "company-root" });
  });

  test("path boundaries are respected and everything else lands at home", () => {
    expect(land("/Users/tester/ws/hymn")).toEqual({ root: HOME, reason: "home-fallback" });
    expect(land("/Users/tester/ws/hdex-cafe24-old")).toEqual({
      root: HOME,
      reason: "home-fallback",
    });
    expect(land("/Users/tester/ws/pi-local")).toEqual({ root: HOME, reason: "home-fallback" });
    expect(land(HOME)).toEqual({ root: HOME, reason: "home-fallback" });
    expect(land("/tmp/elsewhere")).toEqual({ root: HOME, reason: "home-fallback" });
  });

  test("a per-schedule override wins, then the exact first prompt line", () => {
    expect(land(HOME, "check", "e7556b20")).toEqual({
      root: COMPANY,
      reason: "schedule-override",
    });
    expect(land(HOME, "Daseo landing: hym\nRead the board")).toEqual({
      root: COMPANY,
      reason: "prompt-directive",
    });
    expect(land(COMPANY, "Daseo landing: ddgk\nPersonal")).toEqual({
      root: HOME,
      reason: "prompt-directive",
    });
  });

  test("words in the task text are never used as a landing hint", () => {
    expect(land(HOME, "HYM company check, land in hym please")).toEqual({
      root: HOME,
      reason: "home-fallback",
    });
    expect(land(HOME, "Intro\nDaseo landing: hym")).toEqual({
      root: HOME,
      reason: "home-fallback",
    });
  });

  test("a malformed landing line is refused", () => {
    expect(parseLandingDirective("Daseo landing: automations\nx")).toEqual({
      kind: "invalid",
      line: "Daseo landing: automations",
    });
    expect(() => assertValidLandingDirective("daseo landing: HYM")).toThrow(/Invalid landing/);
    expect(() => assertValidLandingDirective("Daseo landing: hym\nok")).not.toThrow();
  });
});

describe("quiet check contract", () => {
  const sha = promptSha256("prompt");
  const expected = { scheduleId: "8f40b90c", promptSha256: sha };
  const ok = (body: Record<string, unknown>) =>
    processResult({
      stdout: JSON.stringify({
        version: 1,
        scheduleId: "8f40b90c",
        promptSha256: sha,
        outcome: "normal",
        summary: "기준 2026-12-15 09:00, 대기 0건",
        ...body,
      }),
    });

  test("enrolment needs the exact id and the sha256 of the stored prompt", () => {
    const policy = enabledPolicy({ quietChecks: { "8f40b90c": sha } });
    expect(resolveQuietCheckEnrolment(policy, "8f40b90c", "prompt")).toEqual({
      kind: "enrolled",
      promptSha256: sha,
    });
    expect(resolveQuietCheckEnrolment(policy, "8f40b90c", "prompt edited")).toMatchObject({
      kind: "stale",
    });
    expect(resolveQuietCheckEnrolment(policy, "other", "prompt")).toEqual({
      kind: "not-enrolled",
    });
  });

  test("normal and action pass through with their summary", () => {
    expect(interpretQuietCheckResult(ok({}), expected)).toEqual({
      kind: "normal",
      summary: "기준 2026-12-15 09:00, 대기 0건",
    });
    expect(interpretQuietCheckResult(ok({ outcome: "action" }), expected)).toMatchObject({
      kind: "action",
    });
  });

  test("anything off contract fails instead of passing", () => {
    const cases: Array<[QuietCheckProcessResult, string]> = [
      [ok({ extra: 1 }), "output keys do not match the contract"],
      [ok({ version: 2 }), "unknown output version"],
      [ok({ scheduleId: "other" }), "output is for another schedule"],
      [ok({ promptSha256: "0".repeat(64) }), "output is for another prompt"],
      [ok({ outcome: "fine" }), "unknown outcome"],
      [ok({ summary: "" }), "summary is missing"],
      [ok({ summary: "x".repeat(1001) }), "summary over 1000 characters"],
      [processResult({ stdout: "all normal" }), "output is not JSON"],
      [processResult({ stdout: "[]" }), "output is not a JSON object"],
      [{ ...ok({}), exitCode: 2 }, "exit code 2"],
      [processResult({ exitCode: null, signal: "SIGKILL", timedOut: true }), "timed out"],
      [processResult({ stdoutOverflow: true }), "output over 4096 bytes"],
      [processResult({ exitCode: null, spawnError: "ENOENT" }), "could not start: ENOENT"],
    ];
    for (const [result, reason] of cases) {
      expect(interpretQuietCheckResult(result, expected)).toEqual({ kind: "failed", reason });
    }
  });
});

describe("quiet check process", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "quiet-check-process-test-"));
    await mkdir(dir, { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function run(script: string, timeoutMs = 5_000) {
    const scriptPath = join(dir, "check.mjs");
    await writeFile(scriptPath, script);
    return runQuietCheckProcess({
      command: { executable: process.execPath, scriptPath, timeoutMs },
      scheduleId: "8f40b90c",
      promptSha256: "a".repeat(64),
      cwd: dir,
    });
  }

  test("passes the id and hash as arguments without a shell", async () => {
    const result = await run("process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, stdoutOverflow: false });
    expect(JSON.parse(result.stdout)).toEqual(["8f40b90c", "a".repeat(64)]);
  });

  test("stops a check that runs past its timeout", async () => {
    const result = await run("setTimeout(() => {}, 60_000);", 200);
    expect(result.timedOut).toBe(true);
  });

  test("stops a check whose output passes the cap", async () => {
    const result = await run(
      "process.stdout.write('x'.repeat(10_000)); setTimeout(() => {}, 5000);",
    );
    expect(result.stdoutOverflow).toBe(true);
    expect(result.stdout).toBe("");
  });

  test("reports a missing executable", async () => {
    const result = await runQuietCheckProcess({
      command: {
        executable: join(dir, "no-node"),
        scriptPath: join(dir, "x.mjs"),
        timeoutMs: 1000,
      },
      scheduleId: "8f40b90c",
      promptSha256: "a".repeat(64),
      cwd: dir,
    });
    expect(result.spawnError).toMatch(/ENOENT/);
  });
});
