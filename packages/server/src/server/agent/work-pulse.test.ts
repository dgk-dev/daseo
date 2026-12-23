import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { AgentStreamEvent, AgentTaskItem, ToolCallDetail } from "./agent-sdk-types.js";
import {
  countTaskSteps,
  describeToolCall,
  WORK_PULSE_INTERVAL_MS,
  WorkPulseTracker,
} from "./work-pulse.js";

const AGENT = { id: "child", cwd: "/repo" };

function toolCall(name: string, detail: ToolCallDetail) {
  return {
    type: "tool_call" as const,
    callId: "c",
    name,
    detail,
    status: "running" as const,
    error: null,
  };
}

function toolEvent(command: string): AgentStreamEvent {
  return {
    type: "timeline",
    provider: "pi",
    item: toolCall("bash", { type: "shell", command, output: "SECRET OUTPUT" }),
  };
}

describe("describeToolCall", () => {
  test.each<[string, ToolCallDetail, string]>([
    [
      "bash",
      { type: "shell", command: "npm  run\n typecheck", output: "x" },
      "bash npm run typecheck",
    ],
    ["bash", { type: "shell", command: "cd /repo/packages && npx vitest" }, "bash npx vitest"],
    ["bash", { type: "shell", command: "cd /repo" }, "bash cd /repo"],
    ["read", { type: "read", filePath: "/repo/src/a.ts", content: "body" }, "read src/a.ts"],
    [
      "mcp__custom-tools__web_search",
      { type: "unknown", input: { query: "pi rpc" }, output: "found" },
      "web_search pi rpc",
    ],
    [
      "wait_for",
      {
        type: "unknown",
        input: { action: "create", command: "sleep 9", description: "office deploy" },
        output: null,
      },
      "wait_for office deploy",
    ],
    [
      "paseo.browser_screenshot",
      { type: "unknown", input: { browserId: "b" }, output: null },
      "browser_screenshot",
    ],
  ])("%s %j", (name, detail, expected) => {
    expect(describeToolCall(toolCall(name, detail), "/repo")).toBe(expected);
  });

  test("is one line of at most 80 characters", () => {
    const text = describeToolCall(
      toolCall("bash", { type: "shell", command: `echo ${"가".repeat(5_000)}` }),
      "/repo",
    );
    expect(Array.from(text)).toHaveLength(80);
    expect(text.endsWith("가…")).toBe(true);
  });
});

test("task steps leave dropped tasks out", () => {
  const tasks: AgentTaskItem[] = [
    { text: "a", completed: true },
    { text: "b", completed: false, state: "hold" },
    { text: "c", completed: false, state: "deleted" },
  ];
  expect(countTaskSteps(tasks)).toEqual({ done: 1, total: 2 });
  expect(countTaskSteps([tasks[2]!])).toBeNull();
});

describe("WorkPulseTracker", () => {
  const START = Date.parse("2026-12-23T00:00:00Z");
  let plansRoot: string;
  let prompt: string | null;
  let tasks: AgentTaskItem[] | null;
  let published: unknown[];
  let tracker: WorkPulseTracker;

  beforeEach(() => {
    plansRoot = mkdtempSync(path.join(tmpdir(), "work-pulse-"));
    prompt = "Fix the button";
    tasks = null;
    published = [];
    vi.useFakeTimers({ now: START, toFake: ["setTimeout", "clearTimeout", "Date"] });
    tracker = new WorkPulseTracker({
      readFirstPrompt: () => prompt,
      readTasks: () => tasks,
      publish: (agentId) => published.push(tracker.take(agentId)),
      plansRoot,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(plansRoot, { recursive: true, force: true });
  });

  /** Lets the plan file reads of a flush finish; they run on real I/O. */
  async function settle(): Promise<void> {
    for (let index = 0; index < 30; index += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  async function advance(ms: number): Promise<void> {
    vi.advanceTimersByTime(ms);
    await settle();
  }

  test("publishes at once, then at most every 10 s, and only after something happened", async () => {
    tracker.note(AGENT, toolEvent("npm test"));
    await advance(0);
    expect(published).toEqual([{ at: START, text: "bash npm test" }]);

    for (let second = 1; second <= 9; second += 1) {
      await advance(1_000);
      tracker.note(AGENT, toolEvent(`step ${second}`));
    }
    expect(published).toHaveLength(1);
    await advance(1_000);
    expect(published).toHaveLength(2);
    expect(published[1]).toEqual({ at: START + 9_000, text: "bash step 9" });

    await advance(10 * WORK_PULSE_INTERVAL_MS);
    expect(published).toHaveLength(2);
    expect(tracker.get("child")).toEqual({ at: START + 9_000, text: "bash step 9" });
  });

  test("a pulse another broadcast already carried is not sent again", async () => {
    tracker.note(AGENT, toolEvent("npm test"));
    tracker.take("child");
    await advance(0);
    expect(published).toEqual([]);
  });

  test("a box ticked right before the agent went idle still arrives", async () => {
    const plan = path.join(plansRoot, "plan.md");
    writeFileSync(plan, "- [x] 1\n- [ ] 2\n- [ ] 3\n");
    prompt = `Implement the plan at ${plan}. Read it fully first.`;
    tasks = [{ text: "own list", completed: false }];
    tracker.note(AGENT, toolEvent("a"));
    await advance(0);
    expect(published.at(-1)).toMatchObject({ done: 1, total: 3 });

    writeFileSync(plan, "- [x] 1\n- [x] 2\n- [x] 3 done\n");
    tracker.note(AGENT, toolEvent("b"));
    tracker.take("child");
    await advance(WORK_PULSE_INTERVAL_MS);
    expect(published.at(-1)).toMatchObject({ done: 3, total: 3 });
  });

  test("without a plan file the task list gives the steps", async () => {
    tasks = [
      { text: "a", completed: true },
      { text: "b", completed: false },
    ];
    tracker.note(AGENT, toolEvent("a"));
    await advance(0);
    expect(published.at(-1)).toMatchObject({ done: 1, total: 2 });

    tracker.note(AGENT, {
      type: "timeline",
      provider: "pi",
      item: { type: "todo", items: tasks.map(({ text }) => ({ text, completed: true })) },
    });
    await advance(WORK_PULSE_INTERVAL_MS);
    expect(published.at(-1)).toMatchObject({ done: 2, total: 2 });
  });

  test("a closed agent sends nothing more and keeps its last pulse until forgotten", async () => {
    tracker.note(AGENT, toolEvent("a"));
    tracker.pause("child");
    await advance(WORK_PULSE_INTERVAL_MS);
    expect(published).toEqual([]);
    expect(tracker.get("child")).toEqual({ at: START, text: "bash a" });
    tracker.forget("child");
    expect(tracker.get("child")).toBeUndefined();
  });
});
