import { describe, expect, test } from "vitest";
import type { AssistantMessageItem, StreamItem } from "@/types/stream";
import {
  collapseCompletedWork,
  collapseCompletedWorkStream,
  formatWorkActivity,
  summarizeWorkActivity,
} from "./collapsed-work";

let sequence = 0;
function nextBase(kind: StreamItem["kind"], id?: string) {
  sequence += 1;
  return {
    kind,
    id: id ?? `${kind}_${sequence}`,
    timestamp: new Date(1_700_000_000_000 + sequence * 1000),
  };
}

function item(kind: StreamItem["kind"], id?: string): StreamItem {
  const base = nextBase(kind, id);
  switch (kind) {
    case "user_message":
      return { ...base, kind, text: "prompt" };
    case "assistant_message":
      return { ...base, kind, text: "answer" };
    case "thought":
      return { ...base, kind, text: "thinking", status: "ready" };
    case "tool_call":
      return {
        ...base,
        kind,
        payload: {
          source: "agent",
          data: {
            provider: "codex",
            callId: base.id,
            name: "shell",
            status: "completed",
            error: null,
            detail: { type: "unknown", input: null, output: null },
          },
        },
      };
    case "todo_list":
      return {
        ...base,
        kind,
        provider: "codex",
        items: [{ text: "task", completed: true }],
        activity: { type: "created", count: 1 },
      };
    case "activity_log":
      return { ...base, kind, activityType: "info", message: "activity" };
    case "compaction":
      return { ...base, kind, status: "completed" };
  }
}

function assistant(
  id: string,
  overrides: Partial<Omit<AssistantMessageItem, "kind" | "id" | "timestamp">> = {},
): AssistantMessageItem {
  return { ...(item("assistant_message", id) as AssistantMessageItem), ...overrides };
}

function withToolStatus(status: "running" | "completed" | "failed" | "canceled") {
  const tool = item("tool_call");
  if (tool.kind !== "tool_call" || tool.payload.source !== "agent") throw new Error("invalid tool");
  return { ...tool, payload: { ...tool.payload, data: { ...tool.payload.data, status } } };
}

const NONE: ReadonlySet<string> = new Set();

interface DisclosureCase {
  grouping: "block-group" | "adjacent";
  finalBlockCount: number;
  intermediateCount: number;
  workKind: "thought" | "tool_call" | "todo_list" | "activity_log" | "compaction";
}

function createDisclosureCases(): DisclosureCase[] {
  const cases: DisclosureCase[] = [];
  const workKinds = ["thought", "tool_call", "todo_list", "activity_log", "compaction"] as const;
  for (const grouping of ["block-group", "adjacent"] as const) {
    for (const finalBlockCount of [1, 2, 3]) {
      for (const intermediateCount of [0, 1, 2]) {
        for (const workKind of workKinds) {
          cases.push({ grouping, finalBlockCount, intermediateCount, workKind });
        }
      }
    }
  }
  return cases;
}

describe("collapseCompletedWork", () => {
  test("shows each user prompt and final answer while folding completed details", () => {
    const items = [
      item("user_message"),
      item("thought"),
      item("tool_call"),
      assistant("a1"),
      item("user_message"),
      item("todo_list"),
      assistant("a2"),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.kind)).toEqual([
      "user_message",
      "assistant_message",
      "user_message",
      "assistant_message",
    ]);
    expect(result.workCountByTurnKey.get("a1")).toBe(2);
    expect(result.workCountByTurnKey.get("a2")).toBe(1);
    expect(result.workActivityByTurnKey.get("a1")).toEqual({
      edits: 0,
      reads: 0,
      commands: 0,
      searches: 0,
      other: 1,
    });
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([
      ["a1", "a1"],
      ["a2", "a2"],
    ]);
  });

  test("a system prompt row starts its own independently foldable turn", () => {
    const systemPrompt: StreamItem = {
      ...nextBase("user_message", "system-prompt"),
      kind: "user_message",
      text: "<paseo-system>\nAgent a (Implement) finished.\n</paseo-system>",
      origin: "system",
    };
    const items = [
      item("user_message"),
      item("tool_call"),
      assistant("a1"),
      systemPrompt,
      item("thought"),
      item("tool_call"),
      assistant("a2"),
    ];

    const folded = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(folded.items.map((entry) => entry.id)).toEqual([
      items[0]!.id,
      "a1",
      "system-prompt",
      "a2",
    ]);
    expect(folded.workCountByTurnKey.get("a1")).toBe(1);
    expect(folded.workCountByTurnKey.get("a2")).toBe(2);

    const firstExpanded = collapseCompletedWork({
      items,
      expandedTurnKeys: new Set(["a1"]),
      keepLastTurnExpanded: false,
    });
    expect(firstExpanded.items.map((entry) => entry.id)).toEqual([
      items[0]!.id,
      items[1]!.id,
      "a1",
      "system-prompt",
      "a2",
    ]);
  });

  test("a wait_for wake row folds into the turn it reports back to", () => {
    const wake: StreamItem = {
      ...nextBase("user_message", "wait-wake"),
      kind: "user_message",
      text: "<paseo-system>\nwait_for: command w_1a2b3c exited pending=0\nWait event(web build): exited with code 0\n</paseo-system>",
      origin: "system",
    };
    const user = item("user_message");
    const registered = assistant("registered");
    const waitCall = item("tool_call");
    const afterWake = item("tool_call");
    const final = assistant("final");
    const items = [user, registered, waitCall, wake, afterWake, final];

    const folded = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(folded.items).toEqual([user, final]);
    expect(folded.workCountByTurnKey.get("final")).toBe(4);
    expect(folded.summaryTurnKeyByAssistantId.get("final")).toBe("final");

    const expanded = collapseCompletedWork({
      items,
      expandedTurnKeys: new Set(["final"]),
      keepLastTurnExpanded: false,
    });
    expect(expanded.items).toBe(items);
  });

  test("a wake row folds behind one summary even when both replies are final answers", () => {
    const wake: StreamItem = {
      ...nextBase("user_message", "wait-wake"),
      kind: "user_message",
      text: "<paseo-system>\nwait_for: file w_f fired pending=0\nWait event(report): file created: /tmp/r.json\n</paseo-system>",
      origin: "system",
    };
    const user = item("user_message");
    const waitCall = item("tool_call");
    const waiting = assistant("waiting", { messageId: "m-waiting", phase: "final_answer" });
    const read = item("tool_call");
    const done = assistant("done", { messageId: "m-done", phase: "final_answer" });
    const items = [user, waitCall, waiting, wake, read, done];

    const folded = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(folded.items).toEqual([user, waiting, done]);
    expect(folded.workCountByTurnKey.size).toBe(1);
    expect(folded.workCountByTurnKey.get("m-done")).toBe(3);
    expect(folded.summaryTurnKeyByAssistantId.get("waiting")).toBe("m-done");
  });

  test("a wait-noted reply to a late wake never renders and never ends the turn", () => {
    const wake: StreamItem = {
      ...nextBase("user_message", "late-wake"),
      kind: "user_message",
      text: "<paseo-system>\nwait_for: command w_9 exited pending=0\nWait event(deploy): exited with code 0\n</paseo-system>",
      origin: "system",
    };
    const user = item("user_message");
    const work = item("tool_call");
    const report = assistant("report", { text: "Deployed and verified." });
    const noted = assistant("noted", { text: " `[wait noted]`.\n" });
    const result = collapseCompletedWorkStream({
      tail: [user, work, report, wake, noted],
      head: [],
      expandedTurnKeys: NONE,
      isTurnActive: false,
    });
    expect(result.tail).toEqual([user, report, wake]);
    expect(result.summaryTurnKeyByAssistantId.get("report")).toBe("report");

    const streaming = collapseCompletedWorkStream({
      tail: [user, work, report],
      head: [wake, noted],
      expandedTurnKeys: NONE,
      isTurnActive: true,
    });
    expect(streaming.head).toEqual([wake]);
  });

  test("an answer that only mentions the wait-noted token stays visible", () => {
    const user = item("user_message");
    const answer = assistant("answer", { text: "I replied [wait noted] to the deploy wake." });
    const result = collapseCompletedWorkStream({
      tail: [user, answer],
      head: [],
      expandedTurnKeys: NONE,
      isTurnActive: false,
    });
    expect(result.tail).toEqual([user, answer]);
  });

  test("a wake row stays visible while its turn is still running", () => {
    const wake: StreamItem = {
      ...nextBase("user_message", "wait-wake"),
      kind: "user_message",
      text: "<paseo-system>\nwait_for: command w_1 fired pending=1\nWait event(logs): ERROR\n</paseo-system>",
      origin: "system",
    };
    const items = [item("user_message"), item("tool_call"), assistant("waiting"), wake];

    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: true,
    });
    expect(result.items).toBe(items);
  });

  test("keeps the trailing turn fully visible and unsummarized while active", () => {
    const items = [
      item("user_message"),
      item("tool_call"),
      assistant("a1"),
      item("user_message"),
      item("tool_call"),
      assistant("a2"),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: true,
    });
    expect(result.items.map((entry) => entry.kind)).toEqual([
      "user_message",
      "assistant_message",
      "user_message",
      "tool_call",
      "assistant_message",
    ]);
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([["a1", "a1"]]);
    expect(result.workCountByTurnKey.has("a2")).toBe(false);
  });

  test("keeps turns without an assistant message untouched", () => {
    const items = [item("user_message"), item("tool_call"), item("thought")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
    expect(result.workCountByTurnKey.size).toBe(0);
  });

  test("expansion restores the exact original item objects and order", () => {
    const items = [
      item("user_message"),
      assistant("planning"),
      item("tool_call"),
      item("thought"),
      assistant("final"),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: new Set(["final"]),
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
    expect(result.items).toEqual(items);
    expect(result.workCountByTurnKey.get("final")).toBe(3);
  });

  test("does not auto-fold a leading partial page without its user boundary", () => {
    const items = [
      item("tool_call"),
      assistant("a0"),
      item("user_message"),
      item("thought"),
      assistant("a1"),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "a0", items[2]!.id, "a1"]);
    expect(result.workCountByTurnKey.has("a0")).toBe(false);
    expect(result.workCountByTurnKey.get("a1")).toBe(1);
  });

  test("folds completed compaction into work history", () => {
    const items = [item("user_message"), item("compaction"), item("tool_call"), assistant("a1")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.kind)).toEqual(["user_message", "assistant_message"]);
    expect(result.workCountByTurnKey.get("a1")).toBe(2);
  });

  test("returns the identical array when nothing collapses", () => {
    const items = [item("user_message"), assistant("a1")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
  });

  test("folds intermediate assistant commentary, not just tools", () => {
    const items = [
      item("user_message"),
      assistant("a1", { text: "I will inspect this." }),
      item("tool_call"),
      assistant("a2", { text: "The fix is complete." }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "a2"]);
    expect(result.workCountByTurnKey.get("a2")).toBe(2);
  });

  test("keeps a substantive answer visible when only a short wrap-up ends the turn", () => {
    // Pi derives the phase from stopReason, so an answer written just before one
    // last tool call is untagged and folds, leaving a two-line sign-off as the
    // only thing on screen. The summary row must not hide more of the answer
    // than it shows.
    const answer = "Here is the full analysis. ".repeat(30);
    const items = [
      item("user_message"),
      assistant("long-answer", { text: answer }),
      item("tool_call"),
      assistant("wrap-up", { text: "Saved to memory.", phase: "final_answer" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "long-answer", "wrap-up"]);
    // The turn still folds its work, and its key still names the turn-end message.
    expect(result.workCountByTurnKey.get("wrap-up")).toBe(1);
  });

  test("keeps a substantive answer visible when streaming split it into short blocks", () => {
    // Live streaming promotes each completed markdown block into its own row of
    // one blockGroupId. Every block of this answer is under the substantive
    // threshold on its own; the answer as a whole is not, and it must not fold
    // behind a one-line wrap-up.
    const paragraph = "One paragraph of the real answer. ".repeat(8);
    const items = [
      item("user_message"),
      assistant("answer-0", { text: paragraph, blockGroupId: "answer", blockIndex: 0 }),
      assistant("answer-1", { text: paragraph, blockGroupId: "answer", blockIndex: 1 }),
      assistant("answer-2", { text: paragraph, blockGroupId: "answer", blockIndex: 2 }),
      item("tool_call"),
      assistant("wrap-up", { text: "Saved to the project log.", phase: "final_answer" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([
      items[0]!.id,
      "answer-0",
      "answer-1",
      "answer-2",
      "wrap-up",
    ]);
    expect(result.workCountByTurnKey.get("wrap-up")).toBe(1);
  });

  test("keeps a split answer visible when its rows carry no group id", () => {
    const paragraph = "Another paragraph of the answer. ".repeat(8);
    const items = [
      item("user_message"),
      assistant("part-0", { text: paragraph }),
      assistant("part-1", { text: paragraph }),
      item("tool_call"),
      assistant("wrap-up", { text: "Logged.", phase: "final_answer" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([
      items[0]!.id,
      "part-0",
      "part-1",
      "wrap-up",
    ]);
  });

  test("still folds short narration when the visible answer is the substantial one", () => {
    const items = [
      item("user_message"),
      assistant("narration", { text: "Let me check that file." }),
      item("tool_call"),
      assistant("answer", {
        text: "The config is correct. ".repeat(30),
        phase: "final_answer",
      }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "answer"]);
    expect(result.workCountByTurnKey.get("answer")).toBe(2);
  });

  test("folds a long intermediate message when the visible answer outweighs it", () => {
    const items = [
      item("user_message"),
      assistant("intermediate", { text: "Working through the options. ".repeat(20) }),
      item("tool_call"),
      assistant("answer", {
        text: "Final recommendation with reasoning. ".repeat(40),
        phase: "final_answer",
      }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "answer"]);
  });

  test("puts the work after a long answer in its own row below that answer", () => {
    const answer = "Detailed findings follow. ".repeat(30);
    const items = [
      item("user_message"),
      item("thought"),
      assistant("long-answer", { text: answer }),
      item("tool_call"),
      assistant("wrap-up", { text: "Done.", phase: "final_answer" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    // The thought led to the long answer and stands above it; the tool ran after it and stands
    // above the wrap-up.
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([
      ["long-answer", "long-answer"],
      ["wrap-up", "wrap-up"],
    ]);
    expect(result.workCountByTurnKey.get("long-answer")).toBe(1);
    expect(result.workCountByTurnKey.get("wrap-up")).toBe(1);

    const opened = collapseCompletedWork({
      items,
      expandedTurnKeys: new Set(["wrap-up"]),
      keepLastTurnExpanded: false,
    });
    expect(opened.items).toEqual([items[0], items[2], items[3], items[4]]);
  });

  test("keeps every block of the final logical assistant response visible", () => {
    const messageId = "shared-provider-message";
    const items = [
      item("user_message"),
      assistant("planning", {
        messageId,
        blockGroupId: "planning-group",
        blockIndex: 0,
        text: "Checking first.",
      }),
      item("tool_call"),
      assistant("final-0", {
        messageId,
        blockGroupId: "final-group",
        blockIndex: 0,
        text: "Complete answer paragraph one.",
      }),
      assistant("final-1", {
        messageId,
        blockGroupId: "final-group",
        blockIndex: 1,
        text: "Complete answer paragraph two.",
      }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "final-0", "final-1"]);
    expect(result.workCountByTurnKey.get(messageId)).toBe(2);
    // The summary anchors before the first final block while the stable
    // provider message key survives renderer block promotion.
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([["final-0", messageId]]);
    expect(result.turnKeyByTurnEndAssistantId.get("final-1")).toBe(messageId);
  });

  test("falls back safely for Claude/Grok-style output without block metadata", () => {
    const items = [
      item("user_message"),
      assistant("commentary", { text: "Working on it." }),
      item("tool_call"),
      assistant("final", { text: "Done." }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "final"]);
    expect(result.summaryTurnKeyByAssistantId.get("final")).toBe("final");
  });

  test("keeps adjacent provider-split final rows without grouping metadata", () => {
    const items = [
      item("user_message"),
      assistant("commentary", { text: "I will inspect this." }),
      item("tool_call"),
      assistant("final-a", { messageId: "provider-final-a", text: "First final section." }),
      assistant("final-b", { messageId: "provider-final-b", text: "Second final section." }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });

    expect(result.items.map((entry) => entry.id)).toEqual([items[0]!.id, "final-a", "final-b"]);
    expect(result.workCountByTurnKey.get("provider-final-b")).toBe(2);
    expect(result.summaryTurnKeyByAssistantId.get("final-a")).toBe("provider-final-b");
  });

  test("keeps phase-less completed answers visible across an autonomous extension follow-up", () => {
    const user = item("user_message");
    const extensionNotice = assistant("extension-notice", {
      text: "Content fetched for 1/5 URLs.",
      phase: "commentary",
    });
    const work = item("tool_call");
    const detailedAnswer = assistant("detailed-answer", {
      text: "The full researched conclusion.",
      messageId: "response-detailed",
      turnOutcome: "completed",
    });
    const followUpThought = item("thought");
    const backgroundNotice = assistant("background-notice", {
      text: "The background fetch added nothing new.",
      messageId: "response-background",
      turnOutcome: "completed",
    });
    const items = [user, extensionNotice, work, detailedAnswer, followUpThought, backgroundNotice];

    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });

    expect(result.items).toEqual([user, detailedAnswer, backgroundNotice]);
    expect(result.workCountByTurnKey.get("response-background")).toBe(3);
    expect(result.summaryTurnKeyByAssistantId.get("detailed-answer")).toBe("response-background");
  });

  test("keeps explicit final answers visible across an autonomous extension follow-up", () => {
    const user = item("user_message");
    const work = item("tool_call");
    const detailedAnswer = assistant("detailed-answer", {
      text: "The full researched conclusion.",
      messageId: "response-detailed",
      phase: "final_answer",
    });
    const extensionNotice = assistant("extension-notice", {
      text: "Content fetched for 9/10 URLs.",
      phase: "commentary",
    });
    const followUpThought = item("thought");
    const followUp = assistant("follow-up", {
      text: "The conclusion is unchanged.",
      messageId: "response-follow-up",
      phase: "final_answer",
    });
    const compaction = item("compaction");
    const items = [
      user,
      work,
      detailedAnswer,
      extensionNotice,
      followUpThought,
      followUp,
      compaction,
    ];

    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });

    expect(result.items).toEqual([user, detailedAnswer, followUp, compaction]);
    expect(result.workCountByTurnKey.get("response-follow-up")).toBe(3);
    expect(result.summaryTurnKeyByAssistantId.get("detailed-answer")).toBe("response-follow-up");
  });

  test("keeps the answer before a steering prompt beside it and folds the work", () => {
    const initial = item("user_message");
    const commentary = assistant("commentary", {
      text: "I am checking it.",
      phase: "commentary",
    });
    const work = item("tool_call");
    const steering = {
      ...item("user_message"),
      id: "steering-user",
      steering: true,
    } as StreamItem;
    const finalAnswer = assistant("final", {
      text: "Done.",
      messageId: "final-response",
      phase: "final_answer",
      turnOutcome: "completed",
    });

    const result = collapseCompletedWork({
      items: [initial, commentary, work, steering, finalAnswer],
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });

    expect(result.items).toEqual([initial, commentary, steering, finalAnswer]);
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([["commentary", "commentary"]]);
    expect(result.workCountByTurnKey.get("commentary")).toBe(1);
  });

  test("keeps commentary visible when a provider supplies no final answer", () => {
    const user = item("user_message");
    const work = item("tool_call");
    const commentary = assistant("commentary-only", {
      text: "The extension command completed.",
      phase: "commentary",
    });

    const result = collapseCompletedWork({
      items: [user, work, commentary],
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });

    expect(result.items).toEqual([user, commentary]);
    expect(result.workCountByTurnKey.get("commentary-only")).toBe(1);
  });

  test("preserves manual expansion when canonical hydration changes renderer row ids", () => {
    const stableMessageId = "provider-final-message";
    const liveItems = [
      item("user_message"),
      item("tool_call"),
      assistant("live-final:block:1", {
        messageId: stableMessageId,
        blockGroupId: "live-final",
        blockIndex: 1,
        turnOutcome: "completed",
      }),
    ];
    const firstProjection = collapseCompletedWork({
      items: liveItems,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(firstProjection.workCountByTurnKey.get(stableMessageId)).toBe(1);
    expect(firstProjection.turnKeyByTurnEndAssistantId.get("live-final:block:1")).toBe(
      stableMessageId,
    );

    const canonicalItems = [
      item("user_message"),
      item("tool_call"),
      assistant("canonical-final", {
        messageId: stableMessageId,
        turnOutcome: "completed",
      }),
    ];
    const hydratedProjection = collapseCompletedWork({
      items: canonicalItems,
      expandedTurnKeys: new Set([stableMessageId]),
      keepLastTurnExpanded: false,
    });

    expect(hydratedProjection.items).toBe(canonicalItems);
    expect(hydratedProjection.turnKeyByTurnEndAssistantId.get("canonical-final")).toBe(
      stableMessageId,
    );
  });

  test.each(["failed", "canceled"] as const)("keeps a %s turn fully visible", (turnOutcome) => {
    const items = [
      item("user_message"),
      item("thought"),
      item("tool_call"),
      assistant("a1", { turnOutcome }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
    expect(result.workCountByTurnKey.size).toBe(0);
  });

  test("keeps a failed turn open when a provider appends diagnostics after termination", () => {
    const items = [
      item("user_message"),
      item("thought"),
      assistant("partial", { turnOutcome: "failed" }),
      assistant("diagnostic", { text: "[Error] provider disconnected" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
    expect(result.workCountByTurnKey.size).toBe(0);
  });

  test("leaves error activity visible while folding safe details", () => {
    const error = {
      ...(item("activity_log") as Extract<StreamItem, { kind: "activity_log" }>),
      activityType: "error" as const,
    };
    const items = [item("user_message"), item("thought"), error, assistant("a1")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toEqual([items[0], error, items[3]]);
    expect(result.workCountByTurnKey.get("a1")).toBe(1);
  });

  test.each(["failed", "canceled"] as const)(
    "leaves %s tool results visible while folding safe details",
    (status) => {
      const exceptionalTool = withToolStatus(status);
      const items = [item("user_message"), item("thought"), exceptionalTool, assistant("a1")];
      const result = collapseCompletedWork({
        items,
        expandedTurnKeys: NONE,
        keepLastTurnExpanded: false,
      });
      expect(result.items).toEqual([items[0], exceptionalTool, items[3]]);
      expect(result.workCountByTurnKey.get("a1")).toBe(1);
    },
  );

  test("does not hide intermediate assistant error messages", () => {
    const errorMessage = assistant("error", { text: "[System Error] provider failed" });
    const items = [item("user_message"), errorMessage, item("tool_call"), assistant("a1")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toEqual([items[0], errorMessage, items[3]]);
    expect(result.workCountByTurnKey.get("a1")).toBe(1);
  });

  test.each([
    [
      "loading thought",
      {
        ...(item("thought") as Extract<StreamItem, { kind: "thought" }>),
        status: "loading" as const,
      },
    ],
    ["running tool", withToolStatus("running")],
    [
      "loading compaction",
      {
        ...(item("compaction") as Extract<StreamItem, { kind: "compaction" }>),
        status: "loading" as const,
      },
    ],
  ])("does not fold a partially loaded turn with %s", (_label, partialItem) => {
    const items = [item("user_message"), partialItem as StreamItem, assistant("a1")];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    });
    expect(result.items).toBe(items);
    expect(result.workCountByTurnKey.size).toBe(0);
  });
  test("preserves lossless disclosure invariants across 90 turn shapes", () => {
    const cases = createDisclosureCases();

    for (const [caseIndex, testCase] of cases.entries()) {
      const caseId = caseIndex + 1;
      const user = item("user_message");
      const details: StreamItem[] = [];
      for (let index = 0; index < Math.max(1, testCase.intermediateCount); index += 1) {
        if (index < testCase.intermediateCount) {
          details.push(assistant(`case-${caseId}-intermediate-${index}`));
        }
        details.push(item(testCase.workKind));
      }
      const finalBlocks = Array.from({ length: testCase.finalBlockCount }, (_, index) =>
        assistant(`case-${caseId}-final-${index}`, {
          text: `Final ${index}`,
          messageId:
            testCase.grouping === "block-group"
              ? `case-${caseId}-message`
              : `case-${caseId}-message-${index}`,
          ...(testCase.grouping === "block-group"
            ? { blockGroupId: `case-${caseId}-group`, blockIndex: index }
            : {}),
          ...(index === testCase.finalBlockCount - 1 ? { turnOutcome: "completed" as const } : {}),
        }),
      );
      const items = [user, ...details, ...finalBlocks];
      const collapsed = collapseCompletedWork({
        items,
        expandedTurnKeys: NONE,
        keepLastTurnExpanded: false,
      });
      const turnKey = finalBlocks.at(-1)!.messageId!;

      expect(collapsed.items).toEqual([user, ...finalBlocks]);
      expect(collapsed.items.every((entry) => items.includes(entry))).toBe(true);
      expect(collapsed.workCountByTurnKey.get(turnKey)).toBe(details.length);
      expect(collapsed.summaryTurnKeyByAssistantId.get(finalBlocks[0]!.id)).toBe(turnKey);

      const expanded = collapseCompletedWork({
        items,
        expandedTurnKeys: new Set([turnKey]),
        keepLastTurnExpanded: false,
      });
      expect(expanded.items).toBe(items);
    }

    expect(cases).toHaveLength(90);
  });
});

/** The folded transcript as he reads it: rows and summary rows from top to bottom. */
function readFolded(items: StreamItem[], opened: string[] = [], keepLastTurnExpanded = false) {
  const result = collapseCompletedWork({
    items,
    expandedTurnKeys: new Set(opened),
    keepLastTurnExpanded,
  });
  const describeRow = (key: string | undefined) =>
    key === undefined
      ? []
      : [
          `[${result.workCountByTurnKey.get(key)} in ${result.workDurationMsByTurnKey.get(key)! / 1000}s]`,
        ];
  return result.items.flatMap((entry) =>
    describeRow(result.summaryTurnKeyByAssistantId.get(entry.id)).concat(
      entry.id,
      describeRow(result.summaryTurnKeyBelowItemId.get(entry.id)),
    ),
  );
}

function at(entry: StreamItem, seconds: number): StreamItem {
  return { ...entry, timestamp: new Date(1_700_000_000_000 + seconds * 1000) };
}

function steer(id: string): StreamItem {
  return { ...item("user_message", id), steering: true } as StreamItem;
}

function systemRow(id: string, body: string, steering: boolean): StreamItem {
  return {
    ...item("user_message", id),
    text: `<paseo-system>\n${body}\n</paseo-system>`,
    origin: "system",
    ...(steering ? { steering: true } : {}),
  } as StreamItem;
}

const WAKE_BODY = "wait_for: command w_1 exited pending=0\nWait event(build): exited with code 0";
const AGENT_BODY = "Agent a1 (Implement) finished.";

describe("a turn he sent messages into", () => {
  const steered = [
    at(item("user_message", "prompt"), 0),
    at(item("thought", "think-1"), 10),
    at(assistant("answer-1"), 20),
    at(item("tool_call", "tool-1"), 30),
    at(steer("steer-1"), 40),
    at(item("tool_call", "tool-2"), 50),
    at(assistant("narration"), 60),
    at(item("tool_call", "tool-3"), 70),
    at(assistant("answer-2"), 80),
    at(steer("steer-2"), 90),
    at(item("tool_call", "tool-4"), 100),
    at(assistant("final"), 120),
  ];

  test("folds the work on each message's own side and keeps the last answer beside it", () => {
    expect(readFolded(steered)).toEqual([
      "prompt",
      "[2 in 30s]",
      "answer-1",
      "steer-1",
      "[3 in 40s]",
      "answer-2",
      "steer-2",
      "[1 in 30s]",
      "final",
    ]);
  });

  test("opens the work of one part only, in its original order", () => {
    expect(readFolded(steered, ["answer-2"])).toEqual([
      "prompt",
      "[2 in 30s]",
      "answer-1",
      "steer-1",
      "tool-2",
      "narration",
      "tool-3",
      "[3 in 40s]",
      "answer-2",
      "steer-2",
      "[1 in 30s]",
      "final",
    ]);
  });

  test("folds nothing while the turn runs, whatever was sent into it", () => {
    expect(readFolded(steered, [], true)).toEqual(steered.map((entry) => entry.id));
  });

  test("shows only the work row below a message that got no answer of its own", () => {
    const items = [
      at(item("user_message", "prompt"), 0),
      at(item("tool_call", "tool-1"), 10),
      at(steer("steer-1"), 20),
      at(item("tool_call", "tool-2"), 25),
      at(steer("steer-2"), 30),
      at(item("tool_call", "tool-3"), 40),
      at(assistant("final"), 50),
    ];
    expect(readFolded(items)).toEqual([
      "prompt",
      "[1 in 10s]",
      "steer-1",
      "[1 in 5s]",
      "steer-2",
      "[1 in 20s]",
      "final",
    ]);
    const rowBelowSteer = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    }).summaryTurnKeyBelowItemId.get("steer-1")!;
    expect(readFolded(items, [rowBelowSteer]).slice(2, 5)).toEqual([
      "steer-1",
      "[1 in 5s]",
      "tool-2",
    ]);
  });

  test("puts work done after a long answer below it, before the next message", () => {
    const items = [
      at(item("user_message", "prompt"), 0),
      at(item("thought", "think-1"), 10),
      at(assistant("long", { text: "x".repeat(600) }), 20),
      at(item("tool_call", "tool-1"), 30),
      at(steer("steer-1"), 40),
      at(item("tool_call", "tool-2"), 45),
      at(assistant("final"), 50),
    ];
    expect(readFolded(items)).toEqual([
      "prompt",
      "[1 in 20s]",
      "long",
      "[1 in 10s]",
      "steer-1",
      "[1 in 10s]",
      "final",
    ]);
  });

  test("weighs a long hidden answer against the answers of its own part only", () => {
    const items = [
      item("user_message", "prompt"),
      assistant("long", { text: "x".repeat(600) }),
      item("tool_call"),
      assistant("short"),
      steer("steer-1"),
      item("tool_call"),
      assistant("longer", { text: "y".repeat(900) }),
    ];
    const shown = collapseCompletedWork({
      items,
      expandedTurnKeys: NONE,
      keepLastTurnExpanded: false,
    }).items.map((entry) => entry.id);
    expect(shown).toEqual(["prompt", "long", "short", "steer-1", "longer"]);
  });

  test("folds wakes and joined notices as work and never splits there", () => {
    const items = [
      at(item("user_message", "prompt"), 0),
      at(item("tool_call", "tool-1"), 10),
      at(systemRow("wake", WAKE_BODY, true), 1000),
      at(systemRow("agent", AGENT_BODY, true), 1010),
      at(item("tool_call", "tool-2"), 1020),
      at(assistant("final"), 1030),
    ];
    expect(readFolded(items)).toEqual(["prompt", "[4 in 1030s]", "final"]);
  });

  test("folds from the first message of a page that begins mid-turn", () => {
    const items = [item("tool_call", "tool-0"), assistant("answer-0"), ...steered.slice(4)];
    expect(readFolded(items)).toEqual([
      "tool-0",
      "answer-0",
      "steer-1",
      "[3 in 40s]",
      "answer-2",
      "steer-2",
      "[1 in 30s]",
      "final",
    ]);
  });

  test("keeps two rows apart when a provider reuses one message id", () => {
    const items = [
      item("user_message", "prompt"),
      item("tool_call"),
      assistant("before", { messageId: "same" }),
      steer("steer-1"),
      item("tool_call"),
      assistant("after", { messageId: "same" }),
    ];
    const result = collapseCompletedWork({
      items,
      expandedTurnKeys: new Set(["same"]),
      keepLastTurnExpanded: false,
    });
    expect([...result.summaryTurnKeyByAssistantId]).toEqual([
      ["before", "same"],
      ["after", "same:2"],
    ]);
    expect(result.items).toEqual(items.toSpliced(4, 1));
  });
});

describe("collapseCompletedWorkStream", () => {
  test("folds a completed turn spanning the tail/head boundary into one summary", () => {
    const user = item("user_message");
    const settledWork = item("tool_call");
    const headWork = item("thought");
    const finalAssistant = assistant("a-final");
    const result = collapseCompletedWorkStream({
      tail: [user, settledWork],
      head: [headWork, finalAssistant],
      expandedTurnKeys: NONE,
      isTurnActive: false,
    });
    expect(result.tail).toEqual([user]);
    expect(result.head).toEqual([finalAssistant]);
    expect(result.workCountByTurnKey.get("a-final")).toBe(2);
    expect(result.summaryTurnKeyByAssistantId.get("a-final")).toBe("a-final");
  });

  test("leaves permission-blocked or streaming head content untouched while active", () => {
    const tail = [item("user_message"), item("tool_call"), assistant("a1")];
    const head = [item("tool_call"), item("thought")];
    const result = collapseCompletedWorkStream({
      tail,
      head,
      expandedTurnKeys: NONE,
      isTurnActive: true,
    });
    expect(result.head).toBe(head);
    expect(result.tail).toBe(tail);
    expect(result.workCountByTurnKey.size).toBe(0);
    expect(result.summaryTurnKeyByAssistantId.size).toBe(0);
  });

  test("collapses an idle head-only completed turn immediately", () => {
    const head = [item("user_message"), item("tool_call"), assistant("a1")];
    const result = collapseCompletedWorkStream({
      tail: [],
      head,
      expandedTurnKeys: NONE,
      isTurnActive: false,
    });
    expect(result.head.map((entry) => entry.kind)).toEqual(["user_message", "assistant_message"]);
    expect(result.workCountByTurnKey.get("a1")).toBe(1);
  });

  test("expanding a spanning turn restores items on both sides without copying", () => {
    const user = item("user_message");
    const settledWork = item("tool_call");
    const headWork = item("thought");
    const finalAssistant = assistant("a-final");
    const result = collapseCompletedWorkStream({
      tail: [user, settledWork],
      head: [headWork, finalAssistant],
      expandedTurnKeys: new Set(["a-final"]),
      isTurnActive: false,
    });
    expect(result.tail).toEqual([user, settledWork]);
    expect(result.head).toEqual([headWork, finalAssistant]);
    expect(result.tail[1]).toBe(settledWork);
    expect(result.head[0]).toBe(headWork);
  });
});

function toolWithDetail(detail: Record<string, unknown>): StreamItem {
  const tool = item("tool_call");
  if (tool.kind !== "tool_call" || tool.payload.source !== "agent") throw new Error("invalid tool");
  return {
    ...tool,
    payload: {
      ...tool.payload,
      data: { ...tool.payload.data, detail: detail as typeof tool.payload.data.detail },
    },
  };
}

describe("summarizeWorkActivity", () => {
  test("counts tool calls by kind and leaves thoughts and todos out", () => {
    const counts = summarizeWorkActivity([
      toolWithDetail({ type: "edit", filePath: "a.ts" }),
      toolWithDetail({ type: "write", filePath: "b.ts" }),
      toolWithDetail({ type: "read", filePath: "a.ts" }),
      toolWithDetail({ type: "shell", command: "npm test" }),
      toolWithDetail({ type: "search", query: "x" }),
      toolWithDetail({ type: "fetch", url: "https://example.com" }),
      item("thought"),
      item("todo_list"),
    ]);
    expect(counts).toEqual({ edits: 2, reads: 1, commands: 1, searches: 2, other: 0 });
    expect(formatWorkActivity(counts)).toEqual([
      "2 edits",
      "1 command",
      "1 file read",
      "2 searches",
    ]);
  });
});
