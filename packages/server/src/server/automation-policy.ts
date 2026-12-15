import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";

// Local fork (DASEO.md delta 169). One optional file on this Mac decides where scheduled runs
// land in the sidebar, which read-only schedules may finish without a model, and which empty
// project headers stay hidden. The file is read on every fire, so an edit applies to the next
// run without a daemon restart. Without the file, or when its `home` is not this user's home,
// every schedule behaves exactly as before.

export const AUTOMATION_POLICY_FILENAME = "automation-policy.json";

/** Fixed interpreter and script for quiet checks. Nothing in a prompt or the policy changes them. */
export const QUIET_CHECK_EXECUTABLE = "/opt/homebrew/bin/node";
export const QUIET_CHECK_SCRIPT_FROM_HOME = "ws/pi-local/scripts/quiet-checks/check.mjs";
export const QUIET_CHECK_TIMEOUT_MS = 45_000;
export const QUIET_CHECK_MAX_STDOUT_BYTES = 4096;
export const QUIET_CHECK_MAX_SUMMARY_CHARS = 1000;

const SHA256_HEX = /^[0-9a-f]{64}$/;
/** The Slack inbox poller's project, inside `company`; it is never hidden. */
export const INBOUND_FOLDER_NAME = "hym-feedback";

export type LandingTarget = "hym" | "ddgk";

const AbsolutePathSchema = z
  .string()
  .min(1)
  .refine((value) => isAbsolute(value), { message: "must be an absolute path" });

const AutomationPolicyFileSchema = z
  .object({
    version: z.literal(1),
    home: AbsolutePathSchema,
    company: AbsolutePathSchema,
    companyRoots: z.array(AbsolutePathSchema).optional(),
    landingByScheduleId: z.record(z.string().min(1), z.enum(["hym", "ddgk"])).optional(),
    hideEmptyProjects: z.array(AbsolutePathSchema).optional(),
    quietChecks: z
      .record(
        z.string().min(1),
        z.string().regex(SHA256_HEX, { message: "must be a lowercase hex sha256" }),
      )
      .optional(),
  })
  .strict();

export interface AutomationPolicy {
  home: string;
  company: string;
  /** `company` first, then every extra company root. */
  companyRoots: string[];
  landingByScheduleId: Record<string, LandingTarget>;
  hideEmptyProjects: string[];
  quietChecks: Record<string, string>;
}

export type AutomationPolicyState =
  | { status: "absent" }
  | { status: "disabled"; reason: string }
  | { status: "invalid"; error: string }
  | { status: "enabled"; policy: AutomationPolicy };

function normalizePath(value: string): string {
  return resolve(value);
}

export function isPathWithin(child: string, root: string): boolean {
  const normalizedChild = normalizePath(child);
  const normalizedRoot = normalizePath(root);
  if (normalizedChild === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedChild.startsWith(prefix);
}

export function parseAutomationPolicy(
  raw: unknown,
  homeDir: string,
): Exclude<AutomationPolicyState, { status: "absent" }> {
  const parsed = AutomationPolicyFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    return { status: "invalid", error: issues };
  }
  const file = parsed.data;
  const home = normalizePath(file.home);
  if (home !== normalizePath(homeDir)) {
    return { status: "disabled", reason: `policy home ${home} is not this user's home` };
  }
  const company = normalizePath(file.company);
  if (company === home || !isPathWithin(company, home)) {
    return { status: "invalid", error: "company: must be a folder inside home" };
  }
  const extraRoots = (file.companyRoots ?? []).map(normalizePath);
  for (const root of extraRoots) {
    if (root === home || !isPathWithin(root, home)) {
      return { status: "invalid", error: `companyRoots: ${root} must be a folder inside home` };
    }
  }
  const hidden = (file.hideEmptyProjects ?? []).map(normalizePath);
  const inbound = join(company, INBOUND_FOLDER_NAME);
  for (const root of hidden) {
    // A root that is, or contains, home, the company project or the Slack intake would hide a
    // landing project.
    if (isPathWithin(company, root) || isPathWithin(inbound, root)) {
      return {
        status: "invalid",
        error: `hideEmptyProjects: ${root} is or contains a landing root and is never hidden`,
      };
    }
  }
  return {
    status: "enabled",
    policy: {
      home,
      company,
      companyRoots: [company, ...extraRoots.filter((root) => root !== company)],
      landingByScheduleId: { ...file.landingByScheduleId },
      hideEmptyProjects: [...new Set(hidden)],
      quietChecks: { ...file.quietChecks },
    },
  };
}

export async function readAutomationPolicy(input: {
  paseoHome: string;
  homeDir: string;
}): Promise<AutomationPolicyState> {
  let text: string;
  try {
    text = await readFile(join(input.paseoHome, AUTOMATION_POLICY_FILENAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { status: "absent" };
    }
    return {
      status: "invalid",
      error: `cannot read ${AUTOMATION_POLICY_FILENAME}: ${(error as Error).message}`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { status: "invalid", error: `not JSON: ${(error as Error).message}` };
  }
  return parseAutomationPolicy(raw, input.homeDir);
}

// ---------------------------------------------------------------------------------------------
// Landing

export type LandingDirective =
  | { kind: "none" }
  | { kind: "landing"; target: LandingTarget }
  | { kind: "invalid"; line: string };

const LANDING_DIRECTIVE_PREFIX = /^daseo landing\s*:/i;
const LANDING_DIRECTIVE_EXACT = /^Daseo landing: (hym|ddgk)$/;

/** Reads the optional exact first prompt line `Daseo landing: hym` or `Daseo landing: ddgk`. */
export function parseLandingDirective(prompt: string): LandingDirective {
  const firstLine = (prompt.split(/\r?\n/, 1)[0] ?? "").trim();
  if (!LANDING_DIRECTIVE_PREFIX.test(firstLine)) {
    return { kind: "none" };
  }
  const match = LANDING_DIRECTIVE_EXACT.exec(firstLine);
  if (!match) {
    return { kind: "invalid", line: firstLine };
  }
  return { kind: "landing", target: match[1] as LandingTarget };
}

export function assertValidLandingDirective(prompt: string): void {
  const directive = parseLandingDirective(prompt);
  if (directive.kind === "invalid") {
    throw new Error(
      `Invalid landing line "${directive.line}": use exactly "Daseo landing: hym" or "Daseo landing: ddgk"`,
    );
  }
}

export type LandingReason =
  | "schedule-override"
  | "prompt-directive"
  | "company-root"
  | "home-fallback";

export interface ScheduleLanding {
  /** Directory of the workspace (and so the project) the run is filed under. */
  root: string;
  reason: LandingReason;
}

export function resolveScheduleLanding(input: {
  policy: AutomationPolicy;
  scheduleId: string;
  prompt: string;
  cwd: string;
}): ScheduleLanding {
  const { policy } = input;
  const rootFor = (target: LandingTarget) => (target === "hym" ? policy.company : policy.home);
  const override = policy.landingByScheduleId[input.scheduleId];
  if (override) {
    return { root: rootFor(override), reason: "schedule-override" };
  }
  const directive = parseLandingDirective(input.prompt);
  if (directive.kind === "landing") {
    return { root: rootFor(directive.target), reason: "prompt-directive" };
  }
  if (policy.companyRoots.some((root) => isPathWithin(input.cwd, root))) {
    return { root: policy.company, reason: "company-root" };
  }
  return { root: policy.home, reason: "home-fallback" };
}

// ---------------------------------------------------------------------------------------------
// Quiet checks

export function promptSha256(prompt: string): string {
  return createHash("sha256").update(prompt, "utf8").digest("hex");
}

export type QuietCheckEnrolment =
  | { kind: "not-enrolled" }
  | { kind: "stale"; promptSha256: string }
  | { kind: "enrolled"; promptSha256: string };

/** Enrolled only when the policy names this id with the sha256 of this exact stored prompt. */
export function resolveQuietCheckEnrolment(
  policy: AutomationPolicy,
  scheduleId: string,
  prompt: string,
): QuietCheckEnrolment {
  const expected = policy.quietChecks[scheduleId];
  if (!expected) return { kind: "not-enrolled" };
  const actual = promptSha256(prompt);
  return actual === expected
    ? { kind: "enrolled", promptSha256: actual }
    : { kind: "stale", promptSha256: actual };
}

export interface QuietCheckProcessResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stdoutOverflow: boolean;
  timedOut: boolean;
  spawnError: string | null;
}

export type QuietCheckOutcome =
  | { kind: "normal"; summary: string }
  | { kind: "action"; summary: string }
  | { kind: "failed"; reason: string };

const QUIET_CHECK_KEYS = ["outcome", "promptSha256", "scheduleId", "summary", "version"];

export function interpretQuietCheckResult(
  result: QuietCheckProcessResult,
  expected: { scheduleId: string; promptSha256: string },
): QuietCheckOutcome {
  if (result.spawnError) return { kind: "failed", reason: `could not start: ${result.spawnError}` };
  if (result.timedOut) return { kind: "failed", reason: "timed out" };
  if (result.stdoutOverflow) {
    return { kind: "failed", reason: `output over ${QUIET_CHECK_MAX_STDOUT_BYTES} bytes` };
  }
  if (result.exitCode !== 0) {
    return {
      kind: "failed",
      reason: result.signal ? `ended by ${result.signal}` : `exit code ${result.exitCode}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { kind: "failed", reason: "output is not JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "failed", reason: "output is not a JSON object" };
  }
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.length !== QUIET_CHECK_KEYS.length ||
    keys.some((key, i) => key !== QUIET_CHECK_KEYS[i])
  ) {
    return { kind: "failed", reason: "output keys do not match the contract" };
  }
  if (record.version !== 1) return { kind: "failed", reason: "unknown output version" };
  if (record.scheduleId !== expected.scheduleId) {
    return { kind: "failed", reason: "output is for another schedule" };
  }
  if (record.promptSha256 !== expected.promptSha256) {
    return { kind: "failed", reason: "output is for another prompt" };
  }
  if (typeof record.summary !== "string" || record.summary.trim().length === 0) {
    return { kind: "failed", reason: "summary is missing" };
  }
  if (record.summary.length > QUIET_CHECK_MAX_SUMMARY_CHARS) {
    return { kind: "failed", reason: `summary over ${QUIET_CHECK_MAX_SUMMARY_CHARS} characters` };
  }
  if (record.outcome === "normal") return { kind: "normal", summary: record.summary.trim() };
  if (record.outcome === "action") return { kind: "action", summary: record.summary.trim() };
  return { kind: "failed", reason: "unknown outcome" };
}

export interface QuietCheckCommand {
  executable: string;
  scriptPath: string;
  timeoutMs: number;
}

export function defaultQuietCheckCommand(homeDir: string): QuietCheckCommand {
  return {
    executable: QUIET_CHECK_EXECUTABLE,
    scriptPath: join(homeDir, QUIET_CHECK_SCRIPT_FROM_HOME),
    timeoutMs: QUIET_CHECK_TIMEOUT_MS,
  };
}

/** Runs the fixed check without a shell. Stdout is capped; stderr is drained and dropped. */
export async function runQuietCheckProcess(input: {
  command: QuietCheckCommand;
  scheduleId: string;
  promptSha256: string;
  cwd: string;
}): Promise<QuietCheckProcessResult> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let stdoutOverflow = false;
  let timedOut = false;
  const child = spawn(
    input.command.executable,
    [input.command.scriptPath, input.scheduleId, input.promptSha256],
    { cwd: input.cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], env: process.env },
  );
  const timer = setTimeout(
    () => {
      timedOut = true;
      child.kill("SIGKILL");
    },
    Math.min(input.command.timeoutMs, QUIET_CHECK_TIMEOUT_MS),
  );
  child.stdout.on("data", (chunk: Buffer) => {
    if (stdoutOverflow) return;
    bytes += chunk.length;
    if (bytes > QUIET_CHECK_MAX_STDOUT_BYTES) {
      stdoutOverflow = true;
      chunks.length = 0;
      child.kill("SIGKILL");
      return;
    }
    chunks.push(chunk);
  });
  child.stderr.resume();
  // The first of "error" (could not start) and "close" decides; a later event is ignored.
  const exit = await new Promise<{
    exitCode: number | null;
    signal: string | null;
    spawnError: string | null;
  }>((resolveExit) => {
    child.once("error", (error) =>
      resolveExit({ exitCode: null, signal: null, spawnError: error.message }),
    );
    child.once("close", (code, signal) =>
      resolveExit({ exitCode: code, signal, spawnError: null }),
    );
  });
  clearTimeout(timer);
  return {
    ...exit,
    stdout: Buffer.concat(chunks).toString("utf8"),
    stdoutOverflow,
    timedOut,
  };
}
