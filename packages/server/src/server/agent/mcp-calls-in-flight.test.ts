import { EventEmitter } from "node:events";
import { expect, test } from "vitest";
import { McpCallsInFlight } from "./mcp-calls-in-flight.js";

class FakeResponse extends EventEmitter {
  public ended = false;
  public end(): void {
    this.ended = true;
    this.emit("close");
  }
}

const call = (id: number) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "browser_click", arguments: {} },
});
const cancel = (requestId: number) => ({
  jsonrpc: "2.0",
  method: "notifications/cancelled",
  params: { requestId, reason: "stopped" },
});
const agent = { callerAgentId: "agent-1", callerIsAgentItself: true };

test("a cancellation ends only the call it names, of the same caller", () => {
  const calls = new McpCallsInFlight();
  const [mine, sibling, otherAgent, credentialTool] = [1, 2, 3, 4].map(() => new FakeResponse());
  calls.receive(agent, call(1), mine);
  calls.receive(agent, call(2), sibling);
  calls.receive({ ...agent, callerAgentId: "agent-2" }, call(1), otherAgent);
  calls.receive({ ...agent, callerIsAgentItself: false }, call(1), credentialTool);
  calls.receive(agent, cancel(1), new FakeResponse());
  expect([mine, sibling, otherAgent, credentialTool].map((response) => response.ended)).toEqual([
    true,
    false,
    false,
    false,
  ]);
});

test("a finished call is forgotten, and an ambiguous cancellation ends nothing", () => {
  const calls = new McpCallsInFlight();
  const finished = new FakeResponse();
  calls.receive(agent, call(1), finished);
  finished.emit("close");
  calls.receive(agent, cancel(1), new FakeResponse());
  expect(finished.ended).toBe(false);

  const [first, second] = [new FakeResponse(), new FakeResponse()];
  calls.receive(agent, call(7), first);
  calls.receive(agent, call(7), second);
  calls.receive(agent, cancel(7), new FakeResponse());
  expect([first.ended, second.ended]).toEqual([false, false]);
});
