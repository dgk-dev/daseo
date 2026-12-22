import { isJSONRPCNotification, isJSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";

interface McpCaller {
  callerAgentId: string | undefined;
  /** The connection the daemon gave the agent, as opposed to another tool's own connection. */
  callerIsAgentItself: boolean;
}

/** The HTTP response a call will be answered on. */
interface McpCallResponse {
  end(): unknown;
  once(event: "close", listener: () => void): unknown;
}

/**
 * Daseo delta 175. An MCP client that gives a call up (the user stopped the agent, or the request
 * timed out) POSTs `notifications/cancelled` and leaves the call's own request open. The agent MCP
 * endpoint is stateless, so that POST reaches a server that knows nothing of the call. This keeps
 * the responses of the calls in flight, and a cancellation ends the one it names; the endpoint's
 * close handling then aborts the call's signal, as it does when the client disconnects.
 *
 * Request ids are unique per client only. An agent has one connection of its own; the credential
 * tools open more, whose ids may collide. Two calls that a cancellation could mean are both left
 * alone: those tools close their connection when they give up.
 */
export class McpCallsInFlight {
  private readonly responsesByCall = new Map<string, Set<McpCallResponse>>();

  /** Notes the call a request body carries, or ends the call its cancellation names. */
  public receive(caller: McpCaller, body: unknown, response: McpCallResponse): void {
    if (!caller.callerAgentId) return;
    if (isJSONRPCRequest(body) && body.method === "tools/call") {
      this.track(callKey(caller, body.id), response);
      return;
    }
    if (isJSONRPCNotification(body) && body.method === "notifications/cancelled") {
      const responses = this.responsesByCall.get(callKey(caller, body.params?.requestId));
      if (responses?.size === 1) {
        for (const pending of responses) pending.end();
      }
    }
  }

  private track(key: string, response: McpCallResponse): void {
    const responses = this.responsesByCall.get(key) ?? new Set();
    this.responsesByCall.set(key, responses);
    responses.add(response);
    response.once("close", () => {
      responses.delete(response);
      if (responses.size === 0) this.responsesByCall.delete(key);
    });
  }
}

function callKey(caller: McpCaller, requestId: unknown): string {
  return JSON.stringify([caller.callerAgentId, caller.callerIsAgentItself, requestId]);
}
