import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  BROWSER_AUTOMATION_COMMAND_NAMES,
  type BrowserAutomationExecuteRequest,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";

const TAB = { browserId: "11111111-1111-4111-8111-111111111111" };
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Daseo delta 175 over real HTTP: the MCP client, the daemon's endpoint, and a fake browser host. */
describe("one agent's browser calls through the MCP endpoint", () => {
  let context: DaemonTestContext;
  let cwd: string;
  let clients: Client[];
  let agentId: string;
  let sent: BrowserAutomationExecuteRequest[];

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "paseo-mcp-cancel-"));
    context = await createDaemonTestContext({ browserToolsEnabled: true });
    agentId = (await context.client.createAgent({ provider: "codex", cwd })).id;
    clients = [];
    sent = [];
    context.daemon.daemon.browserToolsBroker.registerClient({
      id: "host",
      hostKind: "desktop app",
      supportedCommands: BROWSER_AUTOMATION_COMMAND_NAMES,
      sendBrowserAutomationRequest: (request) => {
        sent.push(request);
      },
    });
  });

  afterEach(async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
    await context.cleanup();
    await rm(cwd, { recursive: true, force: true });
  });

  async function connect(): Promise<Client> {
    const client = new Client({ name: "test", version: "1" });
    clients.push(client);
    const url = new URL(`http://127.0.0.1:${context.daemon.port}/mcp/agents`);
    url.searchParams.set("callerAgentId", agentId);
    await client.connect(new StreamableHTTPClientTransport(url));
    return client;
  }

  const sentCommands = () => sent.map((request) => request.command.command);

  function answer(index: number): void {
    const requestId = sent[index]?.requestId;
    if (!requestId) throw new Error(`No browser command ${index} was sent`);
    context.daemon.daemon.browserToolsBroker.receiveResponse({
      type: "browser.automation.execute.response",
      payload: {
        requestId,
        ok: true,
        result: { command: "wait", ...TAB, matched: "text" },
      },
    });
  }

  test("calls sent together reach the browser in issued order, whatever their size", async () => {
    const client = await connect();
    const rounds = 20;
    const orders = new Set<string>();
    for (let round = 0; round < rounds; round += 1) {
      sent.length = 0;
      const value = "x".repeat(round % 3 === 0 ? 90_000 : 10);
      const calls = [
        client.callTool({ name: "browser_fill", arguments: { ...TAB, ref: "@e1", value } }),
        client.callTool({ name: "browser_click", arguments: { ...TAB, ref: "@e1" } }),
        client.callTool({ name: "browser_snapshot", arguments: { ...TAB } }),
      ];
      for (let index = 0; index < calls.length; index += 1) {
        await expect.poll(() => sent.length, { interval: 1 }).toBe(index + 1);
        answer(index);
      }
      await Promise.all(calls);
      orders.add(sentCommands().join(" "));
    }
    expect([...orders]).toEqual(["fill click snapshot"]);
  });

  // The client of a pre-2026 connection cancels by POSTing `notifications/cancelled`, not by
  // closing the call's own request.
  test.each([{ how: "aborts it" }, { how: "runs out of time" }])(
    "a call waiting its turn is never run when the caller $how",
    async ({ how }) => {
      const client = await connect();
      const wait = client.callTool({
        name: "browser_wait",
        arguments: { ...TAB, text: "Never", timeoutMs: 30_000 },
      });
      const caller = new AbortController();
      const click = client
        .callTool(
          { name: "browser_click", arguments: { ...TAB, ref: "@e1" } },
          undefined,
          how === "aborts it" ? { signal: caller.signal } : { timeout: 600 },
        )
        .then(
          () => "answered",
          () => "given up",
        );
      await settle(300);
      expect(sentCommands()).toEqual(["wait"]);
      caller.abort();
      expect(await click).toBe("given up");
      await settle(200);

      answer(0);
      await wait;
      await settle(300);
      expect(sentCommands()).toEqual(["wait"]);
    },
  );
});
