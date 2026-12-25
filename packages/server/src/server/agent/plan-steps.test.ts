import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { countLaneSteps, countSteps, parsePlanReference, PlanStepsReader } from "./plan-steps.js";

const PLAN = `# Plan
- [ ] a top-level box

## Lanes
### A — extension
- [x] one
- [ ] two
- [ ] three
#### Details
- [ ] four
### B — daemon
1. [x] one
2. [X] two
  - [ ] nested three
\`\`\`md
### not a heading
- [ ] an example
\`\`\`
- [~] dropped
- [ ] four
## Seams
- [ ] lead work
`;

describe("parsePlanReference", () => {
  test.each([
    ["Implement the plan at /p/plan.md. Read it.", { planPath: "/p/plan.md", lane: null }],
    ["Implement the plan at `/p/plan.md`.\nLane: B\n", { planPath: "/p/plan.md", lane: "B" }],
    [
      "Implement the plan at ~/p/plan.md\nLane: B2\nLane map: /p/lanes.json",
      { planPath: path.join(homedir(), "p/plan.md"), lane: "B2" },
    ],
    ["Implement the plan at relative/plan.md", null],
    ["Read /p/plan.md\nLane: B", null],
  ])("%j", (prompt, expected) => {
    expect(parsePlanReference(prompt)).toEqual(expected);
  });
});

describe("counting", () => {
  test("counts ticked and open boxes outside code fences and leaves other marks out", () => {
    expect(countSteps(PLAN)).toEqual({ done: 3, total: 10 });
  });

  test("counts one lane up to the next heading of its level", () => {
    expect(countLaneSteps(PLAN, "A")).toEqual({ done: 1, total: 4 });
    expect(countLaneSteps(PLAN, "B")).toEqual({ done: 2, total: 4 });
    expect(countLaneSteps("### Lane B: x\n- [x] 1\n- [ ] 2\n- [ ] 3", "B")).toEqual({
      done: 1,
      total: 3,
    });
    expect(countLaneSteps("### Broker\n- [x] 1\n- [ ] 2\n- [ ] 3", "B")).toBeNull();
  });

  test("a lane that is a number is not a numbered heading", () => {
    const boxes = "- [x] a\n- [x] b\n- [x] c\n";
    const open = "- [ ] a\n- [ ] b\n- [ ] c\n";
    const plan = `## 1. Goals\n${boxes}## Lane 1: daemon\n${open}`;
    expect(countLaneSteps(plan, "1")).toEqual({ done: 0, total: 3 });
    expect(countLaneSteps(`## 1. Goals\n${boxes}`, "1")).toBeNull();
  });

  test("fewer than three boxes are not steps", () => {
    expect(countSteps("- [x] one\n- [ ] two")).toBeNull();
  });
});

describe("PlanStepsReader", () => {
  let base: string;
  let root: string;
  let planPath: string;

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), "plan-steps-"));
    root = path.join(base, "plans");
    mkdirSync(path.join(root, "topic"), { recursive: true });
    planPath = path.join(root, "topic", "plan.md");
    writeFileSync(planPath, PLAN);
  });

  afterEach(() => rmSync(base, { recursive: true, force: true }));

  test("a lane prefers its progress file over its plan section", async () => {
    const reader = new PlanStepsReader({ planPath, lane: "B" }, root);
    expect(await reader.read()).toEqual({ done: 2, total: 4 });

    const progress = path.join(root, "topic", "progress-B.md");
    writeFileSync(progress, "- [x] 1\n- [x] 2\n- [x] 3\n");
    expect(await reader.read()).toEqual({ done: 3, total: 3 });

    writeFileSync(progress, "- [x] 1\n- [x] 2\n- [ ] 3\n- [ ] 4\n");
    expect(await reader.read()).toEqual({ done: 2, total: 4 });

    // Notes in prose: the plan's own section still counts.
    writeFileSync(progress, "Half way through.\n- [x] 1\n");
    expect(await reader.read()).toEqual({ done: 2, total: 4 });
  });

  test("parses a file again only after it changed", async () => {
    const reader = new PlanStepsReader({ planPath, lane: null }, root);
    const at = new Date("2026-12-23T00:00:00Z");
    writeFileSync(planPath, "- [x] 1\n- [ ] 2\n- [ ] 3\n");
    utimesSync(planPath, at, at);
    expect(await reader.read()).toEqual({ done: 1, total: 3 });
    // Same size and mtime: the cached count stands.
    writeFileSync(planPath, "- [x] 1\n- [x] 2\n- [ ] 3\n");
    utimesSync(planPath, at, at);
    expect(await reader.read()).toEqual({ done: 1, total: 3 });
    utimesSync(planPath, at, new Date(at.getTime() + 1_000));
    expect(await reader.read()).toEqual({ done: 2, total: 3 });
  });

  test("never reads outside the plans folder, not even through a link", async () => {
    const outside = path.join(base, "outside.md");
    writeFileSync(outside, PLAN);
    const link = path.join(root, "topic", "link.md");
    symlinkSync(outside, link);
    for (const target of [outside, link, path.join(root, "topic", "missing.md")]) {
      expect(await new PlanStepsReader({ planPath: target, lane: null }, root).read()).toBeNull();
    }
  });

  test("a readable plan without enough boxes has no steps", async () => {
    expect(await new PlanStepsReader({ planPath, lane: "Z" }, root).read()).toBeNull();
  });
});
