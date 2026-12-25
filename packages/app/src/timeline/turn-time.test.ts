import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { deriveStreamTurnTiming } from "./turn-time";
import type { StreamItem } from "@/types/stream";

function user(id: string, timestamp: Date): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp,
  };
}

function assistant(id: string, timestamp: Date): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp,
  };
}

describe("deriveStreamTurnTiming", () => {
  it("starts elapsed time from the submitted prompt", () => {
    const submittedAt = new Date("2026-05-15T00:00:00.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: submittedAt,
      tail: [],
      head: [user("submitted", submittedAt)],
    });

    assert.equal(timing.runningStartedAt, submittedAt);
  });

  it("uses the last user message as the running turn start", () => {
    const firstUserAt = new Date("2026-05-15T00:00:00.000Z");
    const secondUserAt = new Date("2026-05-15T00:01:00.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: secondUserAt,
      tail: [
        user("u1", firstUserAt),
        assistant("a1", new Date("2026-05-15T00:00:05.000Z")),
        user("u2", secondUserAt),
      ],
      head: [assistant("a2", new Date("2026-05-15T00:01:04.000Z"))],
    });

    assert.equal(timing.runningStartedAt, secondUserAt);
    assert.equal(timing.byAssistantId.has("a2"), false);
  });

  it("derives completed turn timing from user and assistant item timestamps", () => {
    const userAt = new Date("2026-05-15T00:00:00.000Z");
    const assistantAt = new Date("2026-05-15T00:00:07.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", userAt),
        assistant("a1", assistantAt),
        user("u2", new Date("2026-05-15T00:01:00.000Z")),
      ],
      head: [],
    });

    assert.deepEqual(timing.byAssistantId.get("a1"), {
      completedAt: assistantAt,
      durationMs: 7000,
    });
  });

  it("maps multiple assistant chunks in one turn to the same timing", () => {
    const userAt = new Date("2026-05-15T00:00:00.000Z");
    const firstAssistantAt = new Date("2026-05-15T00:00:03.000Z");
    const lastAssistantAt = new Date("2026-05-15T00:00:07.000Z");

    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", userAt),
        assistant("a1", firstAssistantAt),
        assistant("a2", lastAssistantAt),
      ],
      head: [],
    });

    const expected = {
      completedAt: lastAssistantAt,
      durationMs: 7000,
    };
    assert.deepEqual(timing.byAssistantId.get("a1"), expected);
    assert.deepEqual(timing.byAssistantId.get("a2"), expected);
  });

  it("preserves the completion timestamp when the loaded window has no visible prompt", () => {
    const hiddenPromptTurnAt = new Date("2026-05-15T00:01:07.000Z");
    const userAt = new Date("2026-05-15T00:02:00.000Z");
    const assistantAt = new Date("2026-05-15T00:02:05.000Z");
    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        assistant("hidden-prompt-a1", new Date("2026-05-15T00:01:03.000Z")),
        assistant("hidden-prompt-a2", hiddenPromptTurnAt),
        user("u1", userAt),
        assistant("a1", assistantAt),
      ],
      head: [],
    });

    assert.deepEqual(timing.byAssistantId.get("hidden-prompt-a2"), {
      completedAt: hiddenPromptTurnAt,
      durationMs: null,
    });
    assert.deepEqual(timing.byAssistantId.get("a1"), {
      completedAt: assistantAt,
      durationMs: 5000,
    });
  });

  it("keeps one clock through wakes and messages sent into the running turn", () => {
    const minute = (value: number) => new Date(Date.UTC(2026, 11, 26, 0, value));
    const wake: StreamItem = {
      kind: "user_message",
      id: "wake",
      origin: "system",
      text: "<paseo-system>\nwait_for: command w_1 exited pending=0\nWait event(build): exited with code 0\n</paseo-system>",
      timestamp: minute(40),
    };
    const steer: StreamItem = {
      kind: "user_message",
      id: "steer",
      text: "steer",
      steering: true,
      timestamp: minute(20),
    };
    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", minute(0)),
        assistant("a1", minute(10)),
        steer,
        assistant("a2", minute(30)),
        wake,
        assistant("a3", minute(45)),
      ],
      head: [],
    });

    const turn = { completedAt: minute(45), durationMs: 45 * 60_000 };
    assert.deepEqual(timing.byAssistantId.get("a1"), turn);
    assert.deepEqual(timing.byAssistantId.get("a3"), turn);
  });

  it("ends the turn at its last answer when a late wake leads to nothing", () => {
    const answeredAt = new Date("2026-05-15T00:00:07.000Z");
    const timing = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", new Date("2026-05-15T00:00:00.000Z")),
        assistant("a1", answeredAt),
        {
          kind: "user_message",
          id: "late-wake",
          origin: "system",
          text: "<paseo-system>\nwait_for: file w_1 fired pending=0\n</paseo-system>",
          timestamp: new Date("2026-05-15T01:00:00.000Z"),
        },
      ],
      head: [],
    });

    assert.deepEqual(timing.byAssistantId.get("a1"), { completedAt: answeredAt, durationMs: 7000 });
  });
});
