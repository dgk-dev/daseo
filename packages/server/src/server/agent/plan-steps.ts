// Local fork (DASEO.md delta 180): the steps of a subagent's plan, counted from the checkboxes it
// already ticks. A lead starts an implementer with `Implement the plan at <path>`; with a
// `Lane: X` line the steps live in `progress-X.md` beside the plan, or in the plan's `### X`
// section until that file exists.

import { realpath, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface StepCount {
  done: number;
  total: number;
}

export interface PlanReference {
  planPath: string;
  lane: string | null;
}

/** What the plan says: counted steps, a plan without usable steps, or no readable plan file. */
export type PlanStepsResult =
  | { kind: "steps"; steps: StepCount }
  | { kind: "no_steps" }
  | { kind: "no_plan" };

/** Fewer boxes than this are not a step list. */
const MIN_STEPS = 3;
const MAX_PLAN_BYTES = 1024 * 1024;
const PLAN_PATH_PATTERN = /\bImplement the plan at\s+[`"'<]?((?:~\/|\/)[^\s`"'<>]+\.md)\b/;
const LANE_PATTERN = /^[ \t]*Lane:[ \t]*([A-Za-z0-9][A-Za-z0-9_-]*)[ \t]*$/m;
const STEP_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?=\s|$)/;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;
const FENCE_PATTERN = /^\s*(```|~~~)/;

export function defaultPlansRoot(): string {
  return path.join(homedir(), ".pi", "agent", "plans");
}

export function parsePlanReference(prompt: string): PlanReference | null {
  const planPath = PLAN_PATH_PATTERN.exec(prompt)?.[1];
  if (!planPath) return null;
  return {
    planPath: planPath.startsWith("~/") ? path.join(homedir(), planPath.slice(2)) : planPath,
    lane: LANE_PATTERN.exec(prompt)?.[1] ?? null,
  };
}

/** Lines outside code fences, where `#` is a comment and `- [ ]` an example. */
function proseLines(markdown: string): string[] {
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = FENCE_PATTERN.exec(line)?.[1] ?? null;
    if (fence) {
      if (marker === fence) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    lines.push(line);
  }
  return lines;
}

function countStepLines(lines: readonly string[]): StepCount | null {
  let done = 0;
  let total = 0;
  for (const line of lines) {
    const mark = STEP_PATTERN.exec(line)?.[1];
    if (mark === undefined) continue;
    total += 1;
    if (mark !== " ") done += 1;
  }
  return total >= MIN_STEPS ? { done, total } : null;
}

/** Ticked and open checkboxes; null below three. Other marks (`[~]`, `[-]`) are dropped steps. */
export function countSteps(markdown: string): StepCount | null {
  return countStepLines(proseLines(markdown));
}

/** The steps under the plan's own `### X` (or `### Lane X`) heading. */
export function countLaneSteps(markdown: string, lane: string): StepCount | null {
  const laneTitle = new RegExp(`^(?:lane\\s+)?${lane}(?=$|[\\s.:,(\\u2013\\u2014])`, "i");
  let level: number | null = null;
  const section: string[] = [];
  for (const line of proseLines(markdown)) {
    const heading = HEADING_PATTERN.exec(line);
    if (heading) {
      const depth = heading[1]!.length;
      if (level !== null && depth <= level) break;
      if (level === null && depth >= 2 && laneTitle.test(heading[2]!.trim())) {
        level = depth;
        continue;
      }
    }
    if (level !== null) section.push(line);
  }
  return level === null ? null : countStepLines(section);
}

interface CachedCount {
  mtimeMs: number;
  size: number;
  steps: StepCount | null;
}

/** Reads one agent's plan, parsing a file again only after it changed. */
export class PlanStepsReader {
  private readonly cache = new Map<string, CachedCount>();

  constructor(
    private readonly reference: PlanReference,
    private readonly plansRoot: string,
  ) {}

  async read(): Promise<PlanStepsResult> {
    const { planPath, lane } = this.reference;
    if (lane) {
      const progress = await this.countFile(
        path.join(path.dirname(planPath), `progress-${lane}.md`),
        countSteps,
      );
      if (progress) return toResult(progress.steps);
    }
    const plan = await this.countFile(planPath, (markdown) =>
      lane ? countLaneSteps(markdown, lane) : countSteps(markdown),
    );
    return plan ? toResult(plan.steps) : { kind: "no_plan" };
  }

  /** Null when the file is missing, unreadable, or outside the plans folder. */
  private async countFile(
    filePath: string,
    count: (markdown: string) => StepCount | null,
  ): Promise<{ steps: StepCount | null } | null> {
    try {
      const [root, target] = await Promise.all([realpath(this.plansRoot), realpath(filePath)]);
      if (!target.startsWith(root + path.sep)) return null;
      const stats = await stat(target);
      if (!stats.isFile() || stats.size > MAX_PLAN_BYTES) return null;
      const cached = this.cache.get(filePath);
      if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) return cached;
      const next: CachedCount = {
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        steps: count(await readFile(target, "utf8")),
      };
      this.cache.set(filePath, next);
      return next;
    } catch {
      return null;
    }
  }
}

function toResult(steps: StepCount | null): PlanStepsResult {
  return steps ? { kind: "steps", steps } : { kind: "no_steps" };
}
