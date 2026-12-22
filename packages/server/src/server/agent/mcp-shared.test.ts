import { describe, expect, it } from "vitest";
import {
  formatScheduleListing,
  parseDurationString,
  selectSchedulesForListing,
} from "./mcp-shared.js";

describe("parseDurationString", () => {
  it("accepts a day unit", () => {
    expect(parseDurationString("2d")).toBe(172_800_000);
    expect(parseDurationString("3d")).toBe(259_200_000);
    expect(parseDurationString("1d12h")).toBe(129_600_000);
    expect(parseDurationString(" 1d ")).toBe(86_400_000);
  });

  it("keeps every form it accepted before the day unit", () => {
    expect(parseDurationString("30")).toBe(30_000);
    expect(parseDurationString("30s")).toBe(30_000);
    expect(parseDurationString("5m")).toBe(300_000);
    expect(parseDurationString("1h")).toBe(3_600_000);
    expect(parseDurationString("2h30m")).toBe(9_000_000);
    expect(parseDurationString("48h")).toBe(parseDurationString("2d"));
    // The scan still accepts any string with a match and ignores the rest (unchanged on purpose).
    expect(parseDurationString("about 5m please")).toBe(300_000);
    expect(parseDurationString("5mx")).toBe(300_000);
  });

  it("still rejects strings with no unit match and names the day unit in its examples", () => {
    for (const input of ["", "abc", "d", "5w", "-"]) {
      expect(() => parseDurationString(input)).toThrow(
        `Invalid duration format: ${input}. Use formats like: 5m, 30s, 1h, 2h30m, 2d, 1d12h`,
      );
    }
  });
});

describe("schedule listing (delta 167)", () => {
  function schedule(
    id: string,
    status: "active" | "paused" | "completed",
    nextRunAt: string | null,
  ) {
    return {
      id,
      name: `name ${id}`,
      prompt: "p".repeat(400),
      cadence: { type: "cron" as const, expression: "0 9 * * *", timezone: "Asia/Seoul" },
      target: {
        type: "new-agent" as const,
        config: { provider: "pi", cwd: "/tmp", model: "pi-claude/claude-opus-5-5" },
      },
      status,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      nextRunAt,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    };
  }
  const all = [
    schedule("done", "completed", null),
    schedule("later", "active", "2026-02-02T00:00:00.000Z"),
    schedule("held", "paused", null),
    schedule("soon", "active", "2026-02-01T00:00:00.000Z"),
  ];

  it("lists only schedules that can still run, soonest first, with short prompts", () => {
    const listed = selectSchedulesForListing(all, { status: "open", includePrompt: false });
    expect(listed.map((item) => item.id)).toEqual(["soon", "later", "held"]);
    expect(listed[0].prompt).toBe(`${"p".repeat(160)}…`);
    expect(all[3].prompt).toHaveLength(400);
  });

  it("returns finished schedules and whole prompts when asked", () => {
    expect(
      selectSchedulesForListing(all, { status: "completed", includePrompt: true }).map((item) => [
        item.id,
        item.prompt.length,
      ]),
    ).toEqual([["done", 400]]);
    expect(selectSchedulesForListing(all, { status: "all", includePrompt: false })).toHaveLength(4);
  });

  it("prints one line per schedule, with its folder and without its prompt", () => {
    const listed = selectSchedulesForListing(all, { status: "open", includePrompt: false });
    expect(formatScheduleListing(listed, { includePrompt: false }).split("\n")).toEqual([
      "3 schedule(s)",
      "soon | active | 0 9 * * * Asia/Seoul | next 2026-02-01T00:00:00.000Z | pi-claude/claude-opus-5-5 | /tmp | name soon",
      "later | active | 0 9 * * * Asia/Seoul | next 2026-02-02T00:00:00.000Z | pi-claude/claude-opus-5-5 | /tmp | name later",
      "held | paused | 0 9 * * * Asia/Seoul | next - | pi-claude/claude-opus-5-5 | /tmp | name held",
    ]);
    expect(formatScheduleListing([], { includePrompt: false })).toBe("No schedules.");
  });

  it("adds effort, finished runs, the last run, and the expiry when they are set", () => {
    const run = {
      id: "run",
      scheduledFor: "2026-01-31T00:00:00.000Z",
      startedAt: "2026-01-31T00:00:00.000Z",
      endedAt: null,
      agentId: null,
      output: null,
      error: null,
    };
    const base = schedule("bounded", "active", "2026-02-01T00:00:00.000Z");
    const bounded = {
      ...base,
      target: {
        type: "new-agent" as const,
        config: { ...base.target.config, thinkingOptionId: "high" },
      },
      lastRunAt: "2026-01-31T00:00:00.000Z",
      expiresAt: "2026-03-01T00:00:00.000Z",
      maxRuns: 3,
      runs: [
        { ...run, status: "succeeded" as const },
        { ...run, status: "running" as const },
      ],
    };

    expect(formatScheduleListing([bounded], { includePrompt: false }).split("\n")[1]).toBe(
      "bounded | active | 0 9 * * * Asia/Seoul | next 2026-02-01T00:00:00.000Z | pi-claude/claude-opus-5-5 high | /tmp | name bounded | runs 1/3 | last 2026-01-31T00:00:00.000Z | expires 2026-03-01T00:00:00.000Z",
    );
  });

  it("prints whole prompts indented under their lines, and a dash for a missing folder", () => {
    const first = {
      ...schedule("first", "active", "2026-02-01T00:00:00.000Z"),
      prompt: "Check the build.\n\n- read the log\n  then report",
    };
    const heartbeat = {
      ...schedule("beat", "active", "2026-02-02T00:00:00.000Z"),
      prompt: "q".repeat(400),
      target: { type: "agent" as const, agentId: "2935ce32-e9e3-4b66-92f1-84c4bae99f1d" },
    };

    expect(formatScheduleListing([first, heartbeat], { includePrompt: true }).split("\n")).toEqual([
      "2 schedule(s)",
      "first | active | 0 9 * * * Asia/Seoul | next 2026-02-01T00:00:00.000Z | pi-claude/claude-opus-5-5 | /tmp | name first",
      "    Check the build.",
      "",
      "    - read the log",
      "      then report",
      "beat | active | 0 9 * * * Asia/Seoul | next 2026-02-02T00:00:00.000Z | - | - | name beat",
      `    ${"q".repeat(400)}`,
    ]);
  });
});
