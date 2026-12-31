import { describe, expect, it } from "vitest";
import { ServerInfoStatusPayloadSchema, SessionInboundMessageSchema } from "./messages.js";

const request = {
  type: "fetch_agent_timeline_request",
  agentId: "agent-1",
  requestId: "r1",
  direction: "after",
  cursor: { epoch: "e1", seq: 20 },
  limit: 40,
  projection: "projected",
};

describe("timeline page request options", () => {
  it("parses a request from an older client unchanged", () => {
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  });

  it("keeps the overflow answer and the background mark", () => {
    const extended = { ...request, overflow: "tail", background: true };
    expect(SessionInboundMessageSchema.parse(extended)).toEqual(extended);
  });

  it("accepts a daemon with and without background pages", () => {
    const info = { status: "server_info", serverId: "s1", features: {} };
    expect(ServerInfoStatusPayloadSchema.parse(info).features?.backgroundTimelineFetch).toBe(
      undefined,
    );
    expect(
      ServerInfoStatusPayloadSchema.parse({ ...info, features: { backgroundTimelineFetch: true } })
        .features?.backgroundTimelineFetch,
    ).toBe(true);
  });
});
