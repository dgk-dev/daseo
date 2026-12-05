import { describe, expect, it } from "vitest";
import { formatAgentInterruptLabel, normalizeAgentInterruptSource } from "./agent-interrupt.js";
import { SessionInboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

// Daseo delta 157: interrupt source on the cancel request and the interrupt marker row.
describe("cancel_agent_request source", () => {
  it("parses a request from an older client without source", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "cancel_agent_request",
      agentId: "agent-1",
      requestId: "req-1",
    });
    expect(parsed).toEqual({
      type: "cancel_agent_request",
      agentId: "agent-1",
      requestId: "req-1",
    });
  });

  it("keeps a known source and accepts a value this daemon does not know", () => {
    const known = SessionInboundMessageSchema.parse({
      type: "cancel_agent_request",
      agentId: "agent-1",
      source: "escape",
    });
    expect(known).toMatchObject({ source: "escape" });
    const future = SessionInboundMessageSchema.parse({
      type: "cancel_agent_request",
      agentId: "agent-1",
      source: "gesture",
    });
    expect(future).toMatchObject({ source: "gesture" });
  });
});

describe("normalizeAgentInterruptSource", () => {
  it("maps absent to null and unknown to other", () => {
    expect(normalizeAgentInterruptSource(undefined)).toBeNull();
    expect(normalizeAgentInterruptSource("")).toBeNull();
    expect(normalizeAgentInterruptSource("escape")).toBe("escape");
    expect(normalizeAgentInterruptSource("gesture")).toBe("other");
  });

  it("formats the conversation line", () => {
    expect(formatAgentInterruptLabel("escape")).toBe("interrupted (esc)");
    expect(formatAgentInterruptLabel("button")).toBe("interrupted (button)");
    expect(formatAgentInterruptLabel(null)).toBe("interrupted");
  });
});

function timelineMessage(item: Record<string, unknown>) {
  return {
    type: "session",
    message: {
      type: "agent_stream",
      payload: {
        agentId: "agent-1",
        timestamp: "2026-12-06T01:35:19.000Z",
        seq: 7,
        epoch: "epoch-1",
        event: { type: "timeline", provider: "claude", turnId: "turn-1", item },
      },
    },
  };
}

describe("interrupt marker row", () => {
  it("validates the marker row an app receives", () => {
    const result = validateWSOutboundMessage(
      timelineMessage({
        type: "assistant_message",
        text: "",
        turnOutcome: "canceled",
        interrupt: { source: "escape" },
      }),
    );
    expect(result.success).toBe(true);
  });

  it("validates a marker without a source and an assistant row without a marker", () => {
    expect(
      validateWSOutboundMessage(
        timelineMessage({
          type: "assistant_message",
          text: "",
          turnOutcome: "canceled",
          interrupt: { source: null },
        }),
      ).success,
    ).toBe(true);
    expect(
      validateWSOutboundMessage(timelineMessage({ type: "assistant_message", text: "hi" })).success,
    ).toBe(true);
  });
});
