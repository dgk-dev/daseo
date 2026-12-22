#!/usr/bin/env node
// A minimal ACP agent for the browser E2E: it writes the MCP servers the daemon hands it to
// PASEO_E2E_MCP_CONFIG_PATH and ends every turn at once. The test then connects exactly as an agent
// does, with the token only the daemon's own agents get.
import fs from "node:fs";
import process from "node:process";
import readline from "node:readline";

const handlers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    agentCapabilities: { mcpCapabilities: { http: true } },
    authMethods: [],
  }),
  "session/new": ({ mcpServers }) => {
    if (mcpServers.length > 0) {
      fs.writeFileSync(process.env.PASEO_E2E_MCP_CONFIG_PATH, JSON.stringify(mcpServers), {
        mode: 0o600,
      });
    }
    return {
      sessionId: `mcp-config-${process.pid}`,
      models: { currentModelId: "none", availableModels: [{ modelId: "none", name: "None" }] },
    };
  },
  "session/prompt": () => ({ stopReason: "end_turn" }),
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined || !message.method) return;
  const handler = handlers[message.method];
  const answer = handler
    ? { result: handler(message.params) }
    : { error: { code: -32601, message: `Unsupported method ${message.method}` } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, ...answer })}\n`);
});
