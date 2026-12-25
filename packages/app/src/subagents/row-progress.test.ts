import { describe, expect, it } from "vitest";
import type { AgentBackgroundWaitItemPayload } from "@getpaseo/protocol/messages";
import type { PaseoSubagentRow, SubagentRow } from "./select";
import {
  countStillSubagents,
  deriveSubagentRowProgress,
  hasSubagentProgress,
  subagentMarkGlyph,
  subagentMarkWord,
  type SubagentProgressFacts,
} from "./row-progress";
import {
  buildTrackHeader,
  formatTrackHeaderText,
  summarizeSubagentTrack,
} from "./track-presentation";

const NOW = Date.UTC(2026, 11, 23, 9, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ago = (ms: number) => NOW - ms;

function row(overrides: Partial<PaseoSubagentRow> = {}): PaseoSubagentRow {
  return {
    kind: "paseo",
    id: "child",
    provider: "pi",
    title: "implement: refunds",
    description: null,
    subtitle: null,
    status: "running",
    requiresAttention: false,
    createdAt: new Date(ago(29 * MINUTE)),
    ...overrides,
  };
}

function item(
  overrides: Partial<AgentBackgroundWaitItemPayload> = {},
): AgentBackgroundWaitItemPayload {
  return {
    id: "w",
    label: "phone screen off",
    startedAt: ago(20 * MINUTE),
    changedAt: ago(8 * SECOND),
    activeAt: ago(8 * SECOND),
    ...overrides,
  };
}

function derive(
  subagent: SubagentRow,
  facts?: SubagentProgressFacts,
  context: { hostConnected?: boolean; leadIdleSince?: number | null } = {},
) {
  return deriveSubagentRowProgress({
    row: subagent,
    facts,
    hostConnected: context.hostConnected ?? true,
    leadIdleSince: context.leadIdleSince ?? null,
    now: NOW,
  });
}

function waiting(waitItem: AgentBackgroundWaitItemPayload, pending = 1) {
  const backgroundWaits = {
    pending,
    labels: [waitItem.label],
    items: [waitItem],
    observedAt: ago(SECOND),
  };
  return derive(row({ status: "idle", backgroundWaits }), {
    backgroundWaits,
    workPulse: { at: ago(40 * MINUTE), text: "wait_for", done: 5, total: 6 },
  });
}

describe("a running subagent", () => {
  it("shows its steps and its last tool call", () => {
    const workPulse = { at: ago(20 * SECOND), text: "browser_screenshot", done: 6, total: 8 };
    expect(derive(row(), { workPulse })).toEqual({
      mark: "running",
      count: "6/8",
      detail: "20s ago · browser_screenshot",
      detailTone: "muted",
    });
  });

  it("is quiet from 10 min without an event", () => {
    const pulse = (ms: number) => derive(row(), { workPulse: { at: ago(ms), text: "bash" } });
    expect(pulse(10 * MINUTE - 1)).toMatchObject({ mark: "running", detail: "9min ago · bash" });
    const quiet = pulse(10 * MINUTE);
    expect(quiet).toMatchObject({
      mark: "quiet",
      detail: "no change for 10min · bash",
      detailTone: "warning",
    });
    expect([subagentMarkGlyph(quiet.mark), subagentMarkWord(quiet.mark)]).toEqual(["!", "Running"]);
  });

  it("names one long command and its time instead of calling it unchanged", () => {
    const text = "bash npm run typecheck";
    const pulse = { at: ago(12 * MINUTE), text, runningSince: ago(13 * MINUTE) };
    const long = derive(row(), { workPulse: pulse });
    expect(long).toMatchObject({
      mark: "silent",
      detail: "on this for 13min · bash npm run typecheck",
      detailTone: "muted",
    });
    expect([subagentMarkGlyph(long.mark), subagentMarkWord(long.mark)]).toEqual(["-", "Running"]);
    expect(derive(row(), { workPulse: { ...pulse, at: ago(9 * MINUTE) } }).detail).toBe(
      "9min ago · bash npm run typecheck",
    );
  });

  it("is not checked while the host is disconnected", () => {
    const facts = { workPulse: { at: ago(2 * MINUTE), text: "bash" } };
    expect(derive(row(), facts, { hostConnected: false })).toMatchObject({
      mark: "unchecked",
      detail: "not checked · last seen 2min ago",
    });
  });

  it("shows no detail while it waits on the user", () => {
    expect(
      derive(row({ needsInput: true }), { workPulse: { at: ago(30 * MINUTE), done: 1, total: 3 } }),
    ).toEqual({ mark: "waiting", count: "1/3", detail: null, detailTone: "muted" });
  });

  it("is today's plain row on an older host", () => {
    const plain = { mark: "running", count: null, detail: null, detailTone: "muted" };
    expect(derive(row())).toEqual(plain);
    const backgroundWaits = { pending: 1, labels: ["build"] };
    expect(derive(row({ status: "idle", backgroundWaits }), { backgroundWaits })).toEqual(plain);
    expect(hasSubagentProgress({ backgroundWaits })).toBe(false);
  });
});

describe("a subagent that waits in the background", () => {
  it("shows its wait's state and label, not the age of its last tool call", () => {
    expect(waiting(item())).toEqual({
      mark: "running",
      count: "5/6",
      detail: "8s ago · phone screen off",
      detailTone: "muted",
    });
  });

  it.each([
    [item({ endsAt: NOW + 10 * MINUTE }), "running", "ends in 10min · phone screen off"],
    [
      item({ changedAt: ago(4 * MINUTE), outputAt: ago(4 * MINUTE), activeAt: ago(SECOND) }),
      "running",
      "last output 4min ago · phone screen off",
    ],
    [
      item({ changedAt: ago(12 * MINUTE), activeAt: ago(12 * MINUTE) }),
      "quiet",
      "no change for 12min · phone screen off",
    ],
    [
      item({ changedAt: ago(6 * MINUTE), outputAt: ago(SECOND) }),
      "same",
      "same output for 6min · phone screen off",
    ],
  ])("follows the wait's own thresholds", (waitItem, mark, detail) => {
    expect(waiting(waitItem)).toMatchObject({ mark, detail });
  });

  it("counts its other waits", () => {
    expect(waiting(item(), 3).detail).toBe("8s ago · phone screen off +2");
  });

  it("shows the wait that will still wake it after a turn that failed", () => {
    const backgroundWaits = { pending: 1, labels: ["push"], items: [item()], observedAt: NOW };
    expect(derive(row({ status: "error", backgroundWaits }), { backgroundWaits })).toMatchObject({
      mark: "error",
      detail: "8s ago · phone screen off",
      detailTone: "muted",
    });
  });

  it("does not read as done when its wait died", () => {
    const lost = [{ label: "deploy", at: ago(MINUTE), cause: "reload" }];
    const backgroundWaits = { pending: 0, labels: [], lost };
    const died = derive(row({ status: "idle", backgroundWaits }), { backgroundWaits });
    expect(died).toMatchObject({
      mark: "lost",
      detail: "session reloaded · deploy",
      detailTone: "destructive",
    });
    expect([subagentMarkGlyph(died.mark), subagentMarkWord(died.mark)]).toEqual(["✘", "Lost"]);
    expect(derive(row({ status: "error" }), { backgroundWaits })).toMatchObject({
      mark: "error",
      detail: "lost · session reloaded · deploy",
    });
  });
});

describe("a finished subagent", () => {
  const finished = (endedMsAgo: number, leadIdleMsAgo: number | null) =>
    derive(row({ status: "idle", endedAt: new Date(ago(endedMsAgo)) }), undefined, {
      leadIdleSince: leadIdleMsAgo === null ? null : ago(leadIdleMsAgo),
    }).detail;

  it("says when the idle lead has not picked it up", () => {
    expect(finished(10 * MINUTE, 40 * MINUTE)).toBe(
      "finished 10min ago · lead has not picked it up",
    );
  });

  it.each([
    ["the lead works or still waits", 10 * MINUTE, null],
    ["the lead acted after the end", 10 * MINUTE, 5 * MINUTE],
    ["the lead's last activity is under 2 min before the end", 10 * MINUTE, 12 * MINUTE - 1],
    ["it ended under 2 min ago", 2 * MINUTE - 1, 40 * MINUTE],
  ])("stays silent when %s", (_name, endedMsAgo, leadIdleMsAgo) => {
    expect(finished(endedMsAgo, leadIdleMsAgo)).toBeNull();
  });

  it("speaks up exactly at both 2 min borders", () => {
    expect(finished(2 * MINUTE, 4 * MINUTE)).toBe("finished 2min ago · lead has not picked it up");
  });
});

describe("track header with progress", () => {
  const header = (rows: SubagentRow[], pulses: Record<string, number>, hostConnected = true) => {
    const factsById = new Map(
      Object.entries(pulses).map(([id, ms]) => [id, { workPulse: { at: ago(ms) } }]),
    );
    const still = countStillSubagents({ rows, factsById, hostConnected, now: NOW });
    return buildTrackHeader(summarizeSubagentTrack(rows), "2min 13s", still);
  };
  const rows = [row({ id: "a" }), row({ id: "b" }), row({ id: "c", status: "idle" })];

  it("counts the quiet rows in the warning tone and leaves the rest as it is", () => {
    const segments = header(rows, { a: 12 * MINUTE, b: SECOND });
    expect(segments).toEqual([
      { text: "[⠿]", tone: "spinner" },
      { text: " Running 2/3", tone: "strong" },
      { text: "  2min 13s", tone: "muted" },
      { text: " · 1 quiet", tone: "warning" },
    ]);
  });

  it("stops the spinner when no running row moves", () => {
    const quiet = header(rows, { a: 12 * MINUTE, b: 12 * MINUTE });
    expect(quiet[0]).toEqual({ text: "[!]", tone: "warning", isMark: true });
    expect(formatTrackHeaderText(quiet)).toBe("Running 2/3  2min 13s · 2 quiet");
    expect(header(rows, { a: SECOND, b: SECOND }, false)[0]).toEqual({
      text: "[-]",
      tone: "muted",
      isMark: true,
    });
  });

  const headerOf = (track: SubagentRow[], facts: Record<string, SubagentProgressFacts>) => {
    const factsById = new Map(Object.entries(facts));
    const still = countStillSubagents({ rows: track, factsById, hostConnected: true, now: NOW });
    return buildTrackHeader(summarizeSubagentTrack(track), null, still);
  };
  const waits = (overrides: Partial<AgentBackgroundWaitItemPayload>) => ({
    pending: 1,
    labels: ["w"],
    items: [item(overrides)],
    observedAt: NOW,
  });

  it("warns about a row whose output only repeats", () => {
    const backgroundWaits = waits({ changedAt: ago(6 * MINUTE), outputAt: ago(SECOND) });
    const segments = headerOf([row({ id: "a", status: "idle", backgroundWaits })], {
      a: { backgroundWaits },
    });
    expect(segments[0]).toMatchObject({ text: "[!]", tone: "warning" });
    expect(formatTrackHeaderText(segments)).toBe("Running 1/1 · 1 repeating");
  });

  it("does not spin over one long command, and does not warn about it either", () => {
    const workPulse = { at: ago(12 * MINUTE), text: "bash", runningSince: ago(12 * MINUTE) };
    const segments = headerOf([row({ id: "a" })], { a: { workPulse } });
    expect(segments[0]).toMatchObject({ text: "[-]" });
    expect(formatTrackHeaderText(segments)).toBe("Running 1/1");
  });

  it("does not call a row done whose wait died, and stops the spinner over a running one", () => {
    const lost = [{ label: "deploy", at: ago(MINUTE), cause: "reload" }];
    const died = { pending: 0, labels: [], lost };
    const ended = row({ id: "a", status: "idle", backgroundWaits: died });
    expect(
      formatTrackHeaderText(
        headerOf([ended, row({ id: "b", status: "idle" })], { a: { backgroundWaits: died } }),
      ),
    ).toBe("[+] 2 subagents · 1 lost · 1 done");

    const both = { ...waits({}), lost };
    const running = headerOf([row({ id: "a", status: "idle", backgroundWaits: both })], {
      a: { backgroundWaits: both },
    });
    expect(running[0]).toMatchObject({ text: "[!]" });
    expect(formatTrackHeaderText(running)).toBe("Running 1/1 · 1 lost");
  });

  it("keeps today's header without progress", () => {
    expect(header(rows, {}, false).map((segment) => segment.tone)).toEqual([
      "spinner",
      "strong",
      "muted",
    ]);
  });
});
