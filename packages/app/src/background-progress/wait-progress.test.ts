import type {
  AgentBackgroundWaitItemPayload,
  AgentBackgroundWaitsPayload,
} from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import {
  deriveBackgroundWaits,
  deriveWaitRow,
  fitProgressColumn,
  fitWaitLine,
  formatCoarseDuration,
  formatUnobservedWaits,
  formatWaitDetail,
  formatWaitsAccessibleName,
  countMoreWaits,
} from "./wait-progress";

const NOW = Date.UTC(2026, 11, 23, 9, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ago = (ms: number) => NOW - ms;

function item(
  overrides: Partial<AgentBackgroundWaitItemPayload> = {},
): AgentBackgroundWaitItemPayload {
  return {
    id: "w1",
    label: "push check",
    startedAt: ago(30 * MINUTE),
    changedAt: ago(8 * SECOND),
    activeAt: ago(2 * SECOND),
    ...overrides,
  };
}

function read(
  overrides: Partial<Parameters<typeof deriveWaitRow>[0]["item"]>,
  host: { observedAt?: number; hostConnected?: boolean } = {},
): string {
  const row = deriveWaitRow({
    item: { ...item(), ...overrides },
    observedAt: "observedAt" in host ? host.observedAt : ago(2 * SECOND),
    hostConnected: host.hostConnected ?? true,
    now: NOW,
  });
  return `${row.state}: ${formatWaitDetail(row)}`;
}

function waits(overrides: Partial<AgentBackgroundWaitsPayload>): AgentBackgroundWaitsPayload {
  return { pending: 1, labels: ["push check"], observedAt: ago(SECOND), ...overrides };
}

function view(overrides: Partial<AgentBackgroundWaitsPayload>, hostConnected = true) {
  const derived = deriveBackgroundWaits({ waits: waits(overrides), hostConnected, now: NOW });
  if (!derived) throw new Error("expected waits to describe");
  return derived;
}

describe("a wait's state and words", () => {
  const line = "office-typecheck passed in 41s";
  const cases: Array<[string, Partial<AgentBackgroundWaitItemPayload>, string]> = [
    [
      "new output",
      { changedAt: ago(8 * SECOND), outputAt: ago(8 * SECOND), line },
      `moving: 8s ago · ${line}`,
    ],
    [
      "a change under 2 min old stays the news while the CPU works on",
      { changedAt: ago(2 * MINUTE - 1), outputAt: ago(2 * MINUTE - 1), line },
      `moving: 1min ago · ${line}`,
    ],
    [
      "from 2 min on the CPU is the news",
      { changedAt: ago(2 * MINUTE), outputAt: ago(2 * MINUTE), line },
      "working: working · last output 2min ago",
    ],
    [
      "a busy CPU under one old line is working, however long",
      { changedAt: ago(21 * MINUTE), outputAt: ago(21 * MINUTE), line },
      "working: working · last output 21min ago",
    ],
    [
      "nothing at all since the last change, not yet quiet",
      {
        changedAt: ago(4 * MINUTE),
        outputAt: ago(4 * MINUTE),
        activeAt: ago(4 * MINUTE),
        line,
      },
      `moving: 4min ago · ${line}`,
    ],
    [
      "repeats just under 5 min",
      { changedAt: ago(5 * MINUTE - 1), outputAt: ago(10 * SECOND), line: "parse-error" },
      "working: working · last output 10s ago",
    ],
    [
      "repeats from 5 min",
      { changedAt: ago(5 * MINUTE), outputAt: ago(10 * SECOND), line: "parse-error" },
      "same: same output for 5min · parse-error",
    ],
    [
      "repeats inside a stage just under 15 min",
      {
        changedAt: ago(15 * MINUTE - 1),
        outputAt: ago(10 * SECOND),
        stage: "building",
        line: "BUILDING",
      },
      "working: working · last output 10s ago",
    ],
    [
      "repeats inside a stage from 15 min",
      {
        changedAt: ago(15 * MINUTE),
        outputAt: ago(10 * SECOND),
        stage: "building",
        line: "BUILDING",
      },
      "same: same output for 15min · BUILDING",
    ],
    [
      "repeats that stopped while the CPU works on",
      { changedAt: ago(20 * MINUTE), outputAt: ago(6 * MINUTE), line: "parse-error" },
      "working: working · last output 6min ago",
    ],
    [
      "no sign of life just under 5 min",
      { changedAt: ago(20 * MINUTE), outputAt: ago(20 * MINUTE), activeAt: ago(5 * MINUTE - 1) },
      "working: working · last output 20min ago",
    ],
    [
      "no sign of life from 5 min",
      { changedAt: ago(20 * MINUTE), outputAt: ago(20 * MINUTE), activeAt: ago(5 * MINUTE) },
      "quiet: no change for 5min",
    ],
    [
      "no output yet, CPU in use",
      { startedAt: ago(MINUTE), changedAt: ago(MINUTE) },
      "working: working",
    ],
    [
      "no output yet, nothing seen",
      { startedAt: ago(MINUTE), changedAt: ago(MINUTE), activeAt: ago(MINUTE) },
      "working: no output yet",
    ],
    [
      "a file wait never repeats output it does not have",
      { changedAt: ago(30 * MINUTE), stage: "watching file" },
      "working: working",
    ],
    [
      "a timed wait has no sign of life and is not quiet",
      {
        startedAt: ago(10 * MINUTE),
        changedAt: ago(10 * MINUTE),
        activeAt: ago(10 * MINUTE),
        endsAt: NOW + 10 * MINUTE,
      },
      "timer: ends in 10min",
    ],
    [
      "a timed wait at its end",
      { changedAt: ago(20 * MINUTE), activeAt: ago(20 * MINUTE), endsAt: ago(SECOND) },
      "timer: ended 1s ago",
    ],
    [
      "a timed wait that outlived its end by 5 min",
      { changedAt: ago(20 * MINUTE), activeAt: ago(20 * MINUTE), endsAt: ago(5 * MINUTE) },
      "quiet: ended 5min ago",
    ],
    [
      "nothing ever shown and no sign of life for long says so, without an alarm",
      {
        startedAt: ago(9 * MINUTE),
        changedAt: ago(9 * MINUTE),
        activeAt: ago(9 * MINUTE),
      },
      "silent: no output yet",
    ],
  ];
  it.each(cases)("%s", (_name, overrides, expected) => {
    expect(read(overrides)).toBe(expected);
  });

  it("does not alarm about a command that prints into /dev/null", () => {
    const quiet = { changedAt: ago(7 * MINUTE), activeAt: ago(7 * MINUTE), outputDiscarded: true };
    expect(read(quiet)).toBe("silent: no output to check");
    expect(read({ ...quiet, outputAt: ago(7 * MINUTE) })).toBe("silent: no output to check");
    expect(read({ ...quiet, activeAt: ago(SECOND) })).toBe("working: working");
    expect(read({ ...quiet, outputDiscarded: false })).toBe("quiet: no change for 7min");
  });

  it("is not checked once the observer is older than 90 s, or the host is gone", () => {
    expect(read({}, { observedAt: ago(90 * SECOND) })).toBe("moving: 8s ago");
    expect(read({}, { observedAt: ago(90 * SECOND + 1) })).toBe(
      "unchecked: not checked · last seen 1min ago",
    );
    expect(read({}, { observedAt: ago(5 * SECOND), hostConnected: false })).toBe(
      "unchecked: not checked · last seen 5s ago",
    );
    expect(read({ endsAt: NOW + MINUTE }, { observedAt: ago(2 * MINUTE) })).toBe(
      "unchecked: not checked · last seen 2min ago",
    );
  });

  it("never shows a time in the future when the clocks differ", () => {
    const row = deriveWaitRow({
      item: item({ startedAt: NOW + SECOND, changedAt: NOW + SECOND, outputAt: NOW + SECOND }),
      observedAt: NOW + SECOND,
      hostConnected: true,
      now: NOW,
    });
    expect([row.status, row.elapsedMs]).toEqual(["0s ago", 0]);
  });
});

describe("counts and stages", () => {
  it.each([
    [{ done: 4, total: 7 }, "4/7"],
    [{ done: 9, total: 7 }, "7/7"],
    [{ done: 0, total: 7 }, "0/7"],
    [{ done: 4 }, null],
    [{ total: 7 }, null],
  ])("%o reads %s", (progress, expected) => {
    expect(view({ items: [item(progress)] }).rows[0].count).toBe(expected);
  });
});

describe("the waits of one agent", () => {
  const newest = item({ id: "newest", label: "newest" });
  const older = item({ id: "older", label: "older" });
  const same = item({
    id: "same",
    label: "same",
    changedAt: ago(6 * MINUTE),
    outputAt: ago(SECOND),
  });
  const quiet = item({
    id: "quiet",
    label: "quiet",
    changedAt: ago(7 * MINUTE),
    activeAt: ago(7 * MINUTE),
  });
  const lost = { label: "lost", at: ago(8 * MINUTE), cause: "daemon_restart" };
  const labels = (input: Partial<AgentBackgroundWaitsPayload>) =>
    view(input).rows.map((row) => row.label);

  it("leads with lost, then quiet, then same, then the newest", () => {
    expect(labels({ pending: 4, items: [newest, older, same, quiet], lost: [lost] })).toEqual([
      "lost",
      "newest",
      "older",
      "same",
      "quiet",
    ]);
    expect(labels({ pending: 4, items: [newest, older, same, quiet] })[0]).toBe("quiet");
    expect(labels({ pending: 3, items: [newest, older, same] })[0]).toBe("same");
    expect(labels({ pending: 2, items: [newest, older] })).toEqual(["newest", "older"]);
  });

  it("does not let a newer timer hide real work", () => {
    const timer = (id: string) =>
      item({ id, label: id, endsAt: NOW + 20 * MINUTE, changedAt: ago(MINUTE) });
    const items = [timer("sleep"), newest, older];
    expect(labels({ pending: 3, items })).toEqual(["newest", "sleep", "older"]);
    expect(labels({ pending: 3, items, observedAt: ago(2 * MINUTE) })[0]).toBe("newest");
    expect(labels({ pending: 3, items: [timer("sleep"), newest, quiet] })[0]).toBe("quiet");
    expect(labels({ pending: 2, items: [timer("sleep"), timer("older sleep")] })[0]).toBe("sleep");
  });

  it("leads with a wait that reports something before one that only just started", () => {
    const started = (id: string, ms: number) =>
      item({
        id,
        label: id,
        startedAt: ago(ms),
        changedAt: ago(ms),
        activeAt: ago(ms),
        outputAt: undefined,
      });
    const counting = item({ id: "counting", label: "counting", done: 4, total: 7 });
    const printing = item({ id: "printing", label: "printing", outputAt: ago(SECOND) });
    const fresh = started("fresh", SECOND);
    const silent = started("silent", 9 * MINUTE);
    const file = { ...started("file", 9 * MINUTE), stage: "watching file" };
    expect(labels({ pending: 4, items: [fresh, silent, file, counting] })[0]).toBe("counting");
    expect(labels({ pending: 2, items: [fresh, printing] })[0]).toBe("printing");
    expect(labels({ pending: 3, items: [fresh, counting, quiet] })[0]).toBe("quiet");
    expect(labels({ pending: 2, items: [fresh, silent] })[0]).toBe("fresh");
  });

  it("counts the waits the host left out", () => {
    const derived = view({ pending: 11, items: [newest, older] });
    expect([derived.unlistedCount, countMoreWaits(derived)]).toEqual([9, 10]);
  });

  it.each([
    ["daemon_restart", "lost · Daseo restarted"],
    ["reload", "lost · session reloaded"],
    ["pi_exit", "lost · agent process ended"],
    ["a_later_cause", "lost"],
  ])("names the cause %s", (cause, expected) => {
    const derived = view({ pending: 0, items: [], lost: [{ ...lost, cause }] });
    expect(formatWaitDetail(derived.rows[0])).toBe(expected);
  });

  it("describes nothing for an older extension, whose labels read as before", () => {
    const old = { pending: 3, labels: ["web build", "deploy", "log"] };
    expect(deriveBackgroundWaits({ waits: old, hostConnected: true, now: NOW })).toBeNull();
    expect(formatUnobservedWaits(old)).toBe("Waiting in background · web build +2");
    expect(formatUnobservedWaits({ pending: 1, labels: ["web build"] })).toBe(
      "Waiting in background · web build",
    );
    expect(formatUnobservedWaits({ pending: 1, labels: [] })).toBe("Waiting in background");
  });

  it("ignores items left over once nothing is pending", () => {
    expect(
      deriveBackgroundWaits({
        waits: waits({ pending: 0, items: [newest] }),
        hostConnected: true,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("names the control without times or output", () => {
    const derived = view({
      pending: 3,
      items: [item({ done: 4, total: 7, outputAt: ago(8 * SECOND), line: "x" }), older],
    });
    expect(formatWaitsAccessibleName(derived)).toBe(
      "Background work: push check, 4/7, moving, 2 more",
    );
  });
});

describe("formatCoarseDuration", () => {
  it.each([
    [8 * SECOND, "8s"],
    [59_999, "59s"],
    [MINUTE, "1min"],
    [7 * MINUTE + 59 * SECOND, "7min"],
    [62 * MINUTE, "1h 02min"],
    [-1, "0s"],
  ])("%i ms reads %s", (ms, expected) => {
    expect(formatCoarseDuration(ms)).toBe(expected);
  });
});

describe("fitWaitLine", () => {
  const working = view({
    items: [
      item({ label: "과거 자료 채우기", changedAt: ago(4 * MINUTE), outputAt: ago(4 * MINUTE) }),
    ],
  }).rows[0];
  const fit = (width: number, row = working) =>
    fitWaitLine({ width, fontSize: 13, row, moreCount: 2 });

  it("drops the elapsed time first, then the state's note", () => {
    expect(fit(1000)).toEqual({ elapsed: true, note: true });
    expect(fit(400)).toEqual({ elapsed: false, note: true });
    expect(fit(250)).toEqual({ elapsed: false, note: false });
    // The phone's width: the note would cut the name.
    expect(fit(358)).toEqual({ elapsed: false, note: false });
  });

  it("shows the elapsed time as soon as it fits beside the count of other waits", () => {
    const row = view({
      items: [item({ label: "web build check", done: 4, total: 7, outputAt: ago(8 * SECOND) })],
    }).rows[0];
    expect(fit(332, row)).toEqual({ elapsed: true, note: true });
    expect(fit(290, row)).toEqual({ elapsed: false, note: true });
  });

  it("keeps a short state's elapsed time on the narrowest phone", () => {
    const moving = view({ items: [item({ label: "푸시", done: 4, total: 7 })] }).rows[0];
    expect(fit(312, moving)).toEqual({ elapsed: true, note: true });
  });
});

describe("fitProgressColumn", () => {
  const column = (width: number, ...items: Array<Partial<AgentBackgroundWaitItemPayload>>) =>
    fitProgressColumn({
      width,
      fontSize: 13,
      rows: view({ pending: items.length, items: items.map(item) }).rows,
    });

  it("is as wide as the longest stage, within its limits", () => {
    expect(column(836, { done: 4, total: 7 })).toBe(92);
    expect(column(836, { done: 4, total: 7 }, { stage: "no deployment yet" })).toBe(133);
    expect(column(1392, { stage: "x".repeat(80) })).toBe(240);
    expect(column(600, { stage: "x".repeat(80) })).toBe(180);
  });
});
