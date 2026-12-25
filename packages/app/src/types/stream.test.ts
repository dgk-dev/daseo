import assert from "node:assert/strict";
import invariant from "tiny-invariant";
import { describe, expect, it } from "vitest";

import {
  appendSubmittedUserMessage,
  applyStreamEvent,
  createUserMessage,
  handoffCreatedAgentUserMessageToStream,
  hydrateStreamState,
  mergeToolCallDetail,
  reduceStreamUpdate,
  replaceWithCanonicalStream,
  type AgentToolCallItem,
  type StreamItem,
  isAgentToolCallItem,
  upsertUserMessage,
  upsertUserMessageAcrossStream,
} from "./stream";
import { getCompactionMarkerLabel } from "@/components/message-compaction-label";
import type { AgentProvider, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { buildToolCallDisplayModel } from "@getpaseo/protocol/tool-call-display";

type CanonicalToolStatus = "running" | "completed" | "failed" | "canceled";

describe("user message identity", () => {
  it("adds provider identity without replacing local presentation", () => {
    const timestamp = new Date("2026-07-26T10:00:00.000Z");
    const local = createUserMessage({
      clientMessageId: "client-1",
      text: "local text",
      timestamp,
      images: [
        {
          id: "image-1",
          mimeType: "image/png",
          storageType: "web-indexeddb",
          storageKey: "image-1.png",
          createdAt: timestamp.getTime(),
        },
      ],
      attachments: [{ type: "text", mimeType: "text/plain", text: "attachment" }],
    });
    const canonical = createUserMessage({
      id: "provider-1",
      messageId: "provider-1",
      clientMessageId: "client-1",
      text: "provider text",
      timestamp: new Date("2026-07-26T10:00:01.000Z"),
    });

    const first = upsertUserMessage([local], canonical);
    const second = upsertUserMessage(first, canonical);

    expect(first).toEqual([
      {
        ...local,
        messageId: "provider-1",
        clientMessageId: "client-1",
      },
    ]);
    expect(first[0]).toBe(second[0]);
  });

  it("keeps local presentation when a later canonical row omits provider identity", () => {
    const timestamp = new Date("2026-07-27T10:00:00.000Z");
    const local = createUserMessage({
      clientMessageId: "client-1",
      messageId: "provider-1",
      text: "local text",
      timestamp,
      images: [
        {
          id: "image-1",
          mimeType: "image/png",
          storageType: "web-indexeddb",
          storageKey: "image-1.png",
          createdAt: timestamp.getTime(),
        },
      ],
      attachments: [{ type: "text", mimeType: "text/plain", text: "local attachment" }],
    });
    const canonicalWithoutProviderIdentity = createUserMessage({
      id: "canonical-page-row",
      clientMessageId: "client-1",
      text: "provider-shaped text",
      timestamp: new Date("2026-07-27T10:00:01.000Z"),
    });

    const result = upsertUserMessage([local], canonicalWithoutProviderIdentity);

    expect(result).toEqual([local]);
  });

  it("adds authoritative steering metadata to an optimistic user message", () => {
    const submitted = createUserMessage({
      clientMessageId: "client-steer",
      text: "new context",
      timestamp: new Date("2026-08-17T01:00:00.000Z"),
    });

    const result = reduceStreamUpdate(
      [submitted],
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "user_message",
          text: "new context",
          messageId: "provider-steer",
          clientMessageId: "client-steer",
          steering: true,
        },
      },
      new Date("2026-08-17T01:00:01.000Z"),
    );

    expect(result).toEqual([
      {
        ...submitted,
        messageId: "provider-steer",
        steering: true,
      },
    ]);
  });

  it("keeps the system origin of a system prompt on live and canonical ingestion", () => {
    const event: AgentStreamEventPayload = {
      type: "timeline",
      provider: "pi",
      item: {
        type: "user_message",
        text: "<paseo-system>\nAgent a (Implement) finished.\n</paseo-system>",
        messageId: "pi-entry-1",
        origin: "system",
      },
    };
    const timestamp = new Date("2026-09-23T08:00:00.000Z");

    const live = reduceStreamUpdate([], event, timestamp);
    const canonical = applyStreamEvent({
      tail: [],
      head: [],
      event,
      timestamp,
      source: "canonical",
      timelineCursor: { epoch: "epoch-1", seq: 4 },
    });

    expect(live).toEqual([
      expect.objectContaining({ kind: "user_message", messageId: "pi-entry-1", origin: "system" }),
    ]);
    expect(canonical.tail).toEqual([
      expect.objectContaining({ kind: "user_message", messageId: "pi-entry-1", origin: "system" }),
    ]);
  });

  it("matches a submitted message against a legacy canonical row that has no client identity", () => {
    // Daemons before v0.2.0 do not echo clientMessageId. During agent creation the
    // legacy canonical row can land before the local submission is handed off, so the
    // submitted row arrives as `incoming` and must still match by text.
    const timestamp = new Date("2026-07-27T11:00:00.000Z");
    const legacyCanonical = createUserMessage({
      id: "provider-1",
      messageId: "provider-1",
      text: "review this",
      timestamp,
    });
    const submitted = createUserMessage({
      clientMessageId: "client-1",
      text: "review this",
      timestamp: new Date("2026-07-27T11:00:01.000Z"),
      attachments: [{ type: "text", mimeType: "text/plain", text: "attachment" }],
    });

    const result = handoffCreatedAgentUserMessageToStream({
      tail: [legacyCanonical],
      head: [],
      message: submitted,
    });

    expect(result.tail).toEqual([
      {
        ...submitted,
        id: "client-1",
        messageId: "provider-1",
      },
    ]);
  });

  it("places the first created-agent prompt before output that arrived during handoff", () => {
    const streamedOutput: StreamItem = {
      kind: "assistant_message",
      id: "early-output",
      messageId: "early-output",
      text: "I started before the draft handoff finished.",
      timestamp: new Date("2026-08-21T02:33:12.000Z"),
    };
    const submitted = createUserMessage({
      clientMessageId: "client-first-prompt",
      text: "Investigate this",
      timestamp: new Date("2026-08-21T02:33:11.000Z"),
    });

    const result = handoffCreatedAgentUserMessageToStream({
      tail: [streamedOutput],
      head: [],
      message: submitted,
    });

    expect(result.tail).toEqual([submitted, streamedOutput]);
  });

  it("places the first created-agent prompt before an early live-head response", () => {
    const streamedOutput: StreamItem = {
      kind: "assistant_message",
      id: "early-live-output",
      messageId: "early-live-output",
      text: "Live output arrived first.",
      timestamp: new Date("2026-08-21T02:33:12.000Z"),
    };
    const submitted = createUserMessage({
      clientMessageId: "client-first-prompt",
      text: "Investigate this",
      timestamp: new Date("2026-08-21T02:33:11.000Z"),
    });

    const result = handoffCreatedAgentUserMessageToStream({
      tail: [],
      head: [streamedOutput],
      message: submitted,
    });

    expect(result.tail).toEqual([submitted]);
    expect(result.head).toEqual([streamedOutput]);
  });

  it("does not move a created-agent prompt ahead of an existing user turn", () => {
    const existingUser = createUserMessage({
      messageId: "existing-user",
      text: "Earlier provider user row",
      timestamp: new Date("2026-08-21T02:33:09.000Z"),
    });
    const existingAnswer: StreamItem = {
      kind: "assistant_message",
      id: "existing-answer",
      messageId: "existing-answer",
      text: "Earlier provider answer",
      timestamp: new Date("2026-08-21T02:33:10.000Z"),
    };
    const submitted = createUserMessage({
      clientMessageId: "client-next-prompt",
      text: "Investigate this",
      timestamp: new Date("2026-08-21T02:33:11.000Z"),
    });

    const result = handoffCreatedAgentUserMessageToStream({
      tail: [existingUser, existingAnswer],
      head: [],
      message: submitted,
    });

    expect(result.tail).toEqual([existingUser, existingAnswer, submitted]);
  });
});

describe("canonical replacement turn outcomes", () => {
  const firstTimestamp = new Date("2026-08-17T01:00:00.000Z");

  function user(id: string, text: string, seconds: number): StreamItem {
    return {
      kind: "user_message",
      id,
      messageId: id,
      text,
      timestamp: new Date(firstTimestamp.getTime() + seconds * 1000),
    };
  }

  function assistant(input: {
    id: string;
    text: string;
    seconds: number;
    messageId?: string;
    turnOutcome?: "completed" | "failed" | "canceled";
  }): StreamItem {
    return {
      kind: "assistant_message",
      id: input.id,
      text: input.text,
      timestamp: new Date(firstTimestamp.getTime() + input.seconds * 1000),
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.turnOutcome ? { turnOutcome: input.turnOutcome } : {}),
    };
  }

  it("keeps a canceled outcome when canonical hydration merges provider blocks", () => {
    const previousTail = [
      user("user-1", "Inspect this", 0),
      assistant({
        id: "before-tool",
        messageId: "shared-assistant",
        text: "I will inspect it.",
        seconds: 1,
      }),
      assistant({
        id: "final:block:1",
        messageId: "shared-assistant",
        text: "Final paragraph two.",
        seconds: 3,
        turnOutcome: "canceled",
      }),
    ];
    const canonical = [
      user("user-1", "Inspect this", 0),
      assistant({
        id: "canonical-before",
        messageId: "shared-assistant",
        text: "I will inspect it.",
        seconds: 1,
      }),
      assistant({
        id: "canonical-final",
        messageId: "shared-assistant",
        text: "Final paragraph one.\n\nFinal paragraph two.",
        seconds: 3,
      }),
    ];

    const result = replaceWithCanonicalStream({
      canonical,
      previousTail,
      previousHead: [],
      sendingClientMessageIds: [],
      preserveContinuity: false,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 3 },
    });
    const messages = result.tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );

    expect(messages.map((message) => message.turnOutcome)).toEqual([undefined, "canceled"]);
  });

  it("keeps the compaction duration when a canonical page still holds the loading row", () => {
    // The live `compaction_end` lands in the head while the canonical page's
    // coverage still ends at the loading row, so the merge happens here rather
    // than in `reduceTimelineCompaction`. Both paths must produce the same row.
    const startedAt = new Date("2026-09-17T10:50:00.000Z");
    const completedAt = new Date("2026-09-17T10:51:14.000Z");
    const canonical: StreamItem[] = [
      {
        kind: "compaction",
        id: "canonical-compaction-loading",
        timelineCursor: { epoch: "epoch-1", seq: 1 },
        timestamp: startedAt,
        status: "loading",
        trigger: "manual",
        startedAt,
      },
    ];
    const previousHead: StreamItem[] = [
      {
        kind: "compaction",
        id: "live-compaction-completed",
        timelineCursor: { epoch: "epoch-1", seq: 2 },
        timestamp: completedAt,
        status: "completed",
        trigger: "manual",
      },
    ];

    const result = replaceWithCanonicalStream({
      canonical,
      previousTail: [],
      previousHead,
      sendingClientMessageIds: [],
      preserveContinuity: true,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 1 },
    });

    const compactions = compactionItems([...result.tail, ...result.head]);
    assert.strictEqual(compactions.length, 1);
    const merged = compactions[0];
    assert.strictEqual(merged.status, "completed");
    assert.strictEqual(merged.outcome, undefined);
    assert.strictEqual(merged.startedAt?.toISOString(), startedAt.toISOString());
    assert.strictEqual(merged.timestamp.toISOString(), completedAt.toISOString());
    expect(
      getCompactionMarkerLabel({
        status: merged.status,
        trigger: merged.trigger,
        preTokens: merged.preTokens,
        startedAt: merged.startedAt,
        completedAt: merged.timestamp,
        outcome: merged.outcome,
        error: merged.error,
      }),
    ).toBe("Context manually compacted · 1m 14s");
  });

  it("does not transfer an outcome by generic text across a partial page", () => {
    const previousTail = [
      user("user-1", "Continue", 0),
      assistant({ id: "answer-1", text: "Done.", seconds: 1, turnOutcome: "failed" }),
    ];
    const canonical = [assistant({ id: "unrelated-answer", text: "Done.", seconds: 20 })];

    const result = replaceWithCanonicalStream({
      canonical,
      previousTail,
      previousHead: [],
      sendingClientMessageIds: [],
      preserveContinuity: false,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 1 },
    });
    const message = result.tail[0];

    expect(message?.kind === "assistant_message" ? message.turnOutcome : undefined).toBeUndefined();
  });

  it("matches repeated prompts to the nearest canonical turn", () => {
    const previousTail = [
      user("user-1", "Continue", 0),
      assistant({ id: "answer-1", text: "Done.", seconds: 1, turnOutcome: "completed" }),
      user("user-2", "Continue", 10),
      assistant({ id: "answer-2", text: "Done.", seconds: 11, turnOutcome: "failed" }),
    ];
    const canonical = [
      user("canonical-user-1", "Continue", 0),
      assistant({ id: "canonical-answer-1", text: "Done.", seconds: 1 }),
      user("canonical-user-2", "Continue", 10),
      assistant({ id: "canonical-answer-2", text: "Done.", seconds: 11 }),
    ];

    const result = replaceWithCanonicalStream({
      canonical,
      previousTail,
      previousHead: [],
      sendingClientMessageIds: [],
      preserveContinuity: false,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 4 },
    });
    const messages = result.tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );

    expect(messages.map((message) => message.turnOutcome)).toEqual(["completed", "failed"]);
  });
});

function assistantTimeline(
  text: string,
  provider: AgentProvider = "claude",
  messageId?: string,
  phase?: "commentary" | "final_answer",
): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider,
    item: {
      type: "assistant_message",
      text,
      ...(messageId ? { messageId } : {}),
      ...(phase ? { phase } : {}),
    },
  };
}

function reasoningTimeline(
  text: string,
  provider: AgentProvider = "claude",
): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider,
    item: { type: "reasoning", text },
  };
}

function canonicalToolTimeline(params: {
  provider: AgentProvider;
  callId: string;
  name: string;
  status: CanonicalToolStatus;
  input?: unknown;
  output?: unknown;
  error?: unknown;
  metadata?: Record<string, unknown>;
  detail?: ToolCallDetail;
}): AgentStreamEventPayload {
  const detail: ToolCallDetail = params.detail ?? {
    type: "unknown",
    input: params.input ?? null,
    output: params.output ?? null,
  };

  const baseItem = {
    type: "tool_call" as const,
    callId: params.callId,
    name: params.name,
    status: params.status,
    detail,
    metadata: params.metadata,
  };

  const item =
    params.status === "failed"
      ? {
          ...baseItem,
          status: "failed" as const,
          error: params.error ?? { message: "failed" },
        }
      : {
          ...baseItem,
          error: null,
        };

  return {
    type: "timeline",
    provider: params.provider,
    item,
  };
}

function todoTimeline(
  items: Array<{
    id?: string;
    text: string;
    completed: boolean;
    status?: "pending" | "in_progress" | "completed";
    activeForm?: string;
  }>,
  provider: AgentProvider = "codex",
): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider,
    item: {
      type: "todo",
      items,
    },
  };
}

function compactionTimeline(
  status: "loading" | "completed",
  trigger?: "auto" | "manual",
  terminal?: { outcome: "failed" | "canceled"; error?: string },
  turnId?: string,
): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "pi",
    ...(turnId ? { turnId } : {}),
    item: {
      type: "compaction",
      status,
      ...(trigger ? { trigger } : {}),
      ...(terminal ? terminal : {}),
    },
  };
}

function compactionItems(state: StreamItem[]): Extract<StreamItem, { kind: "compaction" }>[] {
  return state.filter(
    (item): item is Extract<StreamItem, { kind: "compaction" }> => item.kind === "compaction",
  );
}

function findToolByCallId(state: StreamItem[], callId: string): AgentToolCallItem | undefined {
  return state.find(
    (item): item is AgentToolCallItem =>
      isAgentToolCallItem(item) && item.payload.data.callId === callId,
  );
}

describe("stream reducer tool call idempotency", () => {
  it("returns the same detail reference when tool call detail is identical", () => {
    const existing: ToolCallDetail = {
      type: "shell",
      command: "npm test",
      cwd: "/tmp/repo",
    };
    const incoming: ToolCallDetail = {
      type: "shell",
      command: "npm test",
      cwd: "/tmp/repo",
    };

    const merged = mergeToolCallDetail(existing, incoming);

    assert.strictEqual(merged, existing);
  });

  it("returns a new detail reference when tool call detail changes", () => {
    const existing: ToolCallDetail = {
      type: "shell",
      command: "npm test",
      cwd: "/tmp/repo",
    };
    const incoming: ToolCallDetail = {
      type: "shell",
      command: "npm run typecheck",
      cwd: "/tmp/repo",
    };

    const merged = mergeToolCallDetail(existing, incoming);

    assert.notStrictEqual(merged, existing);
    assert.deepStrictEqual(merged, incoming);
  });

  it("returns the same state array when status, error, detail, and metadata are identical", () => {
    const callId = "idempotent-tool-call";
    const initialState = reduceStreamUpdate(
      [],
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "running",
        detail: {
          type: "shell",
          command: "npm test",
          cwd: "/tmp/repo",
        },
        metadata: {
          paneId: "%1",
        },
      }),
      new Date("2025-01-01T12:00:00Z"),
    );

    const nextState = reduceStreamUpdate(
      initialState,
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "running",
        detail: {
          type: "shell",
          command: "npm test",
          cwd: "/tmp/repo",
        },
        metadata: {
          paneId: "%1",
        },
      }),
      new Date("2025-01-01T12:00:01Z"),
    );

    assert.strictEqual(nextState, initialState);
  });

  it("returns a new state array when tool call status changes", () => {
    const callId = "status-change-tool-call";
    const initialState = reduceStreamUpdate(
      [],
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "running",
        detail: {
          type: "shell",
          command: "npm test",
        },
      }),
      new Date("2025-01-01T12:10:00Z"),
    );

    const nextState = reduceStreamUpdate(
      initialState,
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "completed",
        detail: {
          type: "shell",
          command: "npm test",
        },
      }),
      new Date("2025-01-01T12:10:01Z"),
    );

    assert.notStrictEqual(nextState, initialState);
  });

  it("returns a new state array when tool call detail changes", () => {
    const callId = "detail-change-tool-call";
    const initialState = reduceStreamUpdate(
      [],
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "running",
        detail: {
          type: "shell",
          command: "npm test",
        },
      }),
      new Date("2025-01-01T12:20:00Z"),
    );

    const nextState = reduceStreamUpdate(
      initialState,
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "running",
        detail: {
          type: "shell",
          command: "npm run typecheck",
        },
      }),
      new Date("2025-01-01T12:20:01Z"),
    );

    assert.notStrictEqual(nextState, initialState);
  });

  it("returns a new state array when tool call error changes", () => {
    const callId = "error-change-tool-call";
    const initialState = reduceStreamUpdate(
      [],
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "failed",
        error: { message: "first failure" },
        detail: {
          type: "shell",
          command: "npm test",
        },
      }),
      new Date("2025-01-01T12:30:00Z"),
    );

    const nextState = reduceStreamUpdate(
      initialState,
      canonicalToolTimeline({
        provider: "codex",
        callId,
        name: "shell",
        status: "failed",
        error: { message: "second failure" },
        detail: {
          type: "shell",
          command: "npm test",
        },
      }),
      new Date("2025-01-01T12:30:01Z"),
    );

    assert.notStrictEqual(nextState, initialState);
  });
});

describe("stream reducer canonical tool calls", () => {
  it("is deterministic for equivalent hydration sequences", () => {
    const updates = [
      {
        event: assistantTimeline("Hello "),
        timestamp: new Date("2025-01-01T10:00:00Z"),
      },
      {
        event: assistantTimeline("world"),
        timestamp: new Date("2025-01-01T10:00:01Z"),
      },
      {
        event: reasoningTimeline("Thinking..."),
        timestamp: new Date("2025-01-01T10:00:02Z"),
      },
    ];

    const first = hydrateStreamState(updates);
    const second = hydrateStreamState(updates);

    expect(first).toEqual(second);
    const assistantMessage = first.find((item) => item.kind === "assistant_message");
    assert.strictEqual(assistantMessage?.text, "Hello world");
  });

  it("keeps adjacent assistant timeline items separate when message ids differ", () => {
    const state = hydrateStreamState([
      {
        event: assistantTimeline("First answer.", "codex", "msg-first"),
        timestamp: new Date("2025-01-01T10:01:00Z"),
      },
      {
        event: assistantTimeline("Second answer.", "codex", "msg-second"),
        timestamp: new Date("2025-01-01T10:01:01Z"),
      },
    ]);

    const messages = state.filter((item) => item.kind === "assistant_message");
    assert.strictEqual(messages.length, 2);
    const first = messages[0];
    const second = messages[1];
    invariant(first?.kind === "assistant_message");
    invariant(second?.kind === "assistant_message");
    assert.deepStrictEqual([first.text, second.text], ["First answer.", "Second answer."]);
    assert.deepStrictEqual([first.messageId, second.messageId], ["msg-first", "msg-second"]);
  });

  it("merges adjacent assistant deltas when message ids match", () => {
    const state = hydrateStreamState([
      {
        event: assistantTimeline("Hel", "codex", "msg-same"),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: assistantTimeline("lo", "codex", "msg-same"),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
    ]);

    const messages = state.filter((item) => item.kind === "assistant_message");
    assert.strictEqual(messages.length, 1);
    const first = messages[0];
    invariant(first?.kind === "assistant_message");
    assert.strictEqual(first.text, "Hello");
    assert.strictEqual(first.id, "msg-same");
    assert.strictEqual(first.messageId, "msg-same");
  });

  it("applies a metadata-only phase update without duplicating assistant text", () => {
    const state = hydrateStreamState([
      {
        event: assistantTimeline("Done.", "pi", "msg-phase"),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: assistantTimeline("", "pi", "msg-phase", "final_answer"),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
    ]);

    const messages = state.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      text: "Done.",
      messageId: "msg-phase",
      phase: "final_answer",
    });
  });

  it("keeps idless commentary separate from identified final answers", () => {
    const state = hydrateStreamState([
      {
        event: assistantTimeline("Long final.", "pi", "response-long", "final_answer"),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: assistantTimeline("Extension notice.", "pi", undefined, "commentary"),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      {
        event: assistantTimeline("Short follow-up.", "pi", "response-short", "final_answer"),
        timestamp: new Date("2025-01-01T10:02:02Z"),
      },
    ]);

    expect(
      state.flatMap((item) =>
        item.kind === "assistant_message"
          ? [{ text: item.text, messageId: item.messageId, phase: item.phase }]
          : [],
      ),
    ).toEqual([
      { text: "Long final.", messageId: "response-long", phase: "final_answer" },
      { text: "Extension notice.", messageId: undefined, phase: "commentary" },
      { text: "Short follow-up.", messageId: "response-short", phase: "final_answer" },
    ]);
  });

  it("keeps row identities unique when an assistant message resumes after a tool", () => {
    const messageId = "msg-resumed";
    const state = hydrateStreamState([
      {
        event: assistantTimeline("Before the tool.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId: "tool-between-assistant-segments",
          name: "shell",
          status: "completed",
        }),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      {
        event: assistantTimeline("After the tool.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:02Z"),
      },
    ]);

    const messages = state.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages.map((message) => message.text)).toEqual([
      "Before the tool.",
      "After the tool.",
    ]);
    expect(messages.map((message) => message.messageId)).toEqual([messageId, messageId]);
    expect(new Set(messages.map((message) => message.id)).size).toBe(2);
  });

  it("keeps resumed live assistant rows when the turn completes", () => {
    const messageId = "msg-live-resumed";
    let tail: StreamItem[] = [];
    let head: StreamItem[] = [];

    for (const update of [
      {
        event: assistantTimeline("Before the tool.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId: "live-tool-between-assistant-segments",
          name: "shell",
          status: "completed",
        }),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      {
        event: assistantTimeline("After the tool.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:02Z"),
      },
      {
        event: { type: "turn_completed" as const, provider: "codex" as const },
        timestamp: new Date("2025-01-01T10:02:03Z"),
      },
    ]) {
      const result = applyStreamEvent({
        tail,
        head,
        event: update.event,
        timestamp: update.timestamp,
      });
      tail = result.tail;
      head = result.head;
    }

    const messages = tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(head).toEqual([]);
    expect(messages.map((message) => message.text)).toEqual([
      "Before the tool.",
      "After the tool.",
    ]);
    expect(messages.map((message) => message.messageId)).toEqual([messageId, messageId]);
    expect(messages.map((message) => message.turnOutcome)).toEqual([undefined, "completed"]);
    expect(new Set(messages.map((message) => message.id)).size).toBe(2);
  });

  it.each([
    {
      event: { type: "turn_completed", provider: "claude" } as const,
      expected: "completed" as const,
    },
    {
      event: { type: "turn_failed", provider: "claude", error: "failed" } as const,
      expected: "failed" as const,
    },
    {
      event: { type: "turn_canceled", provider: "claude", reason: "stopped" } as const,
      expected: "canceled" as const,
    },
  ])("records provider-neutral $expected turn outcomes", ({ event, expected }) => {
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "Do the work." },
        },
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: assistantTimeline("Result."),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      { event, timestamp: new Date("2025-01-01T10:02:02Z") },
    ]);
    const message = state.findLast((item) => item.kind === "assistant_message");
    expect(message?.kind === "assistant_message" ? message.turnOutcome : undefined).toBe(expected);
  });

  it("hydrates canonical terminal outcomes and keeps the next turn separate", () => {
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: {
            type: "assistant_message",
            text: "First final.",
            messageId: "reused-provider-id",
            turnOutcome: "completed",
          },
        },
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: {
            type: "assistant_message",
            text: "Background follow-up.",
            messageId: "reused-provider-id",
          },
        },
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
    ]);

    const messages = state.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages.map(({ text, turnOutcome }) => ({ text, turnOutcome }))).toEqual([
      { text: "First final.", turnOutcome: "completed" },
      { text: "Background follow-up.", turnOutcome: undefined },
    ]);
  });

  it("does not apply a failed empty turn to the previous answer", () => {
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "First prompt." },
        },
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: assistantTimeline("First result."),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      {
        event: { type: "turn_completed", provider: "claude" },
        timestamp: new Date("2025-01-01T10:02:02Z"),
      },
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "Second prompt." },
        },
        timestamp: new Date("2025-01-01T10:02:03Z"),
      },
      {
        event: { type: "turn_failed", provider: "claude", error: "failed before output" },
        timestamp: new Date("2025-01-01T10:02:04Z"),
      },
    ]);
    const messages = state.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.turnOutcome).toBe("completed");
  });

  it("keeps every promoted block when an assistant message resumes after a tool", () => {
    const messageId = "msg-promoted-resume";
    let tail: StreamItem[] = [];
    let head: StreamItem[] = [];

    for (const update of [
      {
        event: assistantTimeline("Before one.\n\nBefore two.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "codex" as const,
          callId: "tool-between-promoted-segments",
          name: "shell",
          status: "completed" as const,
        }),
        timestamp: new Date("2025-01-01T10:02:01Z"),
      },
      {
        event: assistantTimeline("After one.\n\nAfter two.", "codex", messageId),
        timestamp: new Date("2025-01-01T10:02:02Z"),
      },
      {
        event: { type: "turn_completed" as const, provider: "codex" as const },
        timestamp: new Date("2025-01-01T10:02:03Z"),
      },
    ]) {
      const result = applyStreamEvent({
        tail,
        head,
        event: update.event,
        timestamp: update.timestamp,
      });
      tail = result.tail;
      head = result.head;
    }

    const messages = tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages.map((message) => message.text)).toEqual([
      "Before one.",
      "Before two.",
      "After one.",
      "After two.",
    ]);
    expect(new Set(messages.map((message) => message.id)).size).toBe(messages.length);
  });

  it("keeps the timeline position on every promoted assistant block", () => {
    const timelineCursor = { epoch: "epoch-1", seq: 42 };
    const result = applyStreamEvent({
      tail: [],
      head: [],
      event: assistantTimeline("First paragraph.\n\nSecond paragraph.", undefined, "message-1"),
      timestamp: new Date("2025-01-01T10:02:00Z"),
      timelineCursor,
    });

    const messages = [...result.tail, ...result.head].filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(messages.map((message) => message.text)).toEqual([
      "First paragraph.",
      "Second paragraph.",
    ]);
    expect(messages.map((message) => message.timelineCursor)).toEqual([
      timelineCursor,
      timelineCursor,
    ]);
  });

  it("preserves old assistant merge behavior when message ids are absent", () => {
    const state = hydrateStreamState([
      {
        event: assistantTimeline("Hel", "codex"),
        timestamp: new Date("2025-01-01T10:03:00Z"),
      },
      {
        event: assistantTimeline("lo", "codex"),
        timestamp: new Date("2025-01-01T10:03:01Z"),
      },
    ]);

    const messages = state.filter((item) => item.kind === "assistant_message");
    assert.strictEqual(messages.length, 1);
    const first = messages[0];
    invariant(first?.kind === "assistant_message");
    assert.strictEqual(first.text, "Hello");
  });

  it("merges running and completed events by callId", () => {
    const callId = "tool-merge-1";
    const updates = [
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId,
          name: "shell",
          status: "running",
          input: { command: "pwd" },
        }),
        timestamp: new Date("2025-01-01T10:10:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId,
          name: "shell",
          status: "completed",
          input: null,
          output: { output: "/tmp/repo\n", exitCode: 0 },
        }),
        timestamp: new Date("2025-01-01T10:10:01Z"),
      },
    ];

    const state = hydrateStreamState(updates);
    const tools = state.filter(isAgentToolCallItem);

    assert.strictEqual(tools.length, 1);
    assert.strictEqual(tools[0].payload.data.status, "completed");
    assert.deepStrictEqual(tools[0].payload.data.detail, {
      type: "unknown",
      input: { command: "pwd" },
      output: {
        output: "/tmp/repo\n",
        exitCode: 0,
      },
    });
  });

  it("keeps sub_agent detail through lifecycle updates for the same callId", () => {
    const callId = "task-sub-agent-1";
    const updates = [
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId,
          name: "Task",
          status: "running",
          detail: {
            type: "sub_agent",
            subAgentType: "Explore",
            description: "Inspect repository structure",
            log: "[Read] README.md\n[Bash] ls",
          },
        }),
        timestamp: new Date("2025-01-01T10:12:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId,
          name: "Task",
          status: "completed",
          input: null,
          output: { ok: true },
        }),
        timestamp: new Date("2025-01-01T10:12:01Z"),
      },
    ];

    const state = hydrateStreamState(updates);
    const tools = state.filter(isAgentToolCallItem);

    assert.strictEqual(tools.length, 1);
    assert.strictEqual(tools[0].payload.data.status, "completed");
    assert.deepStrictEqual(tools[0].payload.data.detail, {
      type: "sub_agent",
      subAgentType: "Explore",
      description: "Inspect repository structure",
      log: "[Read] README.md\n[Bash] ls",
    });

    const display = buildToolCallDisplayModel({
      name: tools[0].payload.data.name,
      status: tools[0].payload.data.status,
      error: tools[0].payload.data.error,
      detail: tools[0].payload.data.detail,
    });
    assert.deepStrictEqual(display, {
      displayName: "Explore",
      summary: "Inspect repository structure",
    });
  });

  it("exposes shell summary from running input before completion", () => {
    const callId = "running-summary-shell";
    const state = hydrateStreamState([
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId,
          name: "shell",
          status: "running",
          input: { command: "npm test" },
          detail: {
            type: "shell",
            command: "npm test",
          },
        }),
        timestamp: new Date("2025-01-01T10:15:00Z"),
      },
    ]);

    const tool = findToolByCallId(state, callId);
    assert.ok(tool);

    const summary = buildToolCallDisplayModel({
      name: tool.payload.data.name,
      status: tool.payload.data.status,
      error: tool.payload.data.error,
      detail: tool.payload.data.detail,
    }).summary;
    assert.strictEqual(summary, "npm test");
  });

  it("exposes file path summary from running read input before completion", () => {
    const callId = "running-summary-read";
    const state = hydrateStreamState([
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "read_file",
          status: "running",
          input: { path: "/tmp/repo/README.md" },
          detail: {
            type: "read",
            filePath: "/tmp/repo/README.md",
          },
        }),
        timestamp: new Date("2025-01-01T10:16:00Z"),
      },
    ]);

    const tool = findToolByCallId(state, callId);
    assert.ok(tool);

    const summary = buildToolCallDisplayModel({
      name: tool.payload.data.name,
      status: tool.payload.data.status,
      error: tool.payload.data.error,
      detail: tool.payload.data.detail,
      cwd: "/tmp/repo",
    }).summary;
    assert.strictEqual(summary, "README.md");
  });

  it("does not infer command summary when detail is absent", () => {
    const callId = "running-summary-shell-input-only";
    const state = hydrateStreamState([
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "exec_command",
          status: "running",
          input: { command: "npm run lint" },
          output: null,
        }),
        timestamp: new Date("2025-01-01T10:17:00Z"),
      },
    ]);

    const tool = findToolByCallId(state, callId);
    assert.ok(tool);

    const display = buildToolCallDisplayModel({
      name: tool.payload.data.name,
      status: tool.payload.data.status,
      error: tool.payload.data.error,
      detail: tool.payload.data.detail,
    });
    assert.strictEqual(display.summary, undefined);
    assert.strictEqual(display.displayName, "Exec command");
  });

  it("preserves early input when later updates contain null input", () => {
    const callId = "null-input-preserve";
    const updates = [
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "read_file",
          status: "running",
          input: { path: "README.md" },
        }),
        timestamp: new Date("2025-01-01T10:20:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "read_file",
          status: "completed",
          input: null,
          output: { content: "hello" },
        }),
        timestamp: new Date("2025-01-01T10:20:01Z"),
      },
    ];

    const state = hydrateStreamState(updates);
    const tool = findToolByCallId(state, callId);

    assert.ok(tool);
    assert.deepStrictEqual(tool.payload.data.detail, {
      type: "unknown",
      input: { path: "README.md" },
      output: { content: "hello" },
    });
    assert.strictEqual(tool.payload.data.status, "completed");
  });

  it("keeps terminal status when a stale running update arrives later", () => {
    const callId = "out-of-order";
    const updates = [
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "shell",
          status: "completed",
          input: { command: "ls" },
          output: { output: "README.md" },
        }),
        timestamp: new Date("2025-01-01T10:30:00Z"),
      },
      {
        event: canonicalToolTimeline({
          provider: "codex",
          callId,
          name: "shell",
          status: "running",
          input: { command: "ls" },
          output: null,
        }),
        timestamp: new Date("2025-01-01T10:30:01Z"),
      },
    ];

    const state = hydrateStreamState(updates);
    const tool = findToolByCallId(state, callId);

    assert.ok(tool);
    assert.strictEqual(tool.payload.data.status, "completed");
  });

  it("does not duplicate tool pills during hydration replay", () => {
    const callId = "replay-dedupe";
    const start = canonicalToolTimeline({
      provider: "claude",
      callId,
      name: "shell",
      status: "running",
      input: { command: "echo hi" },
    });
    const finish = canonicalToolTimeline({
      provider: "claude",
      callId,
      name: "shell",
      status: "completed",
      output: { output: "hi" },
      input: null,
    });

    const updates = [
      { event: start, timestamp: new Date("2025-01-01T10:40:00Z") },
      { event: finish, timestamp: new Date("2025-01-01T10:40:01Z") },
      { event: start, timestamp: new Date("2025-01-01T10:40:02Z") },
      { event: finish, timestamp: new Date("2025-01-01T10:40:03Z") },
    ];

    const state = hydrateStreamState(updates);
    const tools = state.filter(isAgentToolCallItem);

    assert.strictEqual(tools.length, 1);
    assert.strictEqual(tools[0].payload.data.callId, callId);
    assert.strictEqual(tools[0].payload.data.status, "completed");
  });

  it("converts todo timeline updates to todo_list", () => {
    const state = hydrateStreamState([
      {
        event: todoTimeline([
          { text: "Outline", completed: false },
          { text: "Ship", completed: true },
        ]),
        timestamp: new Date("2025-01-01T10:50:00Z"),
      },
    ]);

    const todos = state.find(
      (item): item is Extract<StreamItem, { kind: "todo_list" }> => item.kind === "todo_list",
    );

    assert.ok(todos);
    assert.strictEqual(todos.items.length, 2);
    assert.strictEqual(todos.items[1]?.completed, true);
    assert.deepStrictEqual(todos.activity, { type: "created", count: 2 });
  });

  it("turns task snapshots into semantic timeline activity", () => {
    const state = hydrateStreamState([
      {
        event: todoTimeline([
          { id: "a", text: "Inspect provider", completed: false, status: "pending" },
          { id: "b", text: "Ship fix", completed: false, status: "pending" },
        ]),
        timestamp: new Date("2025-01-01T10:50:00Z"),
      },
      {
        event: todoTimeline([
          { id: "a", text: "Inspect provider", completed: false, status: "in_progress" },
          { id: "b", text: "Ship fix", completed: false, status: "pending" },
        ]),
        timestamp: new Date("2025-01-01T10:50:01Z"),
      },
      {
        event: todoTimeline([
          { id: "a", text: "Inspect provider", completed: true, status: "completed" },
          { id: "b", text: "Ship fix", completed: false, status: "in_progress" },
        ]),
        timestamp: new Date("2025-01-01T10:50:02Z"),
      },
      {
        event: todoTimeline([
          { id: "a", text: "Inspect provider", completed: true, status: "completed" },
          { id: "b", text: "Ship fix", completed: true, status: "completed" },
        ]),
        timestamp: new Date("2025-01-01T10:50:03Z"),
      },
    ]);

    expect(state.flatMap((item) => (item.kind === "todo_list" ? [item.activity] : []))).toEqual([
      { type: "created", count: 2 },
      { type: "started", task: "Inspect provider" },
      { type: "completed", task: "Inspect provider" },
      { type: "started", task: "Ship fix" },
      { type: "completed", task: "Ship fix" },
    ]);
  });

  it("reports new work after completed tasks without reopening anything", () => {
    const state = hydrateStreamState([
      {
        event: todoTimeline([
          { id: "0", text: "Finish old work", completed: true, status: "completed" },
          { id: "1", text: "Verify old work", completed: true, status: "completed" },
        ]),
        timestamp: new Date("2025-01-01T10:50:00Z"),
      },
      {
        event: todoTimeline([
          { id: "0", text: "Investigate unrelated bug", completed: false, status: "in_progress" },
          { id: "1", text: "Write unrelated test", completed: false, status: "pending" },
        ]),
        timestamp: new Date("2025-01-01T10:51:00Z"),
      },
    ]);

    expect(state.flatMap((item) => (item.kind === "todo_list" ? [item.activity] : []))).toEqual([
      { type: "created", count: 2 },
      { type: "started", task: "Investigate unrelated bug" },
    ]);
  });

  it("groups consecutive initial Claude TaskCreate snapshots", () => {
    const state = hydrateStreamState([
      {
        event: todoTimeline(
          [{ id: "a", text: "Inspect provider", completed: false, status: "pending" }],
          "claude",
        ),
        timestamp: new Date("2025-01-01T10:50:00Z"),
      },
      {
        event: todoTimeline(
          [
            { id: "a", text: "Inspect provider", completed: false, status: "pending" },
            { id: "b", text: "Ship fix", completed: false, status: "pending" },
          ],
          "claude",
        ),
        timestamp: new Date("2025-01-01T10:50:01Z"),
      },
    ]);

    expect(state.filter((item) => item.kind === "todo_list")).toEqual([
      expect.objectContaining({
        activity: { type: "created", count: 2 },
        items: expect.arrayContaining([
          expect.objectContaining({ text: "Inspect provider" }),
          expect.objectContaining({ text: "Ship fix" }),
        ]),
      }),
    ]);
  });

  it("terminalizes the loading compaction before a completed turn", () => {
    const state = hydrateStreamState([
      {
        event: compactionTimeline("loading", "auto"),
        timestamp: new Date("2025-01-01T10:50:00Z"),
      },
      {
        event: compactionTimeline("completed"),
        timestamp: new Date("2025-01-01T10:50:01Z"),
      },
      {
        event: { type: "turn_completed", provider: "codex" },
        timestamp: new Date("2025-01-01T10:50:02Z"),
      },
    ]);

    const compactions = state.filter(
      (item): item is Extract<StreamItem, { kind: "compaction" }> => item.kind === "compaction",
    );

    assert.strictEqual(compactions.length, 1);
    assert.strictEqual(compactions[0].status, "completed");
    assert.strictEqual(compactions[0].trigger, "auto");
    assert.strictEqual(
      state.some((item) => item.kind === "compaction" && item.status === "loading"),
      false,
    );
  });

  it("keeps an out-of-band compaction running when an unrelated turn fails", () => {
    // Replays the daemon rows recorded for a manual `/compact` on 2026-09-17:
    // the compaction has no turn, a prompt sent during it failed, and the real
    // completion arrived 74 seconds later.
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "pi",
          item: { type: "user_message", text: "/compact" },
        },
        timestamp: new Date("2026-09-17T10:50:00Z"),
      },
      {
        event: compactionTimeline("loading", "manual"),
        timestamp: new Date("2026-09-17T10:50:00Z"),
      },
      {
        event: {
          type: "timeline",
          provider: "pi",
          turnId: "df7112b7",
          item: { type: "user_message", text: "follow-up while compacting" },
        },
        timestamp: new Date("2026-09-17T10:50:20Z"),
      },
      {
        event: {
          type: "turn_failed",
          provider: "pi",
          error: "Cannot submit a prompt while compaction is in progress",
          turnId: "df7112b7",
        },
        timestamp: new Date("2026-09-17T10:50:20Z"),
      },
      {
        event: compactionTimeline("completed", "manual"),
        timestamp: new Date("2026-09-17T10:51:14Z"),
      },
    ]);

    const compactions = compactionItems(state);
    assert.strictEqual(compactions.length, 1);
    assert.strictEqual(compactions[0].status, "completed");
    assert.strictEqual(compactions[0].outcome, undefined);
    assert.strictEqual(
      compactions[0].startedAt?.toISOString(),
      new Date("2026-09-17T10:50:00Z").toISOString(),
    );
    assert.strictEqual(
      compactions[0].timestamp.toISOString(),
      new Date("2026-09-17T10:51:14Z").toISOString(),
    );
  });

  it("completes the newest compaction when an earlier one was never closed", () => {
    const state = hydrateStreamState([
      {
        event: compactionTimeline("loading", "auto"),
        timestamp: new Date("2026-09-15T15:16:57Z"),
      },
      {
        event: compactionTimeline("loading", "auto"),
        timestamp: new Date("2026-09-16T00:01:04Z"),
      },
      {
        event: compactionTimeline("completed", "auto"),
        timestamp: new Date("2026-09-16T00:02:45Z"),
      },
    ]);

    const compactions = compactionItems(state);
    assert.strictEqual(compactions.length, 2);
    assert.strictEqual(compactions[0].status, "loading");
    assert.strictEqual(compactions[1].status, "completed");
  });

  it("keeps a failed compaction distinguishable from a successful one", () => {
    const state = hydrateStreamState([
      {
        event: compactionTimeline("loading", "auto"),
        timestamp: new Date("2026-09-16T00:01:04Z"),
      },
      {
        event: compactionTimeline("completed", "auto", {
          outcome: "failed",
          error: "Prompt is too long",
        }),
        timestamp: new Date("2026-09-16T00:02:45Z"),
      },
    ]);

    const compactions = compactionItems(state);
    assert.strictEqual(compactions.length, 1);
    assert.strictEqual(compactions[0].status, "completed");
    assert.strictEqual(compactions[0].outcome, "failed");
    assert.strictEqual(compactions[0].error, "Prompt is too long");
  });

  it("terminalizes an abandoned compaction when its own turn ends", () => {
    const state = hydrateStreamState([
      {
        event: compactionTimeline("loading", "auto", undefined, "turn-1"),
        timestamp: new Date("2026-09-15T15:16:57Z"),
      },
      {
        event: {
          type: "turn_failed",
          provider: "pi",
          error: "Pi RPC process exited",
          turnId: "turn-1",
        },
        timestamp: new Date("2026-09-15T15:17:10Z"),
      },
    ]);

    const compactions = compactionItems(state);
    assert.strictEqual(compactions.length, 1);
    assert.strictEqual(compactions[0].status, "completed");
    assert.strictEqual(compactions[0].outcome, "canceled");
  });

  it("renders Claude TodoWrite as todo_list and suppresses tool call badge", () => {
    const state = hydrateStreamState([
      {
        event: canonicalToolTimeline({
          provider: "claude",
          callId: "todo-write",
          name: "TodoWrite",
          status: "running",
          input: {
            todos: [
              { content: "Task 1", status: "pending" },
              { content: "Task 2", status: "completed" },
            ],
          },
        }),
        timestamp: new Date("2025-01-01T11:00:00Z"),
      },
    ]);

    const tools = state.filter(isAgentToolCallItem);
    const todos = state.find(
      (item): item is Extract<StreamItem, { kind: "todo_list" }> => item.kind === "todo_list",
    );

    assert.strictEqual(tools.length, 0);
    assert.ok(todos);
    assert.strictEqual(todos.items[0]?.text, "Task 1");
  });

  it.each(["TaskCreate", "TaskUpdate", "TaskList"])(
    "suppresses Claude %s bookkeeping tool calls",
    (name) => {
      const state = hydrateStreamState([
        {
          event: canonicalToolTimeline({
            provider: "claude",
            callId: name,
            name,
            status: "completed",
            input: { taskId: "1", status: "completed" },
          }),
          timestamp: new Date("2025-01-01T11:00:00Z"),
        },
      ]);

      expect(state.filter(isAgentToolCallItem)).toEqual([]);
    },
  );

  it("preserves submitted user message images when authoritative user message arrives", () => {
    const messageId = "msg-user-images";
    const submittedTimestamp = new Date("2025-01-01T11:10:00Z");
    const submittedImages = [
      {
        id: "att-submitted",
        mimeType: "image/jpeg",
        storageType: "native-file" as const,
        storageKey: "/tmp/submitted.jpg",
        createdAt: Date.now(),
      },
    ];
    const initialState: StreamItem[] = [
      {
        kind: "user_message",
        id: messageId,
        clientMessageId: messageId,
        text: "Analyze this image",
        timestamp: submittedTimestamp,
        images: submittedImages,
      },
    ];
    const event: AgentStreamEventPayload = {
      type: "timeline",
      provider: "claude",
      item: {
        type: "user_message",
        text: "Analyze this image",
        messageId,
      },
    };
    const authoritativeTimestamp = new Date("2025-01-01T11:10:01Z");

    const state = reduceStreamUpdate(initialState, event, authoritativeTimestamp);
    const message = state.find((item) => item.kind === "user_message");

    assert.ok(message);
    assert.strictEqual(message.id, messageId);
    assert.deepStrictEqual(message.images, submittedImages);
    assert.strictEqual(message.text, "Analyze this image");
    assert.strictEqual(message.timestamp.getTime(), submittedTimestamp.getTime());
  });

  it("keeps canonical assistant/user/assistant order during replay", () => {
    const state: StreamItem[] = [
      {
        kind: "assistant_message",
        id: "a1",
        text: "Saved that preference. ",
        timestamp: new Date("2025-01-01T11:20:00Z"),
      },
      {
        kind: "user_message",
        id: "u1",
        text: "the other qeustion is i mgiht be thinking that its winner takes it all",
        timestamp: new Date("2025-01-01T11:20:01Z"),
      },
    ];

    const event: AgentStreamEventPayload = {
      type: "timeline",
      provider: "claude",
      item: {
        type: "assistant_message",
        text: "Right. And it probably isn't.",
      },
    };

    const next = reduceStreamUpdate(state, event, new Date("2025-01-01T11:20:02Z"), {
      source: "canonical",
    });

    assert.deepStrictEqual(
      next.map((item) => item.kind),
      ["assistant_message", "user_message", "assistant_message"],
    );
    assert.strictEqual(
      next[0]?.kind === "assistant_message" ? next[0].text : null,
      "Saved that preference. ",
    );
    assert.strictEqual(
      next[2]?.kind === "assistant_message" ? next[2].text : null,
      "Right. And it probably isn't.",
    );
  });

  it("keeps live submitted assistant merge behavior", () => {
    const state: StreamItem[] = [
      {
        kind: "assistant_message",
        id: "a1",
        text: "Saved that preference. ",
        timestamp: new Date("2025-01-01T11:21:00Z"),
      },
      {
        kind: "user_message",
        id: "u1",
        text: "the other qeustion is i mgiht be thinking that its winner takes it all",
        timestamp: new Date("2025-01-01T11:21:01Z"),
      },
    ];

    const event: AgentStreamEventPayload = {
      type: "timeline",
      provider: "claude",
      item: {
        type: "assistant_message",
        text: "Right. And it probably isn't.",
      },
    };

    const next = reduceStreamUpdate(state, event, new Date("2025-01-01T11:21:02Z"), {
      source: "live",
    });

    assert.deepStrictEqual(
      next.map((item) => item.kind),
      ["assistant_message", "user_message"],
    );
    assert.strictEqual(
      next[0]?.kind === "assistant_message" ? next[0].text : null,
      "Saved that preference. Right. And it probably isn't.",
    );
  });
});

describe("turn lifecycle events", () => {
  it("finalizes active stream items without adding timeline rows", () => {
    const startedAt = new Date("2025-01-01T12:00:00Z");
    const completedAt = new Date("2025-01-01T12:00:05Z");

    let state = reduceStreamUpdate([], { type: "turn_started", provider: "claude" }, startedAt);
    state = reduceStreamUpdate(
      state,
      { type: "timeline", provider: "claude", item: { type: "assistant_message", text: "ok" } },
      new Date("2025-01-01T12:00:02Z"),
    );
    state = reduceStreamUpdate(state, { type: "turn_completed", provider: "claude" }, completedAt);

    assert.deepStrictEqual(
      state.map((item) => item.kind),
      ["assistant_message"],
    );
  });

  it("hydrates canonical timeline rows without synthetic turn rows", () => {
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "hi" },
        },
        timestamp: new Date("2025-01-01T13:00:00Z"),
      },
      {
        event: assistantTimeline("Working on it.", "claude", "msg-1"),
        timestamp: new Date("2025-01-01T13:00:01Z"),
      },
      {
        event: assistantTimeline("Done.", "claude", "msg-2"),
        timestamp: new Date("2025-01-01T13:00:04Z"),
      },
    ]);

    assert.deepStrictEqual(
      state.map((item) => item.kind),
      ["user_message", "assistant_message", "assistant_message"],
    );
  });

  it("does not materialize turn_started events during hydration", () => {
    const startedAt = new Date("2025-01-01T14:00:00Z");
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "hi" },
        },
        timestamp: new Date("2025-01-01T13:59:59Z"),
      },
      { event: { type: "turn_started", provider: "claude" }, timestamp: startedAt },
      {
        event: assistantTimeline("ok", "claude", "msg-1"),
        timestamp: new Date("2025-01-01T14:00:02Z"),
      },
    ]);

    assert.deepStrictEqual(
      state.map((item) => item.kind),
      ["user_message", "assistant_message"],
    );
  });

  it("keeps adjacent user messages as adjacent timeline rows", () => {
    const state = hydrateStreamState([
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "hi" },
        },
        timestamp: new Date("2025-01-01T15:00:00Z"),
      },
      {
        event: {
          type: "timeline",
          provider: "claude",
          item: { type: "user_message", text: "still there?" },
        },
        timestamp: new Date("2025-01-01T15:01:00Z"),
      },
    ]);

    assert.deepStrictEqual(
      state.map((item) => item.kind),
      ["user_message", "user_message"],
    );
  });

  it.each(["codex", "opencode", "pi"] satisfies AgentProvider[])(
    "replaces a submitted user message when a live %s provider-owned id echo arrives without text matching",
    (provider) => {
      const submittedTimestamp = new Date("2025-01-01T15:02:00Z");
      const serverTimestamp = new Date("2025-01-01T15:02:01Z");
      const submitted: StreamItem = {
        kind: "user_message",
        id: "msg_submitted",
        clientMessageId: "msg_submitted",
        text: "same user text",
        timestamp: submittedTimestamp,
        images: [
          {
            id: "image-1",
            mimeType: "image/png",
            storageType: "web-indexeddb",
            storageKey: "image-1",
            createdAt: submittedTimestamp.getTime(),
          },
        ],
        attachments: [
          {
            type: "text",
            mimeType: "text/plain",
            text: "attached context",
            title: "context.txt",
          },
        ],
      };

      const state = reduceStreamUpdate(
        [submitted],
        {
          type: "timeline",
          provider,
          item: {
            type: "user_message",
            text: "server-owned rendered text",
            messageId: "provider-owned-id",
            clientMessageId: "msg_submitted",
          },
        },
        serverTimestamp,
        { source: "live" },
      );

      const userMessages = state.filter((item) => item.kind === "user_message");
      assert.strictEqual(userMessages.length, 1);
      const userMessage = userMessages[0];
      invariant(userMessage?.kind === "user_message");
      assert.strictEqual(userMessage.id, "msg_submitted");
      assert.strictEqual(userMessage.messageId, "provider-owned-id");
      assert.strictEqual(userMessage.text, submitted.text);
      assert.strictEqual(userMessage.timestamp.getTime(), submitted.timestamp.getTime());
      assert.deepStrictEqual(userMessage.images, submitted.images);
      assert.deepStrictEqual(userMessage.attachments, submitted.attachments);
    },
  );

  it("keeps a submitted prompt before assistant output when its canonical echo arrives late", () => {
    const submitted = createUserMessage({
      clientMessageId: "msg_submitted_late_echo",
      text: "continue after compaction",
      timestamp: new Date("2025-01-01T15:02:00Z"),
    });
    const response = applyStreamEvent({
      tail: [submitted],
      head: [],
      event: assistantTimeline("new response", "pi", "response-after-compaction"),
      timestamp: new Date("2025-01-01T15:02:01Z"),
      source: "live",
      timelineCursor: { epoch: "epoch-1", seq: 2 },
    });

    const canonical = applyStreamEvent({
      tail: response.tail,
      head: response.head,
      event: {
        type: "timeline",
        provider: "pi",
        item: {
          type: "user_message",
          text: submitted.text,
          messageId: "provider-owned-late-echo",
          clientMessageId: submitted.clientMessageId,
        },
      },
      timestamp: new Date("2025-01-01T15:02:02Z"),
      source: "live",
      timelineCursor: { epoch: "epoch-1", seq: 1 },
    });

    expect([...canonical.tail, ...canonical.head].map((item) => item.kind)).toEqual([
      "user_message",
      "assistant_message",
    ]);
  });

  it("orders an overtaking canonical prompt before a still-unacknowledged local prompt", () => {
    const local = createUserMessage({
      clientMessageId: "local-held",
      text: "local held prompt",
      timestamp: new Date("2025-01-01T15:02:00Z"),
    });
    const remote = applyStreamEvent({
      tail: [local],
      head: [],
      event: {
        type: "timeline",
        provider: "pi",
        item: { type: "user_message", text: "remote first", messageId: "remote-first" },
      },
      timestamp: new Date("2025-01-01T15:02:01Z"),
      source: "live",
      timelineCursor: { epoch: "epoch-1", seq: 1 },
    });
    const acknowledgedLocal = applyStreamEvent({
      tail: remote.tail,
      head: remote.head,
      event: {
        type: "timeline",
        provider: "pi",
        item: {
          type: "user_message",
          text: local.text,
          messageId: "local-provider-id",
          clientMessageId: local.clientMessageId,
        },
      },
      timestamp: new Date("2025-01-01T15:02:02Z"),
      source: "live",
      timelineCursor: { epoch: "epoch-1", seq: 2 },
    });

    expect(
      [...acknowledgedLocal.tail, ...acknowledgedLocal.head]
        .filter((item) => item.kind === "user_message")
        .map((item) => item.text),
    ).toEqual(["remote first", "local held prompt"]);
  });

  it("replaces one submitted plain-text user message with the next live server user message", () => {
    const submittedTimestamp = new Date("2025-01-01T15:03:00Z");
    const serverTimestamp = new Date("2025-01-01T15:03:01Z");
    const submitted: StreamItem = {
      kind: "user_message",
      id: "msg_submitted",
      clientMessageId: "msg_submitted",
      text: "typed plain text",
      timestamp: submittedTimestamp,
    };

    const state = reduceStreamUpdate(
      [submitted],
      {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "typed plain text",
          messageId: "msg_opencode_provider_owned",
        },
      },
      serverTimestamp,
      { source: "live" },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 1);
    const userMessage = userMessages[0];
    invariant(userMessage?.kind === "user_message");
    assert.strictEqual(userMessage.id, "msg_submitted");
    assert.strictEqual(userMessage.messageId, "msg_opencode_provider_owned");
    assert.strictEqual(userMessage.text, "typed plain text");
    assert.strictEqual(userMessage.timestamp.getTime(), submittedTimestamp.getTime());
  });

  it("replaces a submitted image user message with the next canonical server user message", () => {
    const submittedTimestamp = new Date("2025-01-01T15:03:10Z");
    const image = {
      id: "image-canonical",
      mimeType: "image/png",
      storageType: "web-indexeddb" as const,
      storageKey: "image-canonical",
      createdAt: submittedTimestamp.getTime(),
    };
    const attachment = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      text: "context",
      title: "context.txt",
    };
    const submitted = createUserMessage({
      clientMessageId: "msg_submitted_canonical",
      text: "Analyze this",
      timestamp: submittedTimestamp,
      images: [image],
      attachments: [attachment],
    });

    const state = reduceStreamUpdate(
      [submitted],
      {
        type: "timeline",
        provider: "claude",
        item: {
          type: "user_message",
          text: "server-rendered attachment text",
          messageId: "provider-owned-canonical",
          clientMessageId: submitted.id,
        },
      },
      new Date("2025-01-01T15:03:11Z"),
      {
        source: "canonical",
        timelineCursor: { epoch: "epoch-1", seq: 42 },
      },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 1);
    const userMessage = userMessages[0];
    invariant(userMessage?.kind === "user_message");
    assert.strictEqual(userMessage.id, "msg_submitted_canonical");
    assert.strictEqual(userMessage.messageId, "provider-owned-canonical");
    assert.strictEqual(userMessage.text, "Analyze this");
    assert.strictEqual(userMessage.timestamp.getTime(), submittedTimestamp.getTime());
    assert.deepStrictEqual(userMessage.timelineCursor, { epoch: "epoch-1", seq: 42 });
    assert.deepStrictEqual(userMessage.images, [image]);
    assert.deepStrictEqual(userMessage.attachments, [attachment]);
  });

  it("hydrates attachment-only canonical prompts without an optimistic row", () => {
    const attachment = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      title: "Browser element · button",
      text: "<browser-element>button</browser-element>",
    };
    const state = reduceStreamUpdate(
      [],
      {
        type: "timeline",
        provider: "pi",
        item: {
          type: "user_message",
          text: "",
          messageId: "canonical-attachment-only",
          clientMessageId: "canonical-attachment-only",
          imageCount: 1,
          attachments: [attachment],
        },
      },
      new Date("2025-01-01T15:03:15Z"),
      {
        source: "canonical",
        timelineCursor: { epoch: "epoch-1", seq: 43 },
      },
    );

    expect(state).toEqual([
      {
        kind: "user_message",
        id: "canonical-attachment-only",
        messageId: "canonical-attachment-only",
        clientMessageId: "canonical-attachment-only",
        imageCount: 1,
        text: "",
        timestamp: new Date("2025-01-01T15:03:15Z"),
        timelineCursor: { epoch: "epoch-1", seq: 43 },
        attachments: [attachment],
      },
    ]);
  });

  it("places submitted user messages through the identity producer", () => {
    const submitted = createUserMessage({
      clientMessageId: "msg_append_once",
      text: "append once",
      timestamp: new Date("2025-01-01T15:03:20Z"),
    });
    const headItem: StreamItem = {
      kind: "assistant_message",
      id: "assistant-head",
      text: "streaming",
      timestamp: new Date("2025-01-01T15:03:19Z"),
    };

    const first = upsertUserMessageAcrossStream({
      tail: [],
      head: [headItem],
      message: submitted,
      insert: "head",
      presentation: "existing",
    });
    const second = upsertUserMessageAcrossStream({
      tail: first.tail,
      head: first.head,
      message: submitted,
      insert: "head",
      presentation: "existing",
    });
    assert.deepStrictEqual(first.tail, []);
    assert.deepStrictEqual(first.head, [headItem, submitted]);
    assert.strictEqual(second.changedHead, false);
    assert.strictEqual(second.head, first.head);
  });

  it("hands rich submitted content to its create message without overwriting an earlier user row", () => {
    const timestamp = new Date("2025-01-01T15:03:20Z");
    const submitted = createUserMessage({
      clientMessageId: "client-user",
      text: "",
      timestamp,
      images: [
        {
          id: "image-1",
          mimeType: "image/png",
          storageType: "web-indexeddb",
          storageKey: "image-1",
          createdAt: timestamp.getTime(),
        },
      ],
      attachments: [
        {
          type: "text",
          mimeType: "text/plain",
          text: "Previous conversation",
          title: "Chat history",
          contextKind: "chat_history",
        },
      ],
    });
    const precedingProviderRow: StreamItem = {
      kind: "user_message",
      id: "provider-system-user",
      messageId: "provider-system-user",
      text: "provider setup prompt",
      timestamp: new Date("2025-01-01T15:03:20.500Z"),
    };
    const canonical: StreamItem = {
      kind: "user_message",
      id: "provider-user",
      messageId: "provider-user",
      clientMessageId: "client-user",
      text: "server-rendered attachment text",
      timestamp: new Date("2025-01-01T15:03:21Z"),
    };

    const handedOff = handoffCreatedAgentUserMessageToStream({
      tail: [precedingProviderRow, canonical],
      head: [],
      message: submitted,
    });
    const repeated = handoffCreatedAgentUserMessageToStream({
      tail: handedOff.tail,
      head: handedOff.head,
      message: submitted,
    });

    assert.deepStrictEqual(handedOff.tail, [
      precedingProviderRow,
      {
        kind: "user_message",
        id: "client-user",
        clientMessageId: "client-user",
        messageId: "provider-user",
        text: submitted.text,
        timestamp: submitted.timestamp,
        imageCount: 1,
        images: submitted.images,
        attachments: submitted.attachments,
      },
    ]);
    assert.deepStrictEqual(handedOff.head, []);
    assert.deepStrictEqual(repeated.tail, handedOff.tail);
    assert.deepStrictEqual(repeated.head, handedOff.head);

    const afterNextUser = reduceStreamUpdate(
      handedOff.tail,
      {
        type: "timeline",
        provider: "claude",
        item: {
          type: "user_message",
          text: "Next prompt",
          messageId: "provider-next-user",
        },
      },
      new Date("2025-01-01T15:04:00Z"),
    );
    assert.deepStrictEqual(
      afterNextUser.filter((item) => item.kind === "user_message").map((item) => item.id),
      ["provider-system-user", "client-user", "provider-next-user"],
    );
  });

  it("flushes an interrupted head when its submitted prompt becomes canonical", () => {
    const submitted: StreamItem = {
      kind: "user_message",
      id: "msg_head_submitted",
      clientMessageId: "msg_head_submitted",
      text: "plain text in head",
      timestamp: new Date("2025-01-01T15:03:02Z"),
    };

    const result = applyStreamEvent({
      tail: [],
      head: [submitted],
      event: {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "plain text in head",
          messageId: "provider-owned-head",
        },
      },
      timestamp: new Date("2025-01-01T15:03:03Z"),
      source: "live",
    });

    assert.deepStrictEqual(result.head, []);
    const userMessages = result.tail.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 1);
    assert.strictEqual(userMessages[0]?.id, "msg_head_submitted");
    assert.strictEqual(userMessages[0]?.messageId, "provider-owned-head");
  });

  it("keeps a replacement assistant separate after an interrupted prompt is reconciled", () => {
    const interruptedAssistant: StreamItem = {
      kind: "assistant_message",
      id: "interrupted",
      text: "old answer",
      timestamp: new Date("2025-01-01T15:03:01Z"),
    };
    const submitted = createUserMessage({
      clientMessageId: "msg_interrupt",
      text: "replacement prompt",
      timestamp: new Date("2025-01-01T15:03:02Z"),
    });
    const reconciled = applyStreamEvent({
      tail: [],
      head: [interruptedAssistant, submitted],
      event: {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: submitted.text,
          messageId: "provider-prompt",
          clientMessageId: submitted.clientMessageId,
        },
      },
      timestamp: new Date("2025-01-01T15:03:03Z"),
    });
    const replacement = applyStreamEvent({
      tail: reconciled.tail,
      head: reconciled.head,
      event: {
        type: "timeline",
        provider: "opencode",
        item: { type: "assistant_message", text: "new answer" },
      },
      timestamp: new Date("2025-01-01T15:03:04Z"),
    });

    expect(replacement.tail.map((item) => item.kind)).toEqual([
      "assistant_message",
      "user_message",
    ]);
    expect(replacement.head).toEqual([
      expect.objectContaining({ kind: "assistant_message", text: "new answer" }),
    ]);
  });

  it("replaces multiple submitted user messages in FIFO order", () => {
    const submittedTimestamp = new Date("2025-01-01T15:04:00Z");
    const serverTimestamp = new Date("2025-01-01T15:04:01Z");
    const firstSubmitted: StreamItem = {
      kind: "user_message",
      id: "msg_submitted_1",
      clientMessageId: "msg_submitted_1",
      text: "first typed text",
      timestamp: submittedTimestamp,
    };
    const secondSubmitted: StreamItem = {
      kind: "user_message",
      id: "msg_submitted_2",
      clientMessageId: "msg_submitted_2",
      text: "second typed text",
      timestamp: new Date("2025-01-01T15:04:00.500Z"),
    };

    const afterFirstEcho = reduceStreamUpdate(
      [firstSubmitted, secondSubmitted],
      {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "first server text",
          messageId: "provider-owned-first",
          clientMessageId: "msg_submitted_1",
        },
      },
      serverTimestamp,
      { source: "live" },
    );
    const state = reduceStreamUpdate(
      afterFirstEcho,
      {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "second server text",
          messageId: "provider-owned-second",
          clientMessageId: "msg_submitted_2",
        },
      },
      new Date("2025-01-01T15:04:02Z"),
      { source: "live" },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 2);
    assert.deepStrictEqual(
      userMessages.map((item) => [item.id, item.text, item.messageId]),
      [
        ["msg_submitted_1", "first typed text", "provider-owned-first"],
        ["msg_submitted_2", "second typed text", "provider-owned-second"],
      ],
    );
  });

  it("does not shift later prompts when an earlier submitted prompt has no canonical echo", () => {
    const staleTimestamp = new Date("2025-01-01T15:04:00Z");
    const submittedTimestamp = new Date("2025-01-01T15:04:01Z");
    const stalePrompt: StreamItem = {
      kind: "user_message",
      id: "msg_stale",
      clientMessageId: "msg_stale",
      text: "first prompt without an echo",
      timestamp: staleTimestamp,
    };
    const submittedPrompt: StreamItem = {
      kind: "user_message",
      id: "msg_submitted",
      clientMessageId: "msg_submitted",
      text: "later submitted prompt",
      timestamp: submittedTimestamp,
    };

    const state = reduceStreamUpdate(
      [stalePrompt, submittedPrompt],
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "user_message",
          text: "canonical rendered prompt",
          messageId: "provider-owned-submitted",
          clientMessageId: submittedPrompt.id,
        },
      },
      new Date("2025-01-01T15:04:02Z"),
      { source: "live" },
    );

    assert.deepStrictEqual(state, [
      stalePrompt,
      {
        kind: "user_message",
        id: "msg_submitted",
        clientMessageId: submittedPrompt.id,
        messageId: "provider-owned-submitted",
        text: submittedPrompt.text,
        timestamp: submittedPrompt.timestamp,
      },
    ]);
  });

  it("appends a live server user message when no submitted user message is pending", () => {
    const state = reduceStreamUpdate(
      [],
      {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "resumed session text",
          messageId: "provider-owned-resume",
        },
      },
      new Date("2025-01-01T15:04:03Z"),
      { source: "live" },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 1);
    assert.strictEqual(userMessages[0]?.id, "provider-owned-resume");
  });

  it("appends a server user message after a rewound local row was removed", () => {
    const state = reduceStreamUpdate(
      [],
      {
        type: "timeline",
        provider: "opencode",
        item: {
          type: "user_message",
          text: "future server echo",
          messageId: "provider-owned-after-rewind",
        },
      },
      new Date("2025-01-01T15:04:05Z"),
      { source: "live" },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 1);
    assert.strictEqual(userMessages[0]?.id, "provider-owned-after-rewind");
    assert.strictEqual(userMessages[0]?.text, "future server echo");
  });

  it("keeps canonical repeated user messages distinct during hydration", () => {
    const state = hydrateStreamState(
      [
        {
          event: {
            type: "timeline",
            provider: "codex",
            item: { type: "user_message", text: "repeat", messageId: "native-1" },
          },
          timestamp: new Date("2025-01-01T15:03:00Z"),
        },
        {
          event: {
            type: "timeline",
            provider: "codex",
            item: { type: "user_message", text: "repeat", messageId: "native-2" },
          },
          timestamp: new Date("2025-01-01T15:03:01Z"),
        },
      ],
      { source: "canonical" },
    );

    const userMessages = state.filter((item) => item.kind === "user_message");
    assert.strictEqual(userMessages.length, 2);
    assert.deepStrictEqual(
      userMessages.map((item) => item.id),
      ["native-1", "native-2"],
    );
  });
});

// Daseo delta 157: the daemon's interrupt marker row.
describe("interrupt marker row", () => {
  function timeline(item: Extract<AgentStreamEventPayload, { type: "timeline" }>["item"]) {
    return {
      type: "timeline",
      provider: "claude",
      item,
    } as const satisfies AgentStreamEventPayload;
  }

  it("shows one muted line naming the source and marks the turn's answer canceled", () => {
    const state = hydrateStreamState([
      { event: timeline({ type: "user_message", text: "go" }), timestamp: new Date(1_000) },
      {
        event: timeline({ type: "assistant_message", text: "partial" }),
        timestamp: new Date(2_000),
      },
      {
        event: timeline({
          type: "assistant_message",
          text: "",
          turnOutcome: "canceled",
          interrupt: { source: "escape" },
        }),
        timestamp: new Date(3_000),
      },
    ]);

    expect(state.map((item) => item.kind)).toEqual([
      "user_message",
      "assistant_message",
      "activity_log",
    ]);
    expect(state[1]).toMatchObject({ text: "partial", turnOutcome: "canceled" });
    expect(state[2]).toMatchObject({ activityType: "system", message: "interrupted (esc)" });
  });

  it("says only interrupted when the client did not name a source", () => {
    const state = hydrateStreamState([
      {
        event: timeline({
          type: "assistant_message",
          text: "",
          turnOutcome: "canceled",
          interrupt: { source: null },
        }),
        timestamp: new Date(1_000),
      },
    ]);
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ kind: "activity_log", message: "interrupted" });
  });
});

interface Lanes {
  tail: StreamItem[];
  head: StreamItem[];
}

describe("where a sent message stands", () => {
  const EPOCH = "epoch-1";
  const sentAt = (second: number) => new Date(Date.UTC(2026, 11, 26, 0, 0, second));
  const read = ({ tail, head }: Lanes) =>
    [...tail, ...head].map((item) => ("text" in item ? item.text : item.id));
  const send = (lanes: Lanes, text: string, second: number): Lanes =>
    appendSubmittedUserMessage({
      ...lanes,
      message: createUserMessage({
        clientMessageId: `client-${text}`,
        text,
        steering: true,
        timestamp: sentAt(second),
      }),
    });
  const receive = (lanes: Lanes, event: AgentStreamEventPayload, seq: number): Lanes =>
    applyStreamEvent({
      ...lanes,
      event,
      timestamp: sentAt(seq),
      source: "live",
      timelineCursor: { epoch: EPOCH, seq },
    });
  const recorded = (text: string): AgentStreamEventPayload => ({
    type: "timeline",
    provider: "pi",
    item: {
      type: "user_message",
      text,
      messageId: `provider-${text}`,
      clientMessageId: `client-${text}`,
      steering: true,
    },
  });
  const tool = (callId: string, status: CanonicalToolStatus = "completed") =>
    canonicalToolTimeline({ provider: "pi", callId, name: "bash", status });
  const empty: Lanes = { tail: [], head: [] };

  it("puts a confirmed message behind the output that was there, not above a stale message", () => {
    let lanes = send(empty, "stale", 1);
    lanes = receive(lanes, tool("one"), 2);
    lanes = receive(lanes, tool("two"), 3);
    lanes = send(lanes, "new", 4);
    lanes = receive(lanes, recorded("new"), 5);
    expect(read(lanes)).toEqual(["stale", "agent_tool_one", "agent_tool_two", "new"]);
    lanes = receive(lanes, tool("three"), 6);
    lanes = receive(lanes, recorded("stale"), 7);
    expect(read(lanes)).toEqual([
      "agent_tool_one",
      "agent_tool_two",
      "new",
      "agent_tool_three",
      "stale",
    ]);
  });

  it("keeps a stale message above a newer one when it stands at the end", () => {
    let lanes = receive(empty, tool("one"), 1);
    lanes = send(lanes, "stale", 2);
    lanes = send(lanes, "new", 3);
    lanes = receive(lanes, recorded("new"), 4);
    expect(read(lanes)).toEqual(["agent_tool_one", "stale", "new"]);
  });

  it("keeps two messages in the order he sent them while the first is confirmed", () => {
    let lanes = receive(empty, assistantTimeline("Hello ", "pi", "m1"), 1);
    lanes = send(lanes, "first", 2);
    lanes = send(lanes, "second", 3);
    lanes = receive(lanes, tool("one"), 4);
    lanes = receive(lanes, recorded("first"), 5);
    expect(read(lanes)).toEqual(["Hello ", "agent_tool_one", "first", "second"]);
    lanes = receive(lanes, recorded("second"), 6);
    expect(read(lanes)).toEqual(["Hello ", "agent_tool_one", "first", "second"]);
  });

  it("extends the text above every message that is still pending", () => {
    let lanes = receive(empty, assistantTimeline("Hello ", "pi", "m1"), 1);
    lanes = send(lanes, "first", 2);
    lanes = send(lanes, "second", 3);
    lanes = receive(lanes, assistantTimeline("world", "pi", "m1"), 4);
    expect(read(lanes)).toEqual(["Hello world", "first", "second"]);
    lanes = receive(lanes, recorded("first"), 5);
    lanes = receive(lanes, recorded("second"), 6);
    expect(read(lanes)).toEqual(["Hello world", "first", "second"]);
  });

  it("extends a thought above a pending message", () => {
    let lanes = receive(empty, reasoningTimeline("Think", "pi"), 1);
    lanes = send(lanes, "first", 2);
    lanes = receive(lanes, reasoningTimeline("ing", "pi"), 3);
    expect(read(lanes)).toEqual(["Thinking", "first"]);
  });

  it("starts a new block for text that follows a recorded message", () => {
    let lanes = receive(empty, assistantTimeline("Hello ", "pi", "m1"), 1);
    lanes = receive(lanes, recorded("other device"), 2);
    lanes = receive(lanes, assistantTimeline("world", "pi", "m1"), 3);
    expect(read(lanes)).toEqual(["Hello ", "other device", "world"]);
  });

  it("places a message by where a row began, not by its last update", () => {
    let lanes = receive(empty, tool("long", "running"), 1);
    lanes = send(lanes, "sent", 2);
    lanes = receive(lanes, tool("long"), 4);
    lanes = receive(lanes, recorded("sent"), 3);
    expect(read(lanes)).toEqual(["agent_tool_long", "sent"]);

    let text = receive(empty, assistantTimeline("before ", "pi", "m1"), 10);
    text = send(text, "sent", 11);
    text = receive(text, assistantTimeline("after", "pi", "m1"), 12);
    text = receive(text, recorded("sent"), 11);
    expect(read(text)).toEqual(["before after", "sent"]);
    // The cursor itself still names the last update; history paging and forks rely on it.
    expect(text.tail[0]?.timelineCursor).toEqual({ epoch: EPOCH, seq: 12 });
  });

  it("marks a live message from another device as sent into the turn", () => {
    const lanes = receive(empty, recorded("other device"), 1);
    expect(lanes.tail[0]).toMatchObject({ kind: "user_message", steering: true });
  });

  it("marks the answer before a steering message canceled when the turn is", () => {
    let lanes = receive(empty, assistantTimeline("partial", "pi", "m1"), 1);
    lanes = receive(lanes, recorded("steer"), 2);
    lanes = applyStreamEvent({
      ...lanes,
      event: { type: "turn_canceled", provider: "pi", reason: "interrupted" },
      timestamp: sentAt(3),
    });
    expect(lanes.tail[0]).toMatchObject({ text: "partial", turnOutcome: "canceled" });
  });
});
