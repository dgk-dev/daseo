import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  isJSONRPCRequest,
  type CallToolRequest,
  type CallToolResult,
  type JSONRPCMessage,
  type ServerNotification,
  type ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";

import { addModelVisibleStructuredContent } from "./tools/paseo-tool-serialization.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./tools/paseo-tools.js";
import type {
  PaseoToolCatalog,
  PaseoToolExecutionContext,
  PaseoToolResult,
} from "./tools/types.js";

export type AgentMcpServerOptions = PaseoToolHostDependencies;

type McpToolContext = RequestHandlerExtra<ServerRequest, ServerNotification>;
type ToolCallHandler = (
  request: CallToolRequest,
  context: McpToolContext,
) => CallToolResult | Promise<CallToolResult>;

function toMcpToolResult(result: PaseoToolResult): CallToolResult {
  const modelVisibleResult = addModelVisibleStructuredContent(result);
  return {
    content: modelVisibleResult.content as CallToolResult["content"],
    ...(modelVisibleResult.structuredContent !== undefined
      ? {
          structuredContent:
            modelVisibleResult.structuredContent as CallToolResult["structuredContent"],
        }
      : {}),
    ...(modelVisibleResult.isError !== undefined ? { isError: modelVisibleResult.isError } : {}),
  };
}

/**
 * Gives a tool's normalizeInput the raw tools/call arguments before McpServer
 * validates them against the inputSchema it advertises. The SDK validates and
 * advertises from the same schema object, so renaming a sent argument has to
 * happen before the request reaches it (Daseo delta 129).
 */
function normalizeToolCallMessage(
  message: JSONRPCMessage,
  catalog: PaseoToolCatalog,
): JSONRPCMessage {
  if (!isJSONRPCRequest(message) || message.method !== "tools/call") {
    return message;
  }
  const params = message.params;
  const name = params?.name;
  if (typeof name !== "string" || !params || !("arguments" in params)) {
    return message;
  }
  const normalizeInput = catalog.getTool(name)?.normalizeInput;
  if (!normalizeInput) {
    return message;
  }
  return { ...message, params: { ...params, arguments: normalizeInput(params.arguments) } };
}

class AgentMcpServer extends McpServer {
  /** The calls whose arguments passed their inputSchema, by the context the SDK gives each call. */
  private readonly accepted = new WeakSet<object>();

  public constructor(private readonly catalog: PaseoToolCatalog) {
    super({ name: "agent-mcp", version: "2.0.0" });
    this.installRefusalHook();
  }

  /** Registers every tool of the catalog. */
  public registerCatalog(): void {
    for (const tool of this.catalog.tools.values()) {
      this.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
        },
        async (args: unknown, context?: McpToolContext) => {
          if (context) this.accepted.add(context);
          return toMcpToolResult(
            await this.catalog.executeTool(tool.name, args, toExecutionContext(context)),
          );
        },
      );
    }
  }

  /**
   * Daseo delta 176: McpServer validates a call's arguments itself and answers a refusal without
   * the tool ever hearing of it. Its tools/call handler is installed through the public
   * setRequestHandler when the first tool is registered; wrapping it there tells the tool
   * (onInputRefused) and leaves validation and the refusal's text to the SDK.
   */
  private installRefusalHook(): void {
    const install = this.server.setRequestHandler.bind(this.server) as (
      schema: unknown,
      handler: ToolCallHandler,
    ) => void;
    const setRequestHandler = (schema: unknown, handler: ToolCallHandler): void =>
      install(schema, schema === CallToolRequestSchema ? this.reportingRefusals(handler) : handler);
    Object.assign(this.server, { setRequestHandler });
  }

  private reportingRefusals(handler: ToolCallHandler): ToolCallHandler {
    return async (request, context) => {
      const result = await handler(request, context);
      if (!this.accepted.has(context)) {
        const { name, arguments: input } = request.params;
        await this.catalog.getTool(name)?.onInputRefused?.(input, toExecutionContext(context));
      }
      return result;
    };
  }

  public override async connect(transport: Transport): Promise<void> {
    await super.connect(transport);
    // connect() installed the protocol's receiver; wrap it so tools/call arguments are
    // normalized first. Transports deliver messages only after connect resolves.
    const deliver = transport.onmessage;
    if (!deliver) {
      return;
    }
    const catalog = this.catalog;
    // Transports are plain callback holders with no addEventListener (as in bootstrap).
    const onmessage: Transport["onmessage"] = (message, extra) =>
      deliver(normalizeToolCallMessage(message, catalog), extra);
    Object.assign(transport, { onmessage });
  }
}

/**
 * Daseo delta 175: a progress notification for a caller that asked for them (Pi's MCP adapter
 * restarts its 60 s request timeout on each), so a call waiting its turn is not given up and then
 * run with nobody waiting for it.
 */
function progressKeepAlive(context: McpToolContext | undefined): (() => void) | undefined {
  const progressToken = context?._meta?.progressToken;
  if (!context || progressToken === undefined) {
    return undefined;
  }
  let progress = 0;
  return () => {
    progress += 1;
    void context
      .sendNotification({ method: "notifications/progress", params: { progressToken, progress } })
      .catch(() => undefined);
  };
}

function toExecutionContext(context: McpToolContext | undefined): PaseoToolExecutionContext {
  return { signal: context?.signal, keepAlive: progressKeepAlive(context) };
}

export async function createAgentMcpServer(options: AgentMcpServerOptions): Promise<McpServer> {
  const catalog = await createPaseoToolCatalog(options);
  const server = new AgentMcpServer(catalog);
  server.registerCatalog();
  return server;
}
