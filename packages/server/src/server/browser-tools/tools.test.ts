import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { BrowserToolsBroker, BrowserToolsExecuteInput } from "./broker.js";
import type { BrowserToolsResponsePayload } from "./errors.js";
import { registerBrowserTools, type RegisterBrowserToolsOptions } from "./tools.js";
import { serializePaseoToolInputParameters } from "../agent/tools/paseo-tool-serialization.js";
import type {
  PaseoToolConfig,
  PaseoToolExecutionContext,
  PaseoToolResult,
} from "../agent/tools/types.js";

const BROWSER_ID = "11111111-1111-4111-8111-111111111111";
const POPUP_BROWSER_ID = "22222222-2222-4222-8222-222222222222";
const BROWSER_ID_MESSAGE =
  "browserId must be a real id returned by browser_new_tab or browser_list_tabs";
const WAIT_CONDITION_MESSAGE =
  "browser_wait requires one condition (text, url, selector, script, load, download, or settled), or timeoutMs alone to pause";
const HTTP_URL_MESSAGE = "URL must use http/https only";
const WORKSPACE_CONTEXT_MESSAGE =
  "This browser tool needs a workspace. Start the agent from a Daseo workspace before calling browser_new_tab or browser_list_tabs.";

interface RegisteredTool {
  config: PaseoToolConfig;
  handler: (args: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult>;
}

class FakeBrowserBroker {
  public readonly calls: BrowserToolsExecuteInput[] = [];
  private readonly queued: BrowserToolsResponsePayload[] = [];

  public constructor(private response: BrowserToolsResponsePayload = listTabsPayload()) {}

  public setResponse(response: BrowserToolsResponsePayload): void {
    this.response = response;
  }

  /** Answers the next calls in order, then falls back to the set response. */
  public queueResponses(...responses: BrowserToolsResponsePayload[]): void {
    this.queued.push(...responses);
  }

  public async execute(input: BrowserToolsExecuteInput): Promise<BrowserToolsResponsePayload> {
    this.calls.push(input);
    return this.queued.shift() ?? this.response;
  }
}

class BrowserToolHarness {
  public readonly broker = new FakeBrowserBroker();
  private readonly tools = new Map<string, RegisteredTool>();

  public constructor(
    private readonly callerAgent: ReturnType<RegisterBrowserToolsOptions["resolveCallerAgent"]> = {
      id: "agent-1",
      cwd: "/repo",
      workspaceId: "wks_workspace_a",
    },
    private readonly callerAgentId: string | null = "agent-1",
    callerIsAgentItself = false,
  ) {
    registerBrowserTools({
      registerTool: (name, config, handler) => {
        this.tools.set(name, { config, handler });
      },
      broker: this.broker as Pick<BrowserToolsBroker, "execute">,
      ...(this.callerAgentId ? { callerAgentId: this.callerAgentId } : {}),
      ...(callerIsAgentItself ? { callerIsAgentItself } : {}),
      resolveCallerAgent: () => this.callerAgent,
    });
  }

  /** Validates as the tool catalog does: normalizeInput first, then the input schema. */
  public validate(name: string, input: unknown) {
    const { config } = this.get(name);
    return schemaFor(config.inputSchema).safeParse(normalizedInput(config, input));
  }

  public async execute(name: string, input: unknown): Promise<PaseoToolResult> {
    const { config, handler } = this.get(name);
    const parsed = schemaFor(config.inputSchema).parse(normalizedInput(config, input));
    return handler(parsed, {});
  }

  public config(name: string): PaseoToolConfig {
    return this.get(name).config;
  }

  public toolNames(): string[] {
    return Array.from(this.tools.keys());
  }

  public description(name: string): string {
    return this.get(name).config.description ?? "";
  }

  private get(name: string): RegisteredTool {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Tool not registered: ${name}`);
    }
    return tool;
  }
}

/** Whether a validation failed for other reasons than an unknown `parameter`. */
function takesParameter(validated: z.ZodSafeParseResult<unknown>, parameter: string): boolean {
  if (validated.success) return true;
  const unknown = `does not take "${parameter}"`;
  return !validated.error.issues.some((issue) => issue.message.includes(unknown));
}

function normalizedInput(config: PaseoToolConfig, input: unknown): unknown {
  return config.normalizeInput ? config.normalizeInput(input) : input;
}

function schemaFor(inputSchema: PaseoToolConfig["inputSchema"]): z.ZodType {
  if (!inputSchema) {
    return z.object({}).passthrough();
  }
  if (typeof (inputSchema as { safeParse?: unknown }).safeParse === "function") {
    return inputSchema as z.ZodType;
  }
  return z.object(inputSchema as z.ZodRawShape).passthrough();
}

function listTabsPayload(): Extract<BrowserToolsResponsePayload, { ok: true }> {
  return {
    requestId: "req-list-tabs",
    ok: true,
    result: {
      command: "list_tabs",
      tabs: [
        {
          browserId: BROWSER_ID,
          url: "https://example.com",
          title: "Example",
          isActive: true,
          isLoading: false,
        },
      ],
    },
  };
}

function newTabPayload(): Extract<BrowserToolsResponsePayload, { ok: true }> {
  return {
    requestId: "req-new-tab",
    ok: true,
    result: {
      command: "new_tab",
      browserId: BROWSER_ID,
      workspaceId: "wks_workspace_a",
      url: "https://example.com",
    },
  };
}

function snapshotPayload(): Extract<BrowserToolsResponsePayload, { ok: true }> {
  return {
    requestId: "req-snapshot",
    ok: true,
    result: {
      command: "snapshot",
      browserId: BROWSER_ID,
      workspaceId: "wks_workspace_a",
      url: "https://example.com",
      title: "Example",
      format: "aria-yaml",
      snapshot: '- document "Example"\n  - button "Save" [ref=@e1]',
      truncated: false,
      stats: { nodeCount: 2, refCount: 1, textLength: 50 },
    },
  };
}

function screenshotPayload(): Extract<BrowserToolsResponsePayload, { ok: true }> {
  return {
    requestId: "req-screenshot",
    ok: true,
    result: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
      width: 800,
      height: 600,
    },
  };
}

const routedToolCases = [
  {
    name: "click",
    toolName: "browser_click",
    input: { browserId: BROWSER_ID, ref: "@e2" },
    command: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e2",
        button: "left",
        doubleClick: false,
        modifiers: [],
      },
    },
    payload: {
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e2" },
    },
    content: [{ type: "text", text: "Clicked browser element @e2." }],
  },
  {
    name: "click with its effect (delta 100)",
    toolName: "browser_click",
    input: { browserId: BROWSER_ID, ref: "@e2" },
    command: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e2",
        button: "left",
        doubleClick: false,
        modifiers: [],
      },
    },
    payload: {
      requestId: "req-click",
      ok: true,
      result: {
        command: "click",
        browserId: BROWSER_ID,
        ref: "@e2",
        effect: "navigation started to https://example.com/next",
      },
    },
    content: [
      {
        type: "text",
        text: "Clicked browser element @e2: navigation started to https://example.com/next.",
      },
    ],
  },
  {
    name: "Enter on a ref with its effect (delta 100)",
    toolName: "browser_keypress",
    input: { browserId: BROWSER_ID, ref: "@e2", key: "Enter" },
    command: { command: "keypress", args: { browserId: BROWSER_ID, ref: "@e2", key: "Enter" } },
    payload: {
      requestId: "req-keypress",
      ok: true,
      result: {
        command: "keypress",
        browserId: BROWSER_ID,
        key: "Enter",
        ref: "@e2",
        effect: "no change seen within 500 ms",
      },
    },
    content: [
      {
        type: "text",
        text: "Pressed Enter on browser element @e2: no change seen within 500 ms.",
      },
    ],
  },
  {
    name: "click options",
    toolName: "browser_click",
    input: {
      browserId: BROWSER_ID,
      ref: "@e2",
      button: "right",
      doubleClick: true,
      modifiers: ["Control", "Shift"],
    },
    command: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e2",
        button: "right",
        doubleClick: true,
        modifiers: ["Control", "Shift"],
      },
    },
    payload: {
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e2" },
    },
    content: [{ type: "text", text: "Clicked browser element @e2." }],
  },
  {
    name: "fill",
    toolName: "browser_fill",
    input: { browserId: BROWSER_ID, ref: "@e1", value: "Ada" },
    command: { command: "fill", args: { browserId: BROWSER_ID, ref: "@e1", value: "Ada" } },
    payload: {
      requestId: "req-fill",
      ok: true,
      result: { command: "fill", browserId: BROWSER_ID, ref: "@e1" },
    },
    content: [{ type: "text", text: "Filled browser element @e1." }],
  },
  {
    name: "type",
    toolName: "browser_type",
    input: { browserId: BROWSER_ID, ref: "@e1", text: "Ada" },
    command: { command: "type", args: { browserId: BROWSER_ID, ref: "@e1", text: "Ada" } },
    payload: {
      requestId: "req-type",
      ok: true,
      result: { command: "type", browserId: BROWSER_ID, ref: "@e1" },
    },
    content: [{ type: "text", text: "Typed into browser element @e1." }],
  },
  {
    name: "type sent as keys",
    toolName: "browser_type",
    input: { browserId: BROWSER_ID, text: "j" },
    command: { command: "type", args: { browserId: BROWSER_ID, text: "j" } },
    payload: {
      requestId: "req-type-keys",
      ok: true,
      result: { command: "type", browserId: BROWSER_ID, keysTo: 'the focused button "Go"' },
    },
    content: [
      {
        type: "text",
        text: 'Sent the text as key presses to the focused button "Go", which takes no text itself.',
      },
    ],
  },
  {
    name: "keypress",
    toolName: "browser_keypress",
    input: { browserId: BROWSER_ID, key: "Enter" },
    command: { command: "keypress", args: { browserId: BROWSER_ID, key: "Enter" } },
    payload: {
      requestId: "req-keypress",
      ok: true,
      result: { command: "keypress", browserId: BROWSER_ID, key: "Enter" },
    },
    content: [{ type: "text", text: "Pressed Enter in the browser." }],
  },
  {
    name: "back",
    toolName: "browser_back",
    input: { browserId: BROWSER_ID },
    command: { command: "back", args: { browserId: BROWSER_ID } },
    payload: {
      requestId: "req-back",
      ok: true,
      result: { command: "back", browserId: BROWSER_ID },
    },
    content: [{ type: "text", text: "Browser back complete." }],
  },
  {
    name: "screenshot",
    toolName: "browser_screenshot",
    input: { browserId: BROWSER_ID },
    command: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: false } },
    payload: screenshotPayload(),
    content: [
      { type: "text", text: "Captured browser screenshot (800x600)." },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    structuredResult: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      width: 800,
      height: 600,
    },
  },
  {
    name: "logs",
    toolName: "browser_logs",
    input: { browserId: BROWSER_ID },
    command: { command: "logs", args: { browserId: BROWSER_ID, maxEntries: 50 } },
    payload: {
      requestId: "req-logs",
      ok: true,
      result: {
        command: "logs",
        browserId: BROWSER_ID,
        console: [{ level: "info", message: "ready", timestamp: 10 }],
        network: [
          {
            url: "https://example.com/app.js",
            type: "script",
            startTime: 1,
            duration: 2,
          },
        ],
      },
    },
    content: [
      {
        type: "text",
        text: [
          "Read 1 console log and 1 network entry.",
          "Console:",
          "- 1970-01-01T00:00:00.010Z info: ready",
          "Network:",
          "- - https://example.com/app.js (script, 2ms) start=1",
        ].join("\n"),
      },
    ],
  },
  {
    name: "screenshot of a tab that follows its pane",
    toolName: "browser_screenshot",
    input: { browserId: BROWSER_ID },
    command: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: false } },
    payload: {
      requestId: "req-follows-pane",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_ID,
        mimeType: "image/png",
        dataBase64: "iVBORw0KGgo=",
        width: 912,
        height: 640,
        followsPane: { width: 912, height: 640 },
      },
    },
    content: [
      {
        type: "text",
        text: "Captured browser screenshot (912x640). The tab is shown in a pane in Responsive mode, so its viewport follows the visible pane (912x640); browser_resize gives it a fixed size.",
      },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    structuredResult: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      width: 912,
      height: 640,
      followsPane: { width: 912, height: 640 },
    },
  },
  {
    name: "full page screenshot",
    toolName: "browser_screenshot",
    input: { browserId: BROWSER_ID, fullPage: true },
    command: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: true } },
    payload: {
      requestId: "req-full-page",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_ID,
        mimeType: "image/png",
        dataBase64: "iVBORw0KGgo=",
        width: 390,
        height: 1200,
      },
    },
    content: [
      { type: "text", text: "Captured browser screenshot (390x1200)." },
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ],
    structuredResult: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      width: 390,
      height: 1200,
    },
  },
  {
    name: "upload",
    toolName: "browser_upload",
    input: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["/tmp/file.txt"] },
    command: {
      command: "upload",
      args: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["/tmp/file.txt"] },
    },
    payload: {
      requestId: "req-upload",
      ok: true,
      result: {
        command: "upload",
        browserId: BROWSER_ID,
        ref: "@e1",
        filePaths: ["/tmp/file.txt"],
      },
    },
    content: [{ type: "text", text: "Uploaded 1 file to browser element @e1." }],
  },
  {
    name: "select",
    toolName: "browser_select",
    input: { browserId: BROWSER_ID, ref: "@e3", value: "us" },
    command: { command: "select", args: { browserId: BROWSER_ID, ref: "@e3", value: "us" } },
    payload: {
      requestId: "req-select",
      ok: true,
      result: { command: "select", browserId: BROWSER_ID, ref: "@e3", value: "us" },
    },
    content: [{ type: "text", text: "Selected us in browser element @e3." }],
  },
  {
    name: "hover",
    toolName: "browser_hover",
    input: { browserId: BROWSER_ID, ref: "@e4" },
    command: { command: "hover", args: { browserId: BROWSER_ID, ref: "@e4" } },
    payload: {
      requestId: "req-hover",
      ok: true,
      result: { command: "hover", browserId: BROWSER_ID, ref: "@e4" },
    },
    content: [{ type: "text", text: "Hovered browser element @e4." }],
  },
  {
    name: "drag",
    toolName: "browser_drag",
    input: { browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    command: {
      command: "drag",
      args: { browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    },
    payload: {
      requestId: "req-drag",
      ok: true,
      result: { command: "drag", browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    },
    content: [{ type: "text", text: "Dragged browser element @e4 to @e5." }],
  },
  {
    name: "evaluate",
    toolName: "browser_evaluate",
    input: { browserId: BROWSER_ID, function: "(element) => element.textContent", ref: "@e1" },
    command: {
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "(element) => element.textContent", ref: "@e1" },
    },
    payload: {
      requestId: "req-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_ID,
        resultJson: '"Save"',
        truncated: false,
      },
    },
    content: [{ type: "text", text: 'Browser evaluate returned:\n"Save"' }],
  },
  {
    name: "scroll",
    toolName: "browser_scroll",
    input: { browserId: BROWSER_ID, ref: "@e1", deltaX: 0, deltaY: 400 },
    command: {
      command: "scroll",
      args: { browserId: BROWSER_ID, ref: "@e1", deltaX: 0, deltaY: 400 },
    },
    payload: {
      requestId: "req-scroll",
      ok: true,
      result: {
        command: "scroll",
        browserId: BROWSER_ID,
        ref: "@e1",
        deltaX: 0,
        deltaY: 400,
      },
    },
    content: [{ type: "text", text: "Scrolled browser element @e1 by 0, 400." }],
  },
  {
    name: "resize",
    toolName: "browser_resize",
    input: { browserId: BROWSER_ID, width: 1024, height: 768 },
    command: {
      command: "resize",
      args: { browserId: BROWSER_ID, width: 1024, height: 768 },
    },
    payload: {
      requestId: "req-resize",
      ok: true,
      result: {
        command: "resize",
        browserId: BROWSER_ID,
        width: 1024,
        height: 768,
      },
    },
    content: [{ type: "text", text: "Resized browser viewport to 1024x768." }],
  },
  {
    name: "close_tab",
    toolName: "browser_close_tab",
    input: { browserId: BROWSER_ID },
    command: {
      command: "close_tab",
      args: { browserId: BROWSER_ID },
    },
    payload: {
      requestId: "req-close-tab",
      ok: true,
      result: {
        command: "close_tab",
        browserId: BROWSER_ID,
      },
    },
    content: [{ type: "text", text: `Closed browser tab ${BROWSER_ID}.` }],
  },
  {
    name: "network start",
    toolName: "browser_network",
    input: { browserId: BROWSER_ID, action: "start" },
    command: {
      command: "network",
      args: {
        browserId: BROWSER_ID,
        action: "start",
        maxEntries: 50,
        includeBodies: false,
        includeRequestBodies: false,
      },
    },
    payload: {
      requestId: "req-network-start",
      ok: true,
      result: { command: "network", browserId: BROWSER_ID, action: "start", capturing: true },
    },
    content: [
      {
        type: "text",
        text: `Network capture started on tab ${BROWSER_ID}. Trigger the page action, then call browser_network with action list.`,
      },
    ],
  },
  {
    name: "network list with bodies",
    toolName: "browser_network",
    input: {
      browserId: BROWSER_ID,
      action: "list",
      resourceType: "fetch",
      since: 4,
      includeBodies: true,
      includeRequestBodies: true,
    },
    command: {
      command: "network",
      args: {
        browserId: BROWSER_ID,
        action: "list",
        resourceType: "fetch",
        since: 4,
        maxEntries: 50,
        includeBodies: true,
        includeRequestBodies: true,
      },
    },
    payload: {
      requestId: "req-network-list",
      ok: true,
      result: {
        command: "network",
        browserId: BROWSER_ID,
        action: "list",
        capturing: true,
        entries: [
          {
            seq: 5,
            method: "POST",
            url: "https://shop.test/api/cart",
            resourceType: "fetch",
            status: 200,
            mimeType: "application/json",
            startedAt: 1_700_000_000_000,
            durationMs: 42,
            requestHeaders: { "content-type": "application/json", authorization: "<redacted>" },
            requestBody: '{"sku":"A1","qty":1}',
            responseBody: '{"ok":true}',
          },
          {
            seq: 6,
            method: "GET",
            url: "https://shop.test/api/logo",
            resourceType: "fetch",
            status: 200,
            mimeType: "image/png",
            startedAt: 1_700_000_000_100,
            requestHeaders: {},
            responseBodyUnavailable: "binary",
          },
        ],
        cursor: 6,
        hasMore: true,
        pendingCount: 1,
        droppedCount: 0,
      },
    },
    content: [
      {
        type: "text",
        text: [
          "Captured 2 requests (cursor=6).",
          "More match: call again with since=6.",
          "1 still in flight.",
          "#5 POST 200 https://shop.test/api/cart (fetch, application/json, 42ms)",
          "  request headers: content-type: application/json; authorization: <redacted>",
          '  request body: {"sku":"A1","qty":1}',
          '  response body: {"ok":true}',
          "#6 GET 200 https://shop.test/api/logo (fetch, image/png)",
          "  response body unavailable: binary",
        ].join("\n"),
      },
    ],
  },
] satisfies Array<{
  name: string;
  toolName: string;
  input: Record<string, unknown>;
  command: BrowserToolsExecuteInput["command"];
  payload: Extract<BrowserToolsResponsePayload, { ok: true }>;
  content: PaseoToolResult["content"];
}>;

const brokerErrorCases = [
  {
    name: "typed timeout errors",
    toolName: "browser_snapshot",
    input: { browserId: BROWSER_ID },
    payload: {
      requestId: "req-timeout",
      ok: false,
      error: {
        code: "browser_timeout",
        message: "The browser did not respond within 15000ms. Try again or check the browser host.",
        retryable: true,
      },
    },
    content: [
      {
        type: "text",
        text: "The browser did not respond within 15000ms. Try again or check the browser host.",
      },
    ],
    context: {
      agentId: "agent-1",
      cwd: "/repo",
      workspaceId: "wks_workspace_a",
      browserId: BROWSER_ID,
    },
  },
  {
    name: "screenshot no-frame errors",
    toolName: "browser_screenshot",
    input: { browserId: BROWSER_ID },
    payload: {
      requestId: "req-no-frame",
      ok: false,
      error: {
        code: "screenshot_no_frame",
        message: "The tab has not painted yet. Retry the screenshot.",
        retryable: true,
      },
    },
    content: [
      {
        type: "text",
        text: "The tab has not painted yet. Retry the screenshot.",
      },
    ],
    context: {
      agentId: "agent-1",
      cwd: "/repo",
      workspaceId: "wks_workspace_a",
      browserId: BROWSER_ID,
    },
  },
] satisfies Array<{
  name: string;
  toolName: string;
  input: Record<string, unknown>;
  payload: Extract<BrowserToolsResponsePayload, { ok: false }>;
  content: PaseoToolResult["content"];
  context: Record<string, unknown>;
}>;

describe("registerBrowserTools", () => {
  test("registers the kept browser automation tools only", () => {
    const harness = new BrowserToolHarness();

    expect(harness.toolNames()).toEqual([
      "browser_list_tabs",
      "browser_tab_report",
      "browser_new_tab",
      "browser_keep_tab",
      "browser_snapshot",
      "browser_read",
      "browser_click",
      "browser_fill",
      "browser_wait",
      "browser_find",
      "browser_type",
      "browser_keypress",
      "browser_navigate",
      "browser_back",
      "browser_forward",
      "browser_reload",
      "browser_screenshot",
      "browser_upload",
      "browser_hover",
      "browser_select",
      "browser_drag",
      "browser_logs",
      "browser_network",
      "browser_evaluate",
      "browser_scroll",
      "browser_resize",
      "browser_close_tab",
      "browser_styles",
      "browser_passkeys",
      "browser_handle_dialog",
    ]);
  });

  test("tool descriptions state how refs really live (delta 104)", () => {
    const harness = new BrowserToolHarness();
    const descriptions = harness.toolNames().map((name) => harness.description(name));

    expect(descriptions.filter((text) => text.includes("expire when the page changes"))).toEqual(
      [],
    );
    expect(descriptions.filter((text) => text.includes("latest browser_snapshot"))).toEqual([]);
    expect(harness.description("browser_snapshot")).toContain(
      "refs come from browser_snapshot or browser_find of the same tab and stay valid across later actions and snapshots while the element stays on the page; a navigation, a re-render or rename of the element, or a later snapshot that no longer lists it (hidden or removed) makes the ref stale, and the error says so.",
    );
    expect(harness.description("browser_click")).toContain(
      "refs come from browser_snapshot or browser_find of the same tab and stay valid while the element stays on the page.",
    );
  });

  test("the listed actions take snapshot, and only they (delta 104)", () => {
    const harness = new BrowserToolHarness();
    const withSnapshot = harness
      .toolNames()
      .filter((name) => takesParameter(harness.validate(name, { snapshot: true }), "snapshot"));

    expect(withSnapshot).toEqual([
      "browser_new_tab",
      "browser_click",
      "browser_fill",
      "browser_type",
      "browser_keypress",
      "browser_navigate",
      "browser_back",
      "browser_forward",
      "browser_reload",
      "browser_hover",
      "browser_select",
      "browser_scroll",
      "browser_handle_dialog",
    ]);
  });

  test("click with snapshot sends it and appends the settled page after the effect (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-click",
      ok: true,
      result: {
        command: "click",
        browserId: BROWSER_ID,
        ref: "@e3",
        effect: "content changed in the element's container",
      },
      pageAfter: {
        command: "settle",
        browserId: BROWSER_ID,
        settled: true,
        elapsedMs: 812,
        snapshot: {
          command: "snapshot",
          browserId: BROWSER_ID,
          url: "https://a.test/search",
          title: "Search",
          format: "aria-yaml",
          snapshot: '- heading "3 results" [level=2]',
          truncated: false,
          stats: { nodeCount: 2, refCount: 0, textLength: 31 },
        },
      },
    });

    const response = await harness.execute("browser_click", {
      browserId: BROWSER_ID,
      ref: "@e3",
      snapshot: true,
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e3",
        button: "left",
        doubleClick: false,
        modifiers: [],
        snapshot: true,
      },
    });
    expect(response.content).toEqual([
      {
        type: "text",
        text: [
          "Clicked browser element @e3: content changed in the element's container.",
          "",
          "Page after the action (settled in 812ms):",
          "Snapshot captured 2 nodes with 0 refs.",
          "Title: Search",
          "URL: https://a.test/search",
          "",
          '- heading "3 results" [level=2]',
        ].join("\n"),
      },
    ]);
    expect(response.structuredContent).toMatchObject({
      ok: true,
      result: { command: "click" },
      pageAfter: { settled: true, snapshot: { url: "https://a.test/search" } },
    });
  });

  test("a page that did not settle, or could not be read, says so (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-scroll",
      ok: true,
      result: { command: "scroll", browserId: BROWSER_ID, deltaX: 0, deltaY: 600 },
      pageAfter: {
        command: "settle",
        browserId: BROWSER_ID,
        settled: false,
        elapsedMs: 4000,
        inflightRequests: 2,
        snapshotError: "The page did not answer the snapshot within 5s.",
      },
    });

    const response = await harness.execute("browser_scroll", {
      browserId: BROWSER_ID,
      deltaY: 600,
      snapshot: true,
    });

    expect(response.content[0]?.text).toBe(
      [
        "Scrolled browser by 0, 600.",
        "Page after the action (did not settle within 4000ms: 2 requests were still in flight): no snapshot, The page did not answer the snapshot within 5s.",
      ].join("\n"),
    );
  });

  test("a click with snapshot that opened a confirm says the snapshot was skipped (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
      openDialog: {
        browserId: BROWSER_ID,
        type: "confirm",
        message: "Delete?",
        openedAt: Date.now(),
      },
    });

    const response = await harness.execute("browser_click", {
      browserId: BROWSER_ID,
      ref: "@e1",
      snapshot: true,
    });

    expect(response.content[0]?.text).toBe(
      [
        "Clicked browser element @e1.",
        'Dialog open: the page shows a confirm "Delete?" and waits for an answer. Call browser_handle_dialog with accept true or false.',
        "Snapshot skipped: a dialog is open; answer it, then call browser_snapshot.",
      ].join("\n"),
    );
    expect(response.structuredContent).not.toHaveProperty("pageAfter");
  });

  test("new tab with snapshot settles the new tab and appends its page (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.queueResponses(
      {
        requestId: "req-new",
        ok: true,
        result: {
          command: "new_tab",
          browserId: POPUP_BROWSER_ID,
          workspaceId: "wks_workspace_a",
          url: "https://a.test/",
        },
      },
      {
        requestId: "req-settle",
        ok: true,
        result: {
          command: "settle",
          browserId: POPUP_BROWSER_ID,
          settled: true,
          elapsedMs: 240,
          snapshot: {
            command: "snapshot",
            browserId: POPUP_BROWSER_ID,
            url: "https://a.test/",
            title: "A",
            format: "aria-yaml",
            snapshot: '- link "Sign in" [ref=@e1]',
            truncated: false,
            stats: { nodeCount: 2, refCount: 1, textLength: 26 },
          },
        },
      },
    );

    const response = await harness.execute("browser_new_tab", {
      url: "https://a.test/",
      snapshot: true,
    });

    expect(harness.broker.calls.map((call) => call.command)).toEqual([
      { command: "new_tab", args: { url: "https://a.test/" } },
      {
        command: "settle",
        args: { browserId: POPUP_BROWSER_ID, timeoutMs: 4000, snapshot: true },
      },
    ]);
    expect(response.content[0]?.text).toBe(
      [
        `Created browser tab browserId=${POPUP_BROWSER_ID} url=https://a.test/. Use this browserId for tab-scoped browser tools.`,
        "",
        "Page after the action (settled in 240ms):",
        "Snapshot captured 2 nodes with 1 ref.",
        "Title: A",
        "URL: https://a.test/",
        "",
        '- link "Sign in" [ref=@e1]',
      ].join("\n"),
    );
  });

  test("new tab with snapshot keeps the tab when the host cannot settle it (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.queueResponses(
      {
        requestId: "req-new",
        ok: true,
        result: {
          command: "new_tab",
          browserId: POPUP_BROWSER_ID,
          workspaceId: "wks_workspace_a",
          url: "about:blank",
        },
      },
      {
        requestId: "req-settle",
        ok: false,
        error: {
          code: "browser_unsupported",
          message:
            "Waiting for the page to settle needs a newer Daseo desktop app than the desktop app.",
          retryable: false,
        },
      },
    );

    const response = await harness.execute("browser_new_tab", { snapshot: true });

    expect(response.structuredContent).toMatchObject({ ok: true, result: { command: "new_tab" } });
    expect(response.content[0]?.text).toContain(
      "Snapshot skipped: Waiting for the page to settle needs a newer Daseo desktop app than the desktop app.",
    );
  });

  test("wait settled sends a settle with its timeout and reports how long it took (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-settle",
      ok: true,
      result: { command: "settle", browserId: BROWSER_ID, settled: true, elapsedMs: 214 },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      settled: true,
    });

    expect(harness.broker.calls.at(-1)).toMatchObject({
      command: { command: "settle", args: { browserId: BROWSER_ID, timeoutMs: 5000 } },
    });
    expect(response.content[0]?.text).toBe(
      "Browser wait matched settled: the page settled in 214ms.",
    );
  });

  test("a settle names requests it did not wait for because they were open too long (delta 182)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-settle",
      ok: true,
      result: {
        command: "settle",
        browserId: BROWSER_ID,
        settled: true,
        elapsedMs: 10_210,
        inflightRequests: 1,
      },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      settled: true,
      timeoutMs: 20_000,
    });

    expect(response.content[0]?.text).toBe(
      "Browser wait matched settled: the page settled in 10210ms, not waiting for 1 request open for over 10s.",
    );
  });

  test("wait settled that times out is a browser_timeout naming what kept the page busy (delta 104)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-settle",
      ok: true,
      result: {
        command: "settle",
        browserId: BROWSER_ID,
        settled: false,
        elapsedMs: 2000,
        domChangedMsAgo: 30,
      },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      settled: true,
      timeoutMs: 2000,
    });

    expect(response.structuredContent).toMatchObject({
      ok: false,
      error: { code: "browser_timeout", retryable: true },
    });
    expect(response.content[0]?.text).toBe(
      "Timed out waiting for the page to settle after 2000ms: the DOM changed 30ms before the end. Long polling, streaming, and animations that keep changing the DOM can keep a page from ever settling; wait for text, a selector, or a script instead.",
    );
    expect(
      harness.validate("browser_wait", { browserId: BROWSER_ID, settled: true, text: "x" }),
    ).toMatchObject({ success: false });
  });

  test("rejects unknown parameters and names the right one", () => {
    const harness = new BrowserToolHarness();

    // An alias that disagrees with the real parameter is refused and named.
    const screenshot = harness.validate("browser_screenshot", {
      browserId: BROWSER_ID,
      path: "/tmp/shot.png",
      savePath: "/tmp/other.png",
    });
    const wait = harness.validate("browser_wait", {
      browserId: BROWSER_ID,
      text: "Ready",
      timeout: 1000,
      timeoutMs: 2000,
    });

    expect(screenshot.success).toBe(false);
    expect(screenshot.error?.issues[0]?.message).toBe(
      'browser_screenshot does not take "path". Use path → savePath. Parameters: browserId, fullPage, ref, savePath.',
    );
    expect(wait.success).toBe(false);
    expect(wait.error?.issues[0]?.message).toContain("timeout → timeoutMs");
  });

  test("logs passes level and summarizes errors, earlier pages, and failed requests", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-logs",
      ok: true,
      result: {
        command: "logs",
        browserId: BROWSER_ID,
        console: [
          { level: "error", message: "boom", timestamp: 1, previousPage: true },
          { level: "error", message: "boom", timestamp: 2 },
        ],
        network: [{ url: "https://a.test/x", status: 404, startTime: 0, duration: 1 }],
      },
    });

    const response = await harness.execute("browser_logs", {
      browserId: BROWSER_ID,
      level: "error",
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "logs",
      args: { browserId: BROWSER_ID, maxEntries: 50, level: "error" },
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        "Read 2 console logs (2 errors, 1 from before the latest navigation (previousPage)) and 1 network entry (1 failed or HTTP 4xx/5xx).",
        "Console:",
        "- 1970-01-01T00:00:00.001Z error previousPage: boom",
        "- 1970-01-01T00:00:00.002Z error: boom",
        "Network:",
        "- 404 https://a.test/x (1ms) start=0",
      ].join("\n"),
    });
  });

  test("logs lists every console and network entry in the text for the model", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-logs-entries",
      ok: true,
      result: {
        command: "logs",
        browserId: BROWSER_ID,
        console: [
          {
            level: "warning",
            message: "deprecated API",
            source: "https://a.test/app.js",
            line: 12,
            timestamp: Date.UTC(2026, 9, 21, 12, 0, 0),
          },
        ],
        network: [
          {
            url: "https://a.test/api",
            method: "POST",
            status: 500,
            type: "fetch",
            startTime: 1234.4,
            duration: 56.6,
            transferSize: 789,
          },
        ],
      },
    });

    const response = await harness.execute("browser_logs", { browserId: BROWSER_ID });

    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        "Read 1 console log (1 warning) and 1 network entry (1 failed or HTTP 4xx/5xx).",
        "Console:",
        "- 2026-10-21T12:00:00.000Z warning: deprecated API (https://a.test/app.js:12)",
        "Network:",
        "- 500 POST https://a.test/api (fetch, 57ms, 789B) start=1234",
      ].join("\n"),
    });
  });

  test("passkeys status tells the agent whether the site's passkey sign-in will work", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-passkeys",
      ok: true,
      result: {
        command: "passkeys",
        action: "status",
        passkeys: [
          {
            credentialId: "sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4",
            rpId: "chatgpt.com",
            userName: "dgk@dfcorp.co.kr",
            createdAt: "2026-11-02T03:00:00.000Z",
            lastUsedAt: "2026-11-02T04:00:00.000Z",
            signCount: 3,
          },
        ],
        tab: {
          browserId: BROWSER_ID,
          host: "auth.chatgpt.com",
          installed: true,
          request: {
            rpId: "chatgpt.com",
            reason: "no_gesture",
            since: "2026-11-13T05:00:00.000Z",
            accounts: [
              {
                credentialId: "sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4",
                account: "dg•••@dfcorp.co.kr",
              },
            ],
          },
        },
        storage: {
          path: "/Users/me/Library/Application Support/Paseo/browser-passkeys.json",
          encrypted: true,
        },
      },
    });

    const response = await harness.execute("browser_passkeys", {
      action: "status",
      browserId: BROWSER_ID,
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "passkeys",
      args: { action: "status", browserId: BROWSER_ID },
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        "Software passkey authenticator is installed in the tab.",
        "1 stored passkey for this tab's site auth.chatgpt.com; it signs in when the site's passkey button is clicked or action use is called, never on page load.",
        "The page's passkey request for chatgpt.com waits (started with no click: passkey autofill or page load) since 2026-11-13T05:00:00.000Z; browser_passkeys use answers it. Accounts: dg•••@dfcorp.co.kr credentialId=sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4.",
        "1 stored passkey:",
        "  chatgpt.com  dgk@dfcorp.co.kr  credentialId=sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4  created 2026-11-02T03:00:00.000Z, last used 2026-11-02T04:00:00.000Z",
        "Store: /Users/me/Library/Application Support/Paseo/browser-passkeys.json (private keys encrypted with the app key).",
      ].join("\n"),
    });
  });

  test("a held confirm after a click is named with how to answer it (delta 93)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e3" },
      dialogs: [
        {
          type: "confirm",
          message: "Discard?",
          action: "dismissed",
          timestamp: 1,
          reason: "unanswered",
        },
      ],
      openDialog: {
        browserId: BROWSER_ID,
        type: "confirm",
        message: "저장하시겠습니까?",
        openedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      },
    });

    const response = await harness.execute("browser_click", { browserId: BROWSER_ID, ref: "@e3" });

    const text = (response.content[0] as { text: string }).text;
    expect(text).toContain(
      'Handled browser dialog: dismissed confirm "Discard?" (unanswered for 60s).',
    );
    expect(text).toContain(
      'Dialog open: the page shows a confirm "저장하시겠습니까?" and waits for an answer. Call browser_handle_dialog with accept true or false.',
    );
    expect(text).toMatch(/dismissed in (59|60)s if unanswered/);
    expect(response.structuredContent).toMatchObject({
      openDialog: { type: "confirm", message: "저장하시겠습니까?" },
    });
  });

  test("click, keypress, and evaluate pass a pre-armed dialog answer", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
    });
    await harness.execute("browser_click", {
      browserId: BROWSER_ID,
      ref: "@e1",
      dialog: "accept",
      promptText: "x",
    });
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e1",
        button: "left",
        doubleClick: false,
        modifiers: [],
        dialog: "accept",
        promptText: "x",
      },
    });
    await harness.execute("browser_keypress", {
      browserId: BROWSER_ID,
      key: "Enter",
      dialog: "dismiss",
    });
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "keypress",
      args: { browserId: BROWSER_ID, key: "Enter", dialog: "dismiss" },
    });
    await harness.execute("browser_evaluate", { browserId: BROWSER_ID, function: "() => 1" });
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "() => 1" },
    });
  });

  test("browser_handle_dialog answers and reports what the page did next", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-dialog",
      ok: true,
      result: {
        command: "handle_dialog",
        browserId: BROWSER_ID,
        answered: {
          type: "prompt",
          message: "name?",
          action: "accepted",
          promptText: "Ada",
          timestamp: 1,
        },
      },
      dialogs: [{ type: "alert", message: "Saved", action: "accepted", timestamp: 2 }],
    });

    const response = await harness.execute("browser_handle_dialog", {
      browserId: BROWSER_ID,
      accept: true,
      promptText: "Ada",
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "handle_dialog",
      args: { browserId: BROWSER_ID, accept: true, promptText: "Ada" },
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: 'Answered the prompt "name?": OK with "Ada".\nHandled browser dialog: accepted alert "Saved".',
    });
  });

  test("list_tabs ends with a nudge when the agent left more than three unseen tabs (delta 98)", async () => {
    const harness = new BrowserToolHarness();
    const listed = listTabsPayload();
    harness.broker.setResponse({
      ...listed,
      result: {
        command: "list_tabs",
        tabs: listed.result.command === "list_tabs" ? listed.result.tabs : [],
        unseenOpenedByAgent: 4,
      },
    });
    const response = await harness.execute("browser_list_tabs", {});
    const text = (response.content[0] as { text: string }).text;
    expect(text.split("\n").at(-1)).toBe(
      "4 of these tabs you opened have not been looked at by the user; close the ones you no longer need with browser_close_tab.",
    );

    harness.broker.setResponse(listTabsPayload());
    const plain = await harness.execute("browser_list_tabs", {});
    expect((plain.content[0] as { text: string }).text).not.toContain("not been looked at");
  });

  test("tab report lists resident tabs largest first with state, memory, and what keeps them (delta 97)", async () => {
    const harness = new BrowserToolHarness();
    const otherBrowserId = "22222222-2222-4222-8222-222222222222";
    harness.broker.setResponse({
      requestId: "req-tab-report",
      ok: true,
      result: {
        command: "tab_report",
        discardIdleAfterMinutes: 180,
        pressureLevel: 1,
        tabs: [
          {
            browserId: BROWSER_ID,
            workspaceId: "ws-1",
            kind: "tab",
            url: "https://example.com/",
            title: "Example",
            state: "frozen",
            held: false,
            idleMinutes: 241,
            rendererPid: 4242,
            footprintBytes: 300 * 1024 * 1024,
            discardBlockedBy: "edited",
          },
          {
            browserId: otherBrowserId,
            kind: "tab",
            url: "https://news.test/",
            title: "",
            state: "discarded",
            held: false,
            idleMinutes: 400,
          },
          {
            browserId: "33333333-3333-4333-8333-333333333333",
            kind: "tab",
            url: "https://big.test/",
            title: "Big",
            state: "active",
            held: true,
            idleMinutes: 0,
            rendererPid: 777,
            footprintBytes: 900 * 1024 * 1024,
          },
        ],
      },
    });
    const response = await harness.execute("browser_tab_report", {});
    expect(harness.broker.calls.at(-1)?.command).toEqual({ command: "tab_report", args: {} });
    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        "3 resident browser tabs, 1200 MB in renderers (frozen tabs unused 180 min are discarded; memory pressure normal). Largest first:",
        '- browserId=33333333-3333-4333-8333-333333333333 active held idle=0m 900 MB pid=777 title="Big" url=https://big.test/',
        `- browserId=${BROWSER_ID} frozen idle=241m 300 MB pid=4242 kept=edited workspace=ws-1 title="Example" url=https://example.com/`,
        `- browserId=${otherBrowserId} discarded idle=400m title="Untitled" url=https://news.test/`,
      ].join("\n"),
    });
  });

  test("passkeys list with nothing stored says so and defaults the action", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-passkeys",
      ok: true,
      result: {
        command: "passkeys",
        action: "list",
        passkeys: [],
        storage: { path: "/tmp/browser-passkeys.json", encrypted: false },
      },
    });
    const response = await harness.execute("browser_passkeys", {});
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "passkeys",
      args: { action: "list" },
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: ["No stored passkeys.", "Store: /tmp/browser-passkeys.json (not encrypted)."].join(
        "\n",
      ),
    });
  });

  test("passkeys use names a request that waits because the page navigated after the click (delta 102)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-passkey-use",
      ok: true,
      result: {
        command: "passkey_use",
        browserId: BROWSER_ID,
        outcome: "choose",
        unmatchedAccount: "someone",
        request: {
          rpId: "github.com",
          reason: "navigated_after_gesture",
          since: "2026-11-13T05:00:00.000Z",
          accounts: [{ credentialId: "AAAA", account: "ax•••p" }],
        },
      },
    });
    const response = await harness.execute("browser_passkeys", {
      action: "use",
      browserId: BROWSER_ID,
      account: "someone",
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        'No waiting account matches "someone"; nothing was signed in.',
        "The page's passkey request for github.com waits for confirmation (the page navigated after the click, so it may be the login view's autofill) since 2026-11-13T05:00:00.000Z; browser_passkeys use answers it. Accounts: ax•••p credentialId=AAAA.",
      ].join("\n"),
    });
  });

  test("passkeys use answers the tab's waiting request, or lists the accounts to choose (delta 102)", async () => {
    const harness = new BrowserToolHarness();
    const request = {
      rpId: "github.com",
      reason: "choose_account",
      since: "2026-11-13T05:00:00.000Z",
      accounts: [
        { credentialId: "AAAA", account: "ax•••p" },
        { credentialId: "BBBB", account: "dg•••v" },
      ],
    };
    harness.broker.setResponse({
      requestId: "req-passkey-use",
      ok: true,
      result: { command: "passkey_use", browserId: BROWSER_ID, outcome: "choose", request },
    });
    const choose = await harness.execute("browser_passkeys", {
      action: "use",
      browserId: BROWSER_ID,
    });
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "passkey_use",
      args: { browserId: BROWSER_ID },
    });
    expect(choose.content[0]).toEqual({
      type: "text",
      text: [
        "Several stored accounts fit; nothing was signed in. Call use again with account.",
        "The page's passkey request for github.com waits for an account choice since 2026-11-13T05:00:00.000Z; browser_passkeys use answers it. Accounts: ax•••p credentialId=AAAA; dg•••v credentialId=BBBB.",
      ].join("\n"),
    });

    harness.broker.setResponse({
      requestId: "req-passkey-use",
      ok: true,
      result: {
        command: "passkey_use",
        browserId: BROWSER_ID,
        outcome: "used",
        used: { rpId: "github.com", credentialId: "BBBB", account: "dg•••v" },
      },
    });
    const used = await harness.execute("browser_passkeys", {
      action: "use",
      browserId: BROWSER_ID,
      account: "dgk-dev",
    });
    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "passkey_use",
      args: { browserId: BROWSER_ID, account: "dgk-dev" },
    });
    expect(used.content[0]).toMatchObject({
      text: "Signed in to github.com with the stored passkey of dg•••v (credentialId=BBBB); the page continues its sign-in. Check the page.",
    });

    harness.broker.setResponse({
      requestId: "req-passkey-use",
      ok: true,
      result: { command: "passkey_use", browserId: BROWSER_ID, outcome: "none" },
    });
    const none = await harness.execute("browser_passkeys", {
      action: "use",
      browserId: BROWSER_ID,
    });
    expect(none.content[0]).toMatchObject({
      text: "The page waits on no passkey request. Click the site's passkey button (or reload a login page that offers passkey autofill), then call use again.",
    });

    const calls = harness.broker.calls.length;
    const missing = await harness.execute("browser_passkeys", { action: "use" });
    expect(harness.broker.calls).toHaveLength(calls);
    expect(missing.structuredContent).toMatchObject({
      ok: false,
      error: { code: "browser_unsupported", message: "browser_passkeys use needs browserId." },
    });
  });

  test("styles renders rules with sources, flags, and computed values", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-styles",
      ok: true,
      result: {
        command: "styles",
        browserId: BROWSER_ID,
        ref: "@e3",
        element: "h2.title",
        rules: [
          {
            selector: ".card .title",
            source: "https://cdn.test/app.css",
            line: 12,
            conditions: ["@media (max-width: 768px)"],
            declarations: [{ name: "font-size", value: "18px", overridden: true }],
          },
          {
            selector: "h2",
            inheritedFrom: "div.card",
            declarations: [{ name: "color", value: "gray", important: true }],
          },
        ],
        computed: { "font-size": "16px" },
        userAgentRules: 2,
        truncated: false,
      },
    });

    const response = await harness.execute("browser_styles", {
      browserId: BROWSER_ID,
      ref: "@e3",
      properties: ["font-size"],
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "styles",
      args: { browserId: BROWSER_ID, ref: "@e3", properties: ["font-size"], maxRules: 30 },
    });
    expect(response.content[0]).toEqual({
      type: "text",
      text: [
        "Styles of h2.title (@e3), highest precedence first:",
        ".card .title  /* https://cdn.test/app.css:12 @media (max-width: 768px) */",
        "  font-size: 18px; [overridden]",
        "inherited from div.card: h2",
        "  color: gray !important;",
        "2 browser-default rules not listed.",
        "Computed:",
        "  font-size: 16px",
      ].join("\n"),
    });
  });

  test("screenshot rejects fullPage together with ref", async () => {
    const harness = new BrowserToolHarness();

    const response = await harness.execute("browser_screenshot", {
      browserId: BROWSER_ID,
      fullPage: true,
      ref: "@e1",
    });

    expect(response.content[0]).toMatchObject({
      text: "browser_screenshot takes fullPage or ref, not both.",
    });
    expect(harness.broker.calls).toEqual([]);
  });

  test("list tabs sends workspace in the request envelope", async () => {
    const harness = new BrowserToolHarness();

    const response = await harness.execute("browser_list_tabs", {});

    expect(harness.broker.calls).toEqual([
      {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        command: { command: "list_tabs", args: {} },
      },
    ]);
    expect(response.content).toEqual([
      {
        type: "text",
        text: `Found 1 Daseo browser target. Use these browserId values for target-scoped browser tools.\n- browserId=${BROWSER_ID} active title="Example" url=https://example.com`,
      },
    ]);
  });

  test("list tabs explains popup ownership without implying foreground focus", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-popups",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: POPUP_BROWSER_ID,
            workspaceId: "wks_workspace_a",
            kind: "popup",
            rootBrowserId: BROWSER_ID,
            openerBrowserId: BROWSER_ID,
            url: "https://login.example.com",
            title: "Sign in",
            isActive: false,
            isLoading: false,
          },
        ],
      },
    });

    const response = await harness.execute("browser_list_tabs", {});

    expect(response.content).toEqual([
      {
        type: "text",
        text: `Found 1 Daseo browser target. Use these browserId values for target-scoped browser tools.\n- browserId=${POPUP_BROWSER_ID} popup rootBrowserId=${BROWSER_ID} openerBrowserId=${BROWSER_ID} title="Sign in" url=https://login.example.com`,
      },
    ]);
  });

  test("list tabs says how long a tab has been loading", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-loading",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_ID,
            workspaceId: "wks_workspace_a",
            url: "https://slow.example.com/admin",
            title: "",
            isActive: false,
            isLoading: true,
            loadingForMs: 183_400,
          },
        ],
      },
    });

    const response = await harness.execute("browser_list_tabs", {});

    expect(response.content).toEqual([
      {
        type: "text",
        text: `Found 1 Daseo browser target. Use these browserId values for target-scoped browser tools.\n- browserId=${BROWSER_ID} loading=183s title="Untitled" url=https://slow.example.com/admin`,
      },
    ]);
  });

  test("new tab sends workspace in the request envelope", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse(newTabPayload());

    const response = await harness.execute("browser_new_tab", { url: "https://example.com" });

    expect(harness.broker.calls).toEqual([
      {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        command: { command: "new_tab", args: { url: "https://example.com" } },
      },
    ]);
    expect(response.content).toEqual([
      {
        type: "text",
        text: `Created browser tab browserId=${BROWSER_ID} url=https://example.com. Use this browserId for tab-scoped browser tools.`,
      },
    ]);
  });

  test.each([
    {
      name: "navigate accepts localhost without a scheme as http",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "localhost:3000" },
      expected: { browserId: BROWSER_ID, url: "http://localhost:3000" },
    },
    {
      name: "new tab accepts a domain path without a scheme as http",
      toolName: "browser_new_tab",
      input: { url: "example.com/x" },
      expected: { url: "http://example.com/x" },
    },
    {
      name: "navigate accepts a single-label host with a port as http",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "devbox:8080" },
      expected: { browserId: BROWSER_ID, url: "http://devbox:8080" },
    },
    {
      name: "navigate accepts an IPv6 host with a port as http",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "[::1]:5173" },
      expected: { browserId: BROWSER_ID, url: "http://[::1]:5173" },
    },
    {
      name: "navigate trims whitespace around a URL",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "  https://example.com/x  " },
      expected: { browserId: BROWSER_ID, url: "https://example.com/x" },
    },
    {
      name: "navigate keeps https URLs unchanged",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "https://example.com/x" },
      expected: { browserId: BROWSER_ID, url: "https://example.com/x" },
    },
  ])("$name", ({ toolName, input, expected }) => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate(toolName, input);

    expect(parsed).toEqual({ success: true, data: expected });
  });

  test.each([
    {
      name: "navigate rejects file URLs",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "file:///tmp/index.html" },
    },
    {
      name: "new tab rejects file URLs",
      toolName: "browser_new_tab",
      input: { url: "file:///tmp/index.html" },
    },
    {
      name: "navigate rejects invalid ports",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "devbox:99999" },
    },
    {
      name: "navigate rejects URLs with spaces",
      toolName: "browser_navigate",
      input: { browserId: BROWSER_ID, url: "dev box:8080" },
    },
  ])("$name", ({ toolName, input }) => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate(toolName, input);

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: HTTP_URL_MESSAGE })] },
    });
  });

  test("list tabs tells agents without a workspace how to proceed", async () => {
    const harness = new BrowserToolHarness({ id: "agent-1", cwd: "/repo" });

    const response = await harness.execute("browser_list_tabs", {});

    expect(harness.broker.calls).toEqual([]);
    expect(response.content).toEqual([{ type: "text", text: WORKSPACE_CONTEXT_MESSAGE }]);
    expect(response.structuredContent).toEqual({
      ok: false,
      error: {
        code: "browser_denied",
        message: WORKSPACE_CONTEXT_MESSAGE,
        retryable: false,
      },
      context: {
        agentId: "agent-1",
        cwd: "/repo",
      },
    });
  });

  test("new tab tells agents without a workspace how to proceed", async () => {
    const harness = new BrowserToolHarness({ id: "agent-1", cwd: "/repo" });

    const response = await harness.execute("browser_new_tab", {});

    expect(harness.broker.calls).toEqual([]);
    expect(response.content).toEqual([{ type: "text", text: WORKSPACE_CONTEXT_MESSAGE }]);
    expect(response.structuredContent).toEqual({
      ok: false,
      error: {
        code: "browser_denied",
        message: WORKSPACE_CONTEXT_MESSAGE,
        retryable: false,
      },
      context: {
        agentId: "agent-1",
        cwd: "/repo",
      },
    });
  });

  test("snapshot rejects calls without a browser id", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_snapshot", {});

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test("snapshot rejects hallucinated browser ids", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_snapshot", { browserId: "default" });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test("snapshot sends browser id in command args only", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse(snapshotPayload());

    const response = await harness.execute("browser_snapshot", { browserId: BROWSER_ID });

    expect(harness.broker.calls).toEqual([
      {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        command: { command: "snapshot", args: { browserId: BROWSER_ID } },
      },
    ]);
    expect(response.structuredContent).toEqual({
      ok: true,
      result: {
        command: "snapshot",
        browserId: BROWSER_ID,
        workspaceId: "wks_workspace_a",
        url: "https://example.com",
        title: "Example",
        format: "aria-yaml",
        snapshot: '- document "Example"\n  - button "Save" [ref=@e1]',
        truncated: false,
        stats: { nodeCount: 2, refCount: 1, textLength: 50 },
      },
      context: {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        browserId: BROWSER_ID,
      },
    });
  });

  test.each(routedToolCases)(
    "$name routes browser id in command args and workspace id in the envelope",
    async ({ toolName, input, command, payload, content, structuredResult }) => {
      const harness = new BrowserToolHarness();
      harness.broker.setResponse(payload);

      const response = await harness.execute(toolName, input);

      expect(harness.broker.calls).toEqual([
        {
          agentId: "agent-1",
          cwd: "/repo",
          workspaceId: "wks_workspace_a",
          command,
        },
      ]);
      expect(response.content).toEqual(content);
      expect(response.structuredContent).toEqual({
        ok: payload.ok,
        result: structuredResult ?? payload.result,
        context: {
          agentId: "agent-1",
          cwd: "/repo",
          workspaceId: "wks_workspace_a",
          browserId: BROWSER_ID,
        },
      });
    },
  );

  test.each(brokerErrorCases)(
    "$name keep broker error summaries model-actionable",
    async ({ toolName, input, payload, content, context }) => {
      const harness = new BrowserToolHarness();
      harness.broker.setResponse(payload);

      const response = await harness.execute(toolName, input);

      expect(response.content).toEqual(content);
      expect(response.structuredContent).toEqual({
        ok: false,
        error: payload.error,
        context,
      });
    },
  );

  test("success responses include handled dialog metadata and a text note", async () => {
    const harness = new BrowserToolHarness();
    const payload: Extract<BrowserToolsResponsePayload, { ok: true }> = {
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
      dialogs: [
        {
          type: "confirm",
          message: "Delete item?",
          action: "dismissed",
          timestamp: 123,
        },
      ],
    };
    harness.broker.setResponse(payload);

    const response = await harness.execute("browser_click", { browserId: BROWSER_ID, ref: "@e1" });

    expect(response.content).toEqual([
      {
        type: "text",
        text: 'Clicked browser element @e1.\nHandled browser dialog: dismissed confirm "Delete item?".',
      },
    ]);
    expect(response.structuredContent).toEqual({
      ok: true,
      result: payload.result,
      dialogs: payload.dialogs,
      context: {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        browserId: BROWSER_ID,
      },
    });
  });

  test("results carry what happened in the agent's tabs since its last call (delta 92)", async () => {
    const harness = new BrowserToolHarness();
    const download = {
      fileName: "report.pdf",
      path: "/Users/me/Downloads/Daseo/report.pdf",
      state: "completed" as const,
      receivedBytes: 2048,
    };
    const payload: Extract<BrowserToolsResponsePayload, { ok: true }> = {
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
      events: [
        {
          type: "popup_opened",
          browserId: BROWSER_ID,
          timestamp: 1,
          popupBrowserId: "22222222-2222-4222-8222-222222222222",
          url: "https://accounts.example.com/oauth",
        },
        { type: "download_finished", browserId: BROWSER_ID, timestamp: 2, download },
        { type: "tab_closed", browserId: "22222222-2222-4222-8222-222222222222", timestamp: 3 },
      ],
    };
    harness.broker.setResponse(payload);

    const response = await harness.execute("browser_click", { browserId: BROWSER_ID, ref: "@e1" });

    expect(response.content).toEqual([
      {
        type: "text",
        text: [
          "Clicked browser element @e1.",
          "Since the last browser call:",
          `- tab ${BROWSER_ID} opened popup browserId=22222222-2222-4222-8222-222222222222 url=https://accounts.example.com/oauth`,
          `- tab ${BROWSER_ID} finished downloading report.pdf (2048 bytes) to /Users/me/Downloads/Daseo/report.pdf`,
          "- popup 22222222-2222-4222-8222-222222222222 closed",
        ].join("\n"),
      },
    ]);
    expect(response.structuredContent).toMatchObject({ ok: true, events: payload.events });
  });

  test("a result from a page that was still loading says so (delta 92)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-eval",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_ID,
        resultJson: "undefined",
        truncated: false,
        loading: true,
      },
    });

    const response = await harness.execute("browser_evaluate", {
      browserId: BROWSER_ID,
      function: "() => window.app",
    });

    expect(response.content).toEqual([
      {
        type: "text",
        text: "Browser evaluate returned:\nundefined\nNote: the page was still loading, so this may not show all of it yet.",
      },
    ]);
  });

  test("browser_wait download sends the condition and names the saved file (delta 92)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-wait",
      ok: true,
      result: {
        command: "wait",
        browserId: BROWSER_ID,
        matched: "download",
        download: {
          fileName: "data.csv",
          path: "/Users/me/Downloads/Daseo/data.csv",
          state: "completed",
          receivedBytes: 12,
        },
      },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      download: true,
      timeoutMs: 20_000,
    });

    expect(harness.broker.calls.at(-1)?.command).toEqual({
      command: "wait",
      args: { browserId: BROWSER_ID, download: true, timeoutMs: 20_000 },
    });
    expect(response.content).toEqual([
      {
        type: "text",
        text: "Download finished: data.csv (12 bytes) saved to /Users/me/Downloads/Daseo/data.csv.",
      },
    ]);
  });

  test("failure responses include handled dialog metadata and a text note", async () => {
    const harness = new BrowserToolHarness();
    const payload: Extract<BrowserToolsResponsePayload, { ok: false }> = {
      requestId: "req-wait",
      ok: false,
      error: {
        code: "browser_timeout",
        message: "Timed out waiting for browser URL: /next",
        retryable: true,
      },
      dialogs: [
        {
          type: "beforeunload",
          message: "Leave site?",
          action: "dismissed",
          timestamp: 124,
        },
      ],
    };
    harness.broker.setResponse(payload);

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      url: "/next",
    });

    expect(response.content).toEqual([
      {
        type: "text",
        text: 'Timed out waiting for browser URL: /next\nHandled browser dialog: dismissed beforeunload "Leave site?".',
      },
    ]);
    expect(response.structuredContent).toEqual({
      ok: false,
      error: payload.error,
      dialogs: payload.dialogs,
      context: {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        browserId: BROWSER_ID,
      },
    });
  });

  test("wait rejects calls without a condition", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_wait", { browserId: BROWSER_ID });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: WAIT_CONDITION_MESSAGE })] },
    });
  });

  test("wait rejects empty calls", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_wait", {});

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test("wait rejects calls with both text and url", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_wait", {
      browserId: BROWSER_ID,
      text: "Ready",
      url: "/ready",
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: WAIT_CONDITION_MESSAGE })] },
    });
  });

  test("wait sends the text condition and extends the broker timeout", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "text" },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      text: "Ready",
      timeoutMs: 1000,
    });

    expect(harness.broker.calls).toEqual([
      {
        agentId: "agent-1",
        cwd: "/repo",
        workspaceId: "wks_workspace_a",
        command: {
          command: "wait",
          args: { browserId: BROWSER_ID, text: "Ready", timeoutMs: 1000 },
        },
      },
    ]);
    expect(response.content).toEqual([{ type: "text", text: "Browser wait matched text." }]);
  });

  test("wait sends a selector, script, or load condition to the host", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "load" },
    });

    for (const condition of [
      { selector: "#results" },
      { script: "window.ready === true" },
      { load: "networkidle" },
    ]) {
      await harness.execute("browser_wait", { browserId: BROWSER_ID, ...condition });
    }

    expect(harness.broker.calls.map((call) => call.command)).toEqual([
      { command: "wait", args: { browserId: BROWSER_ID, selector: "#results" } },
      { command: "wait", args: { browserId: BROWSER_ID, script: "window.ready === true" } },
      { command: "wait", args: { browserId: BROWSER_ID, load: "networkidle" } },
    ]);
  });

  test("wait rejects two conditions together, new ones included", () => {
    const harness = new BrowserToolHarness();

    for (const conditions of [
      { selector: "#a", script: "true" },
      { text: "Ready", load: "load" },
      { url: "/next", selector: "#a", timeoutMs: 1000 },
    ]) {
      expect(
        harness.validate("browser_wait", { browserId: BROWSER_ID, ...conditions }),
      ).toMatchObject({
        success: false,
        error: { issues: [expect.objectContaining({ message: WAIT_CONDITION_MESSAGE })] },
      });
    }
  });

  test("wait with only timeoutMs pauses without calling the browser host", async () => {
    const harness = new BrowserToolHarness();

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      timeoutMs: 20,
    });

    expect(harness.broker.calls).toEqual([]);
    expect(response.content[0]?.text).toMatch(/^Browser wait paused \d+ms\.$/);
    expect(response.structuredContent).toMatchObject({
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID },
    });
  });

  test("wait clamps timeoutMs to 30 seconds instead of rejecting", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "text" },
    });

    await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      text: "Ready",
      timeoutMs: 90_000,
    });

    expect(harness.broker.calls[0]).toMatchObject({
      command: { args: { timeoutMs: 30_000 } },
    });
  });

  test("host timeout reasons reach the agent instead of a generic host failure", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-click",
      ok: false,
      error: {
        code: "browser_timeout",
        message: "Browser element @e3 is covered by <div#overlay.cookie-banner>.",
        retryable: true,
      },
    });

    const response = await harness.execute("browser_click", { browserId: BROWSER_ID, ref: "@e3" });

    expect(response.content).toEqual([
      { type: "text", text: "Browser element @e3 is covered by <div#overlay.cookie-banner>." },
    ]);
  });

  test("scroll defaults a missing axis to zero", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_scroll", { browserId: BROWSER_ID, deltaY: 400 });

    expect(parsed).toMatchObject({ success: true, data: { deltaX: 0, deltaY: 400 } });
  });

  test("upload accepts a single file path string", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_upload", {
      browserId: BROWSER_ID,
      ref: "@e1",
      filePaths: "/repo/a.png",
    });

    expect(parsed).toMatchObject({ success: true, data: { filePaths: ["/repo/a.png"] } });
  });

  test("logs clamps maxEntries to 200 instead of rejecting", () => {
    const harness = new BrowserToolHarness();

    const parsed = harness.validate("browser_logs", { browserId: BROWSER_ID, maxEntries: 500 });

    expect(parsed).toMatchObject({ success: true, data: { maxEntries: 200 } });
  });

  test("screenshot writes the PNG to savePath relative to the agent cwd", async () => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-shot-"));
    try {
      const harness = new BrowserToolHarness({
        id: "agent-1",
        cwd: dir,
        workspaceId: "wks_workspace_a",
      });
      harness.broker.setResponse({
        requestId: "req-shot",
        ok: true,
        result: {
          command: "screenshot",
          browserId: BROWSER_ID,
          mimeType: "image/png",
          dataBase64: Buffer.from("png-bytes").toString("base64"),
          width: 10,
          height: 10,
        },
      });

      const response = await harness.execute("browser_screenshot", {
        browserId: BROWSER_ID,
        savePath: "shots/home.png",
      });

      const saved = join(dir, "shots/home.png");
      expect(await readFile(saved, "utf8")).toBe("png-bytes");
      expect(response.content[0]?.text).toContain(`Saved screenshot to ${saved}.`);
      expect(response.content[1]).toMatchObject({ type: "image" });
      expect(response.structuredContent).toMatchObject({ savedPath: saved });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("network export resolves path against the cwd and ~/ and summarizes the file", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-home-"));
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const harness = new BrowserToolHarness();
      harness.broker.setResponse({
        requestId: "req-export",
        ok: true,
        result: {
          command: "network_export",
          browserId: BROWSER_ID,
          path: "/repo/captures/flow.har",
          bytes: 20_480,
          entries: 12,
          pages: 2,
          pendingCount: 1,
          droppedCount: 0,
          bodies: {
            embedded: 9,
            truncated: 1,
            unavailable: {
              binary: 1,
              evicted: 0,
              budget: 0,
              redirect: 1,
              failed: 0,
              notCaptured: 0,
            },
          },
          webSockets: { sockets: 1, frames: 6, framesDropped: 0 },
          redactions: {
            headers: 2,
            cookies: 3,
            parameters: 0,
            bodyFields: 1,
            propagated: 4,
            jwts: 0,
          },
          hosts: [
            { host: "api.shop.test", requests: 10 },
            { host: "shop.test", requests: 2 },
          ],
        },
      });

      const response = await harness.execute("browser_network", {
        browserId: BROWSER_ID,
        action: "export",
        path: "captures/flow.har",
        urlIncludes: "/api/",
        maxEntries: 5,
      });
      await harness.execute("browser_network", {
        browserId: BROWSER_ID,
        action: "export",
        path: "~/flow.har",
        bodies: "none",
        overwrite: true,
      });
      await harness.execute("browser_network", { browserId: BROWSER_ID, action: "export" });

      expect(harness.broker.calls.map((call) => call.command)).toEqual([
        {
          command: "network_export",
          args: {
            browserId: BROWSER_ID,
            path: "/repo/captures/flow.har",
            urlIncludes: "/api/",
            bodies: "api",
            includeWebSocket: true,
            overwrite: false,
          },
        },
        {
          command: "network_export",
          args: {
            browserId: BROWSER_ID,
            path: join(home, "flow.har"),
            bodies: "none",
            includeWebSocket: true,
            overwrite: true,
          },
        },
        {
          command: "network_export",
          args: { browserId: BROWSER_ID, bodies: "api", includeWebSocket: true, overwrite: false },
        },
      ]);
      expect(response.content[0]?.text).toBe(
        [
          "Exported 12 entries on 2 pages to /repo/captures/flow.har (20.0 KB), a sanitized HAR 1.2 file on the machine that runs the Daseo desktop app. The capture keeps running.",
          "Response bodies: 9 embedded (1 cut at 2 MB); not in the file: 1 binary, 1 redirect.",
          "WebSockets: 1 with 6 frames.",
          "Redacted: 2 headers, 3 cookies, 1 bodyFields, 4 propagated. 1 still in flight were not included.",
          "Hosts: api.shop.test 10, shop.test 2.",
        ].join("\n"),
      );

      const noCwd = new BrowserToolHarness(null, "agent-1");
      const refused = await noCwd.execute("browser_network", {
        browserId: BROWSER_ID,
        action: "export",
        path: "flow.har",
      });
      expect(noCwd.broker.calls).toEqual([]);
      expect(refused.content[0]?.text).toContain("is relative and this agent has no cwd");
    } finally {
      process.env.HOME = previousHome;
      await rm(home, { recursive: true, force: true });
    }
  });

  test("network export says how many non-network requests it left out (skippedNonNetwork)", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-export",
      ok: true,
      result: {
        command: "network_export",
        browserId: BROWSER_ID,
        path: "/repo/flow.har",
        bytes: 512,
        entries: 1,
        pages: 0,
        pendingCount: 0,
        droppedCount: 0,
        skippedNonNetwork: 3,
        bodies: { embedded: 1, truncated: 0, unavailable: {} },
        webSockets: { sockets: 0, frames: 0, framesDropped: 0 },
        redactions: {},
        hosts: [{ host: "shop.test", requests: 1 }],
      },
    });

    const response = await harness.execute("browser_network", {
      browserId: BROWSER_ID,
      action: "export",
    });

    expect(response.content[0]?.text).toContain(
      "Redacted: nothing.\n3 data:, blob:, or other non-network requests were left out.\nHosts: shop.test 1.",
    );
  });

  test("network export of an empty capture says nothing was written", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-export",
      ok: true,
      result: {
        command: "network_export",
        browserId: BROWSER_ID,
        bytes: 0,
        entries: 0,
        pages: 0,
        pendingCount: 2,
        droppedCount: 0,
        bodies: { embedded: 0, truncated: 0, unavailable: {} },
        webSockets: { sockets: 0, frames: 0, framesDropped: 0 },
        redactions: {},
        hosts: [],
      },
    });

    const response = await harness.execute("browser_network", {
      browserId: BROWSER_ID,
      action: "export",
    });

    expect(response.content[0]?.text).toBe(
      `Nothing to export: the capture on tab ${BROWSER_ID} has no completed requests matching the filters, so no file was written. 2 still in flight were not included.`,
    );
  });

  test("network list asks for response headers only when the agent does, and shows them", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-network-list",
      ok: true,
      result: {
        command: "network",
        browserId: BROWSER_ID,
        action: "list",
        capturing: true,
        entries: [
          {
            seq: 1,
            method: "GET",
            url: "https://shop.test/api/items",
            resourceType: "xhr",
            status: 200,
            startedAt: 1,
            requestHeaders: {},
            responseHeaders: { "x-total-count": "42", "set-cookie": "a=<redacted>\nb=<redacted>" },
          },
        ],
        cursor: 1,
      },
    });

    const response = await harness.execute("browser_network", {
      browserId: BROWSER_ID,
      action: "list",
      includeResponseHeaders: true,
    });
    await harness.execute("browser_network", { browserId: BROWSER_ID, action: "list" });

    expect(harness.broker.calls.map((call) => call.command.args)).toEqual([
      expect.objectContaining({ includeResponseHeaders: true }),
      expect.not.objectContaining({ includeResponseHeaders: expect.anything() }),
    ]);
    expect(response.content[0]?.text).toContain(
      "  response headers: x-total-count: 42; set-cookie: a=<redacted>, b=<redacted>",
    );
  });

  test("screenshot savePath expands ~/ and refuses a relative path without a cwd", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-home-"));
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const payload = {
        requestId: "req-shot",
        ok: true,
        result: {
          command: "screenshot",
          browserId: BROWSER_ID,
          mimeType: "image/png",
          dataBase64: Buffer.from("png").toString("base64"),
          width: 1,
          height: 1,
        },
      } satisfies BrowserToolsResponsePayload;
      const withCwd = new BrowserToolHarness();
      withCwd.broker.setResponse(payload);
      await withCwd.execute("browser_screenshot", { browserId: BROWSER_ID, savePath: "~/a.png" });
      expect(await readFile(join(home, "a.png"), "utf8")).toBe("png");

      const noCwd = new BrowserToolHarness(null, "agent-1");
      noCwd.broker.setResponse(payload);
      const response = await noCwd.execute("browser_screenshot", {
        browserId: BROWSER_ID,
        savePath: "b.png",
      });
      expect(response.content[0]?.text).toContain("is relative and this agent has no cwd");
    } finally {
      process.env.HOME = previousHome;
      await rm(home, { recursive: true, force: true });
    }
  });

  test("tab tools keep empty context when there is no caller agent", async () => {
    const harness = new BrowserToolHarness(null, null);
    harness.broker.setResponse(snapshotPayload());

    const response = await harness.execute("browser_snapshot", { browserId: BROWSER_ID });

    expect(harness.broker.calls).toEqual([
      { command: { command: "snapshot", args: { browserId: BROWSER_ID } } },
    ]);
    expect(response.structuredContent).toEqual({
      ok: true,
      result: snapshotPayload().result,
      context: { browserId: BROWSER_ID },
    });
  });

  test("navigate text carries the HTTP status and calls out error pages", async () => {
    const harness = new BrowserToolHarness();
    const navigate = async (result: Record<string, unknown>) => {
      harness.broker.setResponse({
        requestId: "req-navigate",
        ok: true,
        result: { command: "navigate", browserId: BROWSER_ID, ...result },
      } as BrowserToolsResponsePayload);
      return (
        await harness.execute("browser_navigate", { browserId: BROWSER_ID, url: "example.com" })
      ).content[0]?.text;
    };

    expect(await navigate({ url: "https://example.com/" })).toBe(
      "Navigated browser to https://example.com/.",
    );
    expect(await navigate({ url: "https://example.com/", httpStatus: 200 })).toBe(
      "Navigated to https://example.com/ (HTTP 200).",
    );
    expect(await navigate({ url: "https://example.com/gone", httpStatus: 404 })).toBe(
      "Navigated to https://example.com/gone, but the server answered HTTP 404 Not Found. The page content is the site's error page.",
    );
  });

  test("back, forward, and reload keep their text without a status and add it with one", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-back",
      ok: true,
      result: { command: "back", browserId: BROWSER_ID },
    });
    const plain = await harness.execute("browser_back", { browserId: BROWSER_ID });
    harness.broker.setResponse({
      requestId: "req-reload",
      ok: true,
      result: {
        command: "reload",
        browserId: BROWSER_ID,
        url: "https://example.com/down",
        httpStatus: 503,
        httpStatusText: "Service Unavailable",
      },
    });
    const failed = await harness.execute("browser_reload", { browserId: BROWSER_ID });

    expect(plain.content[0]?.text).toBe("Browser back complete.");
    expect(failed.content[0]?.text).toBe(
      "Browser reload complete: https://example.com/down, but the server answered HTTP 503 Service Unavailable. The page content is the site's error page.",
    );
  });

  test("read sends defaults, says when main fell back, and keeps the body out of structuredContent", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-read",
      ok: true,
      result: {
        command: "read",
        browserId: BROWSER_ID,
        url: "https://shop.example/p/1",
        title: "Tee",
        format: "markdown",
        scope: "page",
        content: 'Structured data:\n- Product: "Tee" · 7000 KRW · SoldOut\n\n# Tee',
        truncated: false,
        stats: { chars: 54, links: 0, structuredDataFound: true },
      },
    });

    const response = await harness.execute("browser_read", { browserId: BROWSER_ID });

    expect(harness.broker.calls[0]?.command).toEqual({
      command: "read",
      args: { browserId: BROWSER_ID, scope: "main", links: true, maxChars: 40_000 },
    });
    expect(response.content).toEqual([
      {
        type: "text",
        text: [
          "Title: Tee",
          "URL: https://shop.example/p/1",
          "Read: whole page (no main content detected), 54 chars.",
          "",
          'Structured data:\n- Product: "Tee" · 7000 KRW · SoldOut\n\n# Tee',
        ].join("\n"),
      },
    ]);
    expect(response.structuredContent).toMatchObject({
      ok: true,
      result: { command: "read", scope: "page", stats: { chars: 54 } },
    });
    expect(
      (response.structuredContent as { result: Record<string, unknown> }).result.content,
    ).toBeUndefined();
  });

  test("read says when a product page was read whole instead of through Readability", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-read",
      ok: true,
      result: {
        command: "read",
        browserId: BROWSER_ID,
        url: "https://hdex.co.kr/product/889",
        title: "HDEX",
        format: "markdown",
        scope: "page",
        mainFallback: "product_page",
        content: "# 메인로고 삭스 4 color",
        truncated: false,
        stats: { chars: 4510, links: 12, structuredDataFound: true },
      },
    });

    const response = await harness.execute("browser_read", { browserId: BROWSER_ID });

    expect(response.content[0]?.text).toContain("Read: whole page (product page), 4,510 chars.");
  });

  test("wait says networkidle when that is what matched", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "networkidle" },
    });

    const response = await harness.execute("browser_wait", {
      browserId: BROWSER_ID,
      load: "networkidle",
    });

    expect(response.content).toEqual([{ type: "text", text: "Browser wait matched networkidle." }]);
  });

  test("read clamps maxChars to 120000 and passes a ref", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-read",
      ok: true,
      result: {
        command: "read",
        browserId: BROWSER_ID,
        url: "https://example.com",
        title: "Example",
        format: "markdown",
        scope: "ref",
        content: "x",
        truncated: true,
        stats: { chars: 200_000, links: 0, structuredDataFound: false },
      },
    });

    const response = await harness.execute("browser_read", {
      browserId: BROWSER_ID,
      ref: "@e4",
      maxChars: 500_000,
    });

    expect(harness.broker.calls[0]?.command).toEqual({
      command: "read",
      args: { browserId: BROWSER_ID, scope: "main", ref: "@e4", links: true, maxChars: 120_000 },
    });
    expect(response.content[0]?.text).toContain(
      "Read: one element, 200,000 chars, truncated to maxChars; raise maxChars (up to 120000) or read one element with ref.",
    );
  });

  test("find lists matches with refs, states, and landmarks", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-find",
      ok: true,
      result: {
        command: "find",
        browserId: BROWSER_ID,
        matches: [
          { ref: "@e12", role: "button", name: "장바구니 담기", states: [], landmark: "main" },
          {
            role: "button",
            name: "장바구니",
            states: ["disabled=true"],
            landmark: 'navigation "상단 메뉴"',
          },
        ],
        total: 3,
      },
    });

    const response = await harness.execute("browser_find", {
      browserId: BROWSER_ID,
      role: "button",
      name: "장바구니",
      limit: 2,
    });

    expect(harness.broker.calls[0]?.command).toEqual({
      command: "find",
      args: { browserId: BROWSER_ID, role: "button", name: "장바구니", exact: false, limit: 2 },
    });
    expect(response.content[0]?.text).toBe(
      [
        'Found 3 matches for role=button name~"장바구니" (showing 2; raise limit up to 50 to see more).',
        '- button "장바구니 담기" [ref=@e12] in main',
        '- button "장바구니" [disabled=true] in navigation "상단 메뉴"',
      ].join("\n"),
    );
  });

  test("find says how to proceed when nothing matches", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-find",
      ok: true,
      result: { command: "find", browserId: BROWSER_ID, matches: [], total: 0 },
    });

    const response = await harness.execute("browser_find", {
      browserId: BROWSER_ID,
      name: "Buy",
      exact: true,
    });

    expect(response.content[0]?.text).toBe(
      'No match for name="Buy". Take a browser_snapshot to see the page\'s roles and names.',
    );
  });

  test("find requires a role or name and rejects an invalid regular expression", () => {
    const harness = new BrowserToolHarness();

    expect(harness.validate("browser_find", { browserId: BROWSER_ID })).toMatchObject({
      success: false,
      error: {
        issues: [expect.objectContaining({ message: "browser_find requires role, name, or both" })],
      },
    });
    expect(
      harness.validate("browser_find", { browserId: BROWSER_ID, name: "/[a-/i" }),
    ).toMatchObject({
      success: false,
      error: {
        issues: [
          expect.objectContaining({
            path: ["name"],
            message: expect.stringContaining("name is not a valid regular expression"),
          }),
        ],
      },
    });
    expect(
      harness.validate("browser_find", { browserId: BROWSER_ID, name: "/add|buy/i" }).success,
    ).toBe(true);
  });
});

describe("what a result admits (delta 190)", () => {
  const answered = async (
    toolName: string,
    input: Record<string, unknown>,
    result: Record<string, unknown>,
    events?: unknown[],
  ): Promise<string> => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req",
      ok: true,
      result: { browserId: BROWSER_ID, ...result },
      ...(events ? { events } : {}),
    } as never);
    const response = await harness.execute(toolName, { browserId: BROWSER_ID, ...input });
    return response.content[0]?.text ?? "";
  };

  test.each([
    ["too_tall", "too tall for one picture"],
    ["out_of_time", "the page needs longer than a picture may take"],
  ])("a page longer than its picture: %s", async (reason, why) => {
    const text = await answered(
      "browser_screenshot",
      { fullPage: true },
      {
        command: "screenshot",
        mimeType: "image/png",
        dataBase64: "iVBORw0KGgo=",
        width: 1280,
        height: 26_214,
        pageCut: { pageHeight: 30_000, shownHeight: 26_214, reason },
      },
    );
    expect(text).toContain(`The page is 30000 px tall, the picture shows the first 26214 (${why})`);
  });

  test("a page still waiting for a file, and one whose process was ended", async () => {
    const url = "https://a.test/";
    const waiting = await answered(
      "browser_navigate",
      { url },
      { command: "navigate", url, httpStatus: 200, stillLoading: ["https://a.test/never.css"] },
    );
    expect(waiting).toContain("still waiting for https://a.test/never.css");
    const restarted = await answered(
      "browser_reload",
      {},
      { command: "reload", url, httpStatus: 200, restarted: true },
    );
    expect(restarted).toContain("its process was ended");
  });

  test("the id of a tab a click opened, dropped lines, and a capture started over", async () => {
    const click = await answered(
      "browser_click",
      { ref: "@e1" },
      { command: "click", ref: "@e1" },
      [
        {
          type: "tab_opened",
          browserId: BROWSER_ID,
          timestamp: 1,
          url: "https://a.test/new",
          popupBrowserId: POPUP_BROWSER_ID,
        },
      ],
    );
    expect(click).toContain(`in new tab browserId=${POPUP_BROWSER_ID}`);
    const logs = await answered(
      "browser_logs",
      {},
      { command: "logs", console: [], network: [], droppedConsoleCount: 31 },
    );
    expect(logs).toContain("31 older console messages were dropped");
    const network = await answered(
      "browser_network",
      { action: "start" },
      { command: "network", action: "start", capturing: true, clearedCount: 1 },
    );
    expect(network).toContain("it started over and 1 captured request was dropped");
  });
});

describe("argument aliases and refusal guidance (delta 129)", () => {
  const ALIAS_CASES: Array<{
    tool: string;
    base: Record<string, unknown>;
    alias: string;
    parameter: string;
    value: unknown;
    other: unknown;
  }> = [
    {
      tool: "browser_find",
      base: {},
      alias: "text",
      parameter: "name",
      value: "Sign in",
      other: "Buy",
    },
    {
      tool: "browser_find",
      base: {},
      alias: "query",
      parameter: "name",
      value: "Sign in",
      other: "Buy",
    },
    {
      tool: "browser_evaluate",
      base: {},
      alias: "fn",
      parameter: "function",
      value: "() => document.title",
      other: "() => 1",
    },
    {
      tool: "browser_wait",
      base: { text: "Ready" },
      alias: "timeout",
      parameter: "timeoutMs",
      value: 1000,
      other: 2000,
    },
    {
      tool: "browser_wait",
      base: { text: "Ready" },
      alias: "time",
      parameter: "timeoutMs",
      value: 1000,
      other: 2000,
    },
    {
      tool: "browser_wait",
      base: { text: "Ready" },
      alias: "timeMs",
      parameter: "timeoutMs",
      value: 1000,
      other: 2000,
    },
    {
      tool: "browser_wait",
      base: {},
      alias: "function",
      parameter: "script",
      value: "() => window.ready",
      other: "() => 1",
    },
    {
      tool: "browser_wait",
      base: {},
      alias: "condition",
      parameter: "script",
      value: "window.ready",
      other: "1",
    },
    {
      tool: "browser_logs",
      base: {},
      alias: "limit",
      parameter: "maxEntries",
      value: 20,
      other: 30,
    },
    {
      tool: "browser_network",
      base: { action: "list" },
      alias: "limit",
      parameter: "maxEntries",
      value: 20,
      other: 30,
    },
    {
      tool: "browser_screenshot",
      base: {},
      alias: "path",
      parameter: "savePath",
      value: "/tmp/a.png",
      other: "/tmp/b.png",
    },
    {
      tool: "browser_screenshot",
      base: {},
      alias: "filename",
      parameter: "savePath",
      value: "a.png",
      other: "b.png",
    },
    {
      tool: "browser_snapshot",
      base: {},
      alias: "interactiveOnly",
      parameter: "interactive",
      value: true,
      other: false,
    },
  ];

  for (const { tool, base, alias, parameter, value, other } of ALIAS_CASES) {
    test(`${tool} ${alias} → ${parameter}: alias only, real only, both equal, both different`, () => {
      const harness = new BrowserToolHarness();
      const input = { browserId: BROWSER_ID, ...base };

      const aliasOnly = harness.validate(tool, { ...input, [alias]: value });
      expect(aliasOnly.success).toBe(true);
      expect(aliasOnly.data).toMatchObject({ [parameter]: value });
      expect(aliasOnly.data).not.toHaveProperty(alias);

      expect(harness.validate(tool, { ...input, [parameter]: value }).data).toEqual(
        harness.validate(tool, { ...input, [alias]: value }).data,
      );

      const bothEqual = harness.validate(tool, { ...input, [alias]: value, [parameter]: value });
      expect(bothEqual.success).toBe(true);
      expect(bothEqual.data).not.toHaveProperty(alias);

      const bothDifferent = harness.validate(tool, {
        ...input,
        [alias]: value,
        [parameter]: other,
      });
      expect(bothDifferent.success).toBe(false);
      expect(bothDifferent.error?.issues[0]?.message).toContain(`does not take "${alias}"`);
    });
  }

  test("browser_find text reaches the host as name", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.setResponse({
      requestId: "req-find",
      ok: true,
      result: { command: "find", browserId: BROWSER_ID, matches: [], total: 0 },
    });

    await harness.execute("browser_find", { browserId: BROWSER_ID, text: "Sign in" });

    expect(harness.broker.calls[0]?.command).toEqual({
      command: "find",
      args: { browserId: BROWSER_ID, name: "Sign in", exact: false, limit: 10 },
    });
  });

  for (const alias of ["expression", "script", "code"]) {
    test(`browser_evaluate ${alias} becomes a function that returns the expression or calls the function`, async () => {
      const harness = new BrowserToolHarness();
      const run = async (source: string, ...args: unknown[]): Promise<unknown> => {
        const parsed = harness.validate("browser_evaluate", {
          browserId: BROWSER_ID,
          [alias]: source,
        });
        expect(parsed.success).toBe(true);
        const functionSource = (parsed.data as { function: string }).function;
        // The same check the desktop host runs before inlining the source.
        const userFunction = new Function(`return (${functionSource}\n);`)() as (
          ...callArgs: unknown[]
        ) => Promise<unknown>;
        expect(typeof userFunction).toBe("function");
        return userFunction(...args);
      };

      await expect(run("1 + 1")).resolves.toBe(2);
      await expect(run("(() => { const a = 2; return a * 3; })()")).resolves.toBe(6);
      await expect(run("'done';")).resolves.toBe("done");
      await expect(run("await Promise.resolve(4)")).resolves.toBe(4);
      await expect(run("() => 3")).resolves.toBe(3);
      await expect(run("(element) => element.id", { id: "submit" })).resolves.toBe("submit");
      await expect(run("async () => { return 5; }")).resolves.toBe(5);
      // Statements run as the function's body.
      await expect(run("return 'title'")).resolves.toBe("title");
      await expect(run("const a = 1; return a + 1")).resolves.toBe(2);
      await expect(run("const [element] = args; return element.id;", { id: "x" })).resolves.toBe(
        "x",
      );
      // Two expression statements are a body without return: the result is undefined.
      await expect(run("'title'; 1 + 1")).resolves.toBeUndefined();
    });
  }

  test("a script alias that parses neither as an expression nor as a body keeps the refusal and its hint", () => {
    const harness = new BrowserToolHarness();
    const message = (tool: string, input: Record<string, unknown>) =>
      harness
        .validate(tool, { browserId: BROWSER_ID, ...input })
        .error?.issues.find((issue) => issue.code === "unrecognized_keys")?.message;

    expect(message("browser_evaluate", { expression: "document.title ===" })).toBe(
      'browser_evaluate does not take "expression". Use expression → function. Parameters: function, ref, browserId, dialog, promptText.',
    );
    expect(message("browser_evaluate", { script: "return (" })).toBe(
      'browser_evaluate does not take "script". Use script → function. Parameters: function, ref, browserId, dialog, promptText.',
    );
    expect(message("browser_evaluate", { code: "if (" })).toContain("Use code → function.");
    expect(message("browser_wait", { condition: "document.readyState ===" })).toContain(
      'browser_wait does not take "condition". Use condition → script.',
    );
    expect(message("browser_wait", { function: "() => {" })).toContain("Use function → script.");
  });

  test("browser_wait function and condition keep an expression or function source and wrap a body", () => {
    const harness = new BrowserToolHarness();
    const script = (input: Record<string, unknown>) =>
      (
        harness.validate("browser_wait", { browserId: BROWSER_ID, ...input }).data as {
          script?: string;
        }
      ).script;

    expect(script({ function: "() => document.readyState === 'complete'" })).toBe(
      "() => document.readyState === 'complete'",
    );
    expect(script({ condition: "document.readyState === 'complete';" })).toBe(
      "document.readyState === 'complete'",
    );
    expect(script({ condition: "return document.readyState === 'complete'" })).toBe(
      "async () => {\nreturn document.readyState === 'complete'\n}",
    );
  });

  test("browser_evaluate takes two aliases that agree and refuses two that disagree", () => {
    const harness = new BrowserToolHarness();
    expect(
      harness.validate("browser_evaluate", {
        browserId: BROWSER_ID,
        expression: "document.title",
        script: "document.title",
      }).success,
    ).toBe(true);
    const disagree = harness.validate("browser_evaluate", {
      browserId: BROWSER_ID,
      expression: "document.title",
      script: "location.href",
    });
    expect(disagree.success).toBe(false);
    expect(disagree.error?.issues[0]?.message).toContain('does not take "script"');
  });

  const ELEMENT_SENTENCE =
    "This tool takes a ref from browser_snapshot or browser_find, not a selector, text, or coordinates; call browser_find (role, name) first.";

  test("element tools answer a selector, text, or coordinates with where refs come from", () => {
    const harness = new BrowserToolHarness();
    const cases: Array<[string, Record<string, unknown>]> = [
      ["browser_click", { selector: "#buy" }],
      ["browser_click", { text: "Buy" }],
      ["browser_click", { x: 10, y: 20 }],
      ["browser_hover", { selector: ".menu" }],
      ["browser_hover", { text: "Menu" }],
      ["browser_fill", { selector: "#email", value: "a@b.c" }],
      ["browser_select", { selector: "#size", value: "M" }],
    ];
    for (const [tool, input] of cases) {
      const message = harness
        .validate(tool, { browserId: BROWSER_ID, ...input })
        .error?.issues.find((issue) => issue.code === "unrecognized_keys")?.message;
      expect(message, `${tool} ${JSON.stringify(input)}`).toMatch(
        new RegExp(
          `^${tool} does not take .*\\. Parameters: .*\\. ${escapeRegExp(ELEMENT_SENTENCE)}$`,
        ),
      );
      expect(message).not.toContain("or interactive");
    }

    const fillText = harness.validate("browser_fill", {
      browserId: BROWSER_ID,
      ref: "@e1",
      text: "a",
    });
    expect(
      fillText.error?.issues.find((issue) => issue.code === "unrecognized_keys")?.message,
    ).toBe(
      'browser_fill does not take "text". Use text → value. Parameters: ref, value, browserId, snapshot.',
    );

    const typeSelector = harness.validate("browser_type", {
      browserId: BROWSER_ID,
      selector: "#q",
      text: "hello",
    });
    expect(typeSelector.error?.issues[0]?.message).toContain(
      "browser_type takes a ref from browser_snapshot or browser_find, not a selector or coordinates; call browser_find (role, name) first, or leave ref out to type into the focused element.",
    );
    expect(harness.validate("browser_type", { browserId: BROWSER_ID, text: "hello" }).success).toBe(
      true,
    );
  });

  test("wait, scroll, and snapshot name their real parameters", () => {
    const harness = new BrowserToolHarness();
    const message = (tool: string, input: Record<string, unknown>) =>
      harness.validate(tool, { browserId: BROWSER_ID, ...input }).error?.issues[0]?.message;

    expect(message("browser_wait", { loadState: "networkidle" })).toContain(
      "Use loadState → load (load or networkidle).",
    );
    expect(message("browser_wait", { urlIncludes: "/done" })).toContain(
      "Use urlIncludes → url (any part of the URL).",
    );
    for (const input of [{ x: 0, y: 400 }, { direction: "down" }, { amount: 3 }]) {
      expect(message("browser_scroll", input)).toMatch(
        /browser_scroll moves by deltaX and deltaY in CSS pixels \(positive deltaY scrolls down, negative up\); pass ref to scroll with the pointer over one element\.$/,
      );
    }
    expect(message("browser_snapshot", { scope: "main" })).toContain(
      "Use scope → ref (one element's subtree; browser_read takes scope).",
    );
    expect(message("browser_snapshot", { maxNodes: 50 })).toContain(
      "Use maxNodes → interactive (only elements with refs).",
    );
  });

  test("other unknown parameters are refused exactly as before", () => {
    const harness = new BrowserToolHarness();
    const message = (tool: string, input: Record<string, unknown>) =>
      harness.validate(tool, { browserId: BROWSER_ID, ...input }).error?.issues[0]?.message;

    expect(message("browser_click", { ref: "@e1", force: true })).toBe(
      'browser_click does not take "force". Parameters: ref, browserId, button, doubleClick, modifiers, dialog, promptText, snapshot.',
    );
    expect(message("browser_read", { text: "x" })).toBe(
      'browser_read does not take "text". Parameters: browserId, scope, ref, links, maxChars.',
    );
    expect(message("browser_snapshot", { selector: "main" })).toBe(
      'browser_snapshot does not take "selector". Use selector → ref (from browser_find) or interactive. Parameters: browserId, ref, interactive.',
    );
    expect(message("browser_find", { name: "a", filter: "b" })).toBe(
      'browser_find does not take "filter". Use filter → ref or interactive. Parameters: browserId, role, name, exact, limit.',
    );
  });

  test("a missing ref, function, or action says what to pass", () => {
    const harness = new BrowserToolHarness();
    const missing = (tool: string, input: Record<string, unknown>, field: string) =>
      harness
        .validate(tool, { browserId: BROWSER_ID, ...input })
        .error?.issues.find((issue) => issue.path[0] === field)?.message;

    for (const tool of ["browser_click", "browser_hover"]) {
      expect(missing(tool, {}, "ref")).toBe(
        "Required: a ref (like @e12) from browser_snapshot or browser_find (role, name) of the same tab.",
      );
    }
    expect(missing("browser_fill", { value: "x" }, "ref")).toBe(
      "Required: a ref (like @e12) from browser_snapshot or browser_find (role, name) of the same tab.",
    );
    expect(missing("browser_click", { ref: "button" }, "ref")).not.toContain("Required");
    expect(missing("browser_evaluate", {}, "function")).toBe(
      "Required: function, JavaScript source such as () => document.title; with ref, the element is its first argument.",
    );
    expect(missing("browser_network", {}, "action")).toBe(
      "Required: action, one of start, stop, list, export; start a capture first, then list or export it, and stop when done.",
    );
    expect(missing("browser_network", { action: "begin" }, "action")).not.toContain("Required");
  });

  test("tools/list schemas do not advertise the aliases and stay strict", () => {
    const harness = new BrowserToolHarness();
    for (const name of harness.toolNames()) {
      const schema = serializePaseoToolInputParameters({
        name,
        description: name,
        inputSchema: harness.config(name).inputSchema,
        handler: async () => ({ content: [] }),
      }) as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      expect(schema.additionalProperties, name).toBe(false);
      for (const { tool, alias } of ALIAS_CASES) {
        if (tool === name && alias !== "function") {
          expect(Object.keys(schema.properties ?? {}), name).not.toContain(alias);
        }
      }
    }
  });
});

describe("browser calls of one turn (delta 175)", () => {
  function denied(message: string): BrowserToolsResponsePayload {
    return {
      requestId: "req",
      ok: false,
      error: { code: "browser_denied", message, retryable: false },
    };
  }

  /** Holds every broker answer until the test gives it. */
  function heldHarness(callerAgentId: string | null = "agent-1") {
    const harness = new BrowserToolHarness(undefined, callerAgentId);
    const pending: Array<{
      command: string;
      answer: (payload: BrowserToolsResponsePayload) => void;
    }> = [];
    harness.broker.execute = (input) =>
      new Promise((resolve) => {
        pending.push({ command: input.command.command, answer: resolve });
      });
    const sent = () => pending.map((call) => call.command);
    return { harness, pending, sent };
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const tab = { browserId: BROWSER_ID };

  test("a failed select followed by a submit submits nothing, and the snapshot still runs", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.queueResponses(denied("No option has that value or label."));
    const [select, submit, snapshot] = await Promise.all([
      harness.execute("browser_select", { ...tab, ref: "@e3", value: "South Korea" }),
      harness.execute("browser_click", { ...tab, ref: "@e9" }),
      harness.execute("browser_snapshot", tab),
    ]);
    expect(harness.broker.calls.map((call) => call.command.command)).toEqual([
      "select",
      "snapshot",
    ]);
    expect(select.content[0]?.text).toBe("No option has that value or label.");
    expect(submit.content[0]?.text).toBe(
      "Not executed: an earlier action in this turn failed (browser_select @e3).",
    );
    expect(submit.structuredContent).toMatchObject({ ok: false, context: { ...tab } });
    expect(snapshot.structuredContent).toMatchObject({ ok: true });

    await harness.execute("browser_click", { ...tab, ref: "@e9" });
    expect(harness.broker.calls.at(-1)?.command.command).toBe("click");
  });

  test("a read sent next to a click waits for it", async () => {
    const { harness, pending, sent } = heldHarness();
    void harness.execute("browser_click", { ...tab, ref: "@e1" });
    void harness.execute("browser_snapshot", tab);
    void harness.execute("browser_network", { ...tab, action: "list" });
    await tick();
    expect(sent()).toEqual(["click"]);
    pending[0]?.answer(listTabsPayload());
    await tick();
    expect(sent()).toEqual(["click", "snapshot", "network"]);
  });

  test("dialogs, closing, listing, the report, and passkeys never wait", async () => {
    const { harness, sent } = heldHarness();
    void harness.execute("browser_wait", { ...tab, text: "Done" });
    void harness.execute("browser_handle_dialog", { ...tab, accept: true });
    void harness.execute("browser_close_tab", tab);
    void harness.execute("browser_list_tabs", {});
    void harness.execute("browser_tab_report", {});
    void harness.execute("browser_passkeys", { ...tab, action: "status" });
    void harness.execute("browser_passkeys", { ...tab, action: "use" });
    void harness.execute("browser_click", { ...tab, ref: "@e1" });
    await tick();
    expect(sent()).toEqual([
      "wait",
      "handle_dialog",
      "close_tab",
      "list_tabs",
      "tab_report",
      "passkeys",
      "passkey_use",
    ]);
  });

  test("calls without an agent id are not queued", async () => {
    const { harness, sent } = heldHarness(null);
    void harness.execute("browser_click", { ...tab, ref: "@e1" });
    void harness.execute("browser_snapshot", tab);
    await tick();
    expect(sent()).toEqual(["click", "snapshot"]);
  });

  test("a dialog opened in the middle of a turn drops the next action; its answer goes through", async () => {
    const harness = new BrowserToolHarness();
    const opened = {
      browserId: BROWSER_ID,
      type: "confirm" as const,
      message: "Delete?",
      openedAt: 1,
    };
    harness.broker.queueResponses({ ...listTabsPayload(), openDialog: opened });
    const [, submit] = await Promise.all([
      harness.execute("browser_click", { ...tab, ref: "@e1" }),
      harness.execute("browser_click", { ...tab, ref: "@e2" }),
    ]);
    expect(submit.content[0]?.text).toContain("opened a page dialog that waits for an answer");
    await harness.execute("browser_handle_dialog", { ...tab, accept: true });
    expect(harness.broker.calls.map((call) => call.command.command)).toEqual([
      "click",
      "handle_dialog",
    ]);
  });

  test("a pause holds its place like any other wait", async () => {
    const { harness, sent } = heldHarness();
    const paused = harness.execute("browser_wait", { ...tab, timeoutMs: 30 });
    void harness.execute("browser_click", { ...tab, ref: "@e1" });
    await tick();
    expect(sent()).toEqual([]);
    await paused;
    await tick();
    expect(sent()).toEqual(["click"]);
  });

  test("only the agent's own connection lets a snapshot show what was written", async () => {
    for (const own of [true, false]) {
      const harness = new BrowserToolHarness(undefined, "agent-1", own);
      await harness.execute("browser_fill", { ...tab, ref: "@e1", value: "a" });
      await harness.execute("browser_type", { ...tab, ref: "@e1", text: "a" });
      await harness.execute("browser_select", { ...tab, ref: "@e1", value: "a" });
      for (const call of harness.broker.calls) {
        expect("valueVisible" in call.command.args).toBe(own);
      }
    }
  });

  test("keepOpen goes with a new tab and marks an open one", async () => {
    const harness = new BrowserToolHarness();
    await harness.execute("browser_new_tab", { url: "https://a.test", keepOpen: "Report" });
    await harness.execute("browser_keep_tab", { ...tab, keepOpen: "Report" });
    await harness.execute("browser_keep_tab", tab);
    expect(harness.broker.calls.map((call) => call.command)).toEqual([
      { command: "new_tab", args: { url: "https://a.test", keepOpen: "Report" } },
      { command: "keep_tab", args: { ...tab, keepOpen: "Report" } },
      { command: "keep_tab", args: tab },
    ]);
    expect(harness.description("browser_new_tab")).toContain(
      "Close each tab you opened with browser_close_tab as soon as you no longer need it; pass keepOpen only for a page the user should look at",
    );
  });

  test.each([
    { changedAfterwards: { label: "Ex" }, says: ': it now shows "Ex"' },
    { changedAfterwards: { label: "" }, says: ": nothing is chosen in it now" },
    { changedAfterwards: {}, says: "" },
  ])(
    "a choice the page put back says so (delta 176): $says",
    async ({ changedAfterwards, says }) => {
      const harness = new BrowserToolHarness();
      harness.broker.queueResponses({
        requestId: "req",
        ok: true,
        result: {
          command: "select",
          browserId: BROWSER_ID,
          ref: "@e3",
          value: "y",
          label: "Why",
          changedAfterwards,
        },
      });
      const response = await harness.execute("browser_select", {
        ...tab,
        ref: "@e3",
        value: "Why",
      });
      expect(response.structuredContent).toMatchObject({ ok: true });
      expect(response.content[0]?.text).toBe(
        `Selected "Why" (value "y") in browser element @e3, but the page changed the field afterwards${says}.`,
      );
    },
  );

  test("a choice matched by its label names both", async () => {
    const harness = new BrowserToolHarness();
    harness.broker.queueResponses({
      requestId: "req",
      ok: true,
      result: {
        command: "select",
        browserId: BROWSER_ID,
        ref: "@e3",
        value: "KR",
        label: "South Korea",
      },
    });
    const response = await harness.execute("browser_select", {
      ...tab,
      ref: "@e3",
      value: "south korea",
    });
    expect(response.content[0]?.text).toBe(
      'Selected "South Korea" (value "KR") in browser element @e3.',
    );
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
