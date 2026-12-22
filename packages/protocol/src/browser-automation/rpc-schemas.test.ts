import { describe, expect, test } from "vitest";

import {
  BrowserAutomationCommandSchema,
  BrowserAutomationExecuteRequestSchema,
  BrowserAutomationExecuteResponseSchema,
  BrowserAutomationResultSchema,
} from "./rpc-schemas.js";

const BROWSER_ID = "11111111-1111-4111-8111-111111111111";
const POPUP_BROWSER_ID = "22222222-2222-4222-8222-222222222222";
const FALLBACK_BROWSER_ID = "1777777777777-abcdef";
const BROWSER_ID_MESSAGE =
  "browserId must be a real id returned by browser_new_tab or browser_list_tabs";
const WAIT_CONDITION_MESSAGE =
  "browser_wait requires exactly one of text, url, selector, script, load, or download";
const FIND_QUERY_MESSAGE = "browser_find requires role, name, or both";

const commandParseCases = [
  {
    name: "click",
    command: { command: "click", args: { browserId: BROWSER_ID, ref: "@e1" } },
    expected: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e1",
        button: "left",
        doubleClick: false,
        modifiers: [],
      },
    },
  },
  {
    name: "click options",
    command: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e1",
        button: "right",
        doubleClick: true,
        modifiers: ["Meta", "Shift"],
      },
    },
    expected: {
      command: "click",
      args: {
        browserId: BROWSER_ID,
        ref: "@e1",
        button: "right",
        doubleClick: true,
        modifiers: ["Meta", "Shift"],
      },
    },
  },
  {
    name: "fill",
    command: {
      command: "fill",
      args: { browserId: BROWSER_ID, ref: "@e1", value: "Ada" },
    },
    expected: {
      command: "fill",
      args: { browserId: BROWSER_ID, ref: "@e1", value: "Ada" },
    },
  },
  {
    name: "type",
    command: {
      command: "type",
      args: { browserId: BROWSER_ID, ref: "@e1", text: "Ada" },
    },
    expected: {
      command: "type",
      args: { browserId: BROWSER_ID, ref: "@e1", text: "Ada" },
    },
  },
  {
    name: "keypress",
    command: { command: "keypress", args: { browserId: BROWSER_ID, key: "Enter" } },
    expected: { command: "keypress", args: { browserId: BROWSER_ID, key: "Enter" } },
  },
  {
    name: "navigate",
    command: {
      command: "navigate",
      args: { browserId: BROWSER_ID, url: "https://example.com/next" },
    },
    expected: {
      command: "navigate",
      args: { browserId: BROWSER_ID, url: "https://example.com/next" },
    },
  },
  {
    name: "back",
    command: { command: "back", args: { browserId: BROWSER_ID } },
    expected: { command: "back", args: { browserId: BROWSER_ID } },
  },
  {
    name: "forward",
    command: { command: "forward", args: { browserId: BROWSER_ID } },
    expected: { command: "forward", args: { browserId: BROWSER_ID } },
  },
  {
    name: "reload",
    command: { command: "reload", args: { browserId: BROWSER_ID } },
    expected: { command: "reload", args: { browserId: BROWSER_ID } },
  },
  {
    name: "screenshot",
    command: { command: "screenshot", args: { browserId: BROWSER_ID } },
    expected: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: false } },
  },
  {
    name: "full page screenshot",
    command: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: true } },
    expected: { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: true } },
  },
  {
    name: "upload",
    command: {
      command: "upload",
      args: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["/tmp/file.txt"] },
    },
    expected: {
      command: "upload",
      args: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["/tmp/file.txt"] },
    },
  },
  {
    name: "select",
    command: {
      command: "select",
      args: { browserId: BROWSER_ID, ref: "@e3", value: "us" },
    },
    expected: {
      command: "select",
      args: { browserId: BROWSER_ID, ref: "@e3", value: "us" },
    },
  },
  {
    name: "hover",
    command: { command: "hover", args: { browserId: BROWSER_ID, ref: "@e4" } },
    expected: { command: "hover", args: { browserId: BROWSER_ID, ref: "@e4" } },
  },
  {
    name: "drag",
    command: {
      command: "drag",
      args: { browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    },
    expected: {
      command: "drag",
      args: { browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    },
  },
  {
    name: "logs",
    command: { command: "logs", args: { browserId: BROWSER_ID } },
    expected: { command: "logs", args: { browserId: BROWSER_ID, maxEntries: 50 } },
  },
  {
    name: "evaluate",
    command: {
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "() => document.title" },
    },
    expected: {
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "() => document.title" },
    },
  },
  {
    name: "evaluate with ref",
    command: {
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "(element) => element.textContent", ref: "@e1" },
    },
    expected: {
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "(element) => element.textContent", ref: "@e1" },
    },
  },
  {
    name: "scroll",
    command: {
      command: "scroll",
      args: { browserId: BROWSER_ID, deltaX: 0, deltaY: 400 },
    },
    expected: {
      command: "scroll",
      args: { browserId: BROWSER_ID, deltaX: 0, deltaY: 400 },
    },
  },
  {
    name: "scroll with ref",
    command: {
      command: "scroll",
      args: { browserId: BROWSER_ID, ref: "@e1", deltaX: 10, deltaY: -20 },
    },
    expected: {
      command: "scroll",
      args: { browserId: BROWSER_ID, ref: "@e1", deltaX: 10, deltaY: -20 },
    },
  },
  {
    name: "resize",
    command: {
      command: "resize",
      args: { browserId: BROWSER_ID, width: 1024, height: 768 },
    },
    expected: {
      command: "resize",
      args: { browserId: BROWSER_ID, width: 1024, height: 768 },
    },
  },
  {
    name: "close_tab",
    command: {
      command: "close_tab",
      args: { browserId: BROWSER_ID },
    },
    expected: {
      command: "close_tab",
      args: { browserId: BROWSER_ID },
    },
  },
] as const;

const resultParseCases = [
  {
    name: "snapshot",
    result: {
      command: "snapshot",
      browserId: BROWSER_ID,
      workspaceId: "workspace-1",
      url: "https://example.com/form",
      title: "Fixture",
      format: "aria-yaml",
      snapshot: '- document "Fixture"\n  - textbox "Name" [ref=@e1]',
      truncated: false,
      stats: { nodeCount: 2, refCount: 1, textLength: 52, iframeCount: 0, maxDepth: 1 },
    },
    expected: {
      command: "snapshot",
      browserId: BROWSER_ID,
      workspaceId: "workspace-1",
      url: "https://example.com/form",
      title: "Fixture",
      format: "aria-yaml",
      snapshot: '- document "Fixture"\n  - textbox "Name" [ref=@e1]',
      truncated: false,
      stats: { nodeCount: 2, refCount: 1, textLength: 52, iframeCount: 0, maxDepth: 1 },
    },
  },
  {
    name: "click",
    result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
    expected: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
  },
  {
    name: "fill",
    result: { command: "fill", browserId: BROWSER_ID, ref: "@e1" },
    expected: { command: "fill", browserId: BROWSER_ID, ref: "@e1" },
  },
  {
    name: "wait",
    result: { command: "wait", browserId: BROWSER_ID, matched: "text" },
    expected: { command: "wait", browserId: BROWSER_ID, matched: "text" },
  },
  {
    name: "type",
    result: { command: "type", browserId: BROWSER_ID, ref: "@e1" },
    expected: { command: "type", browserId: BROWSER_ID, ref: "@e1" },
  },
  {
    name: "keypress",
    result: { command: "keypress", browserId: BROWSER_ID, key: "Enter" },
    expected: { command: "keypress", browserId: BROWSER_ID, key: "Enter" },
  },
  {
    name: "navigate",
    result: { command: "navigate", browserId: BROWSER_ID, url: "https://example.com/next" },
    expected: { command: "navigate", browserId: BROWSER_ID, url: "https://example.com/next" },
  },
  {
    name: "back",
    result: { command: "back", browserId: BROWSER_ID },
    expected: { command: "back", browserId: BROWSER_ID },
  },
  {
    name: "forward",
    result: { command: "forward", browserId: BROWSER_ID },
    expected: { command: "forward", browserId: BROWSER_ID },
  },
  {
    name: "reload",
    result: { command: "reload", browserId: BROWSER_ID },
    expected: { command: "reload", browserId: BROWSER_ID },
  },
  {
    name: "screenshot",
    result: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
      width: 100,
      height: 50,
    },
    expected: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
      width: 100,
      height: 50,
    },
  },
  {
    name: "full page screenshot",
    result: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
      width: 390,
      height: 1200,
    },
    expected: {
      command: "screenshot",
      browserId: BROWSER_ID,
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
      width: 390,
      height: 1200,
    },
  },
  {
    name: "upload",
    result: {
      command: "upload",
      browserId: BROWSER_ID,
      ref: "@e1",
      filePaths: ["/tmp/file.txt"],
    },
    expected: {
      command: "upload",
      browserId: BROWSER_ID,
      ref: "@e1",
      filePaths: ["/tmp/file.txt"],
    },
  },
  {
    name: "select",
    result: { command: "select", browserId: BROWSER_ID, ref: "@e3", value: "us" },
    expected: { command: "select", browserId: BROWSER_ID, ref: "@e3", value: "us" },
  },
  {
    name: "select the page changed afterwards",
    result: {
      command: "select",
      browserId: BROWSER_ID,
      ref: "@e3",
      value: "us",
      changedAfterwards: { label: "Choose" },
    },
    expected: {
      command: "select",
      browserId: BROWSER_ID,
      ref: "@e3",
      value: "us",
      changedAfterwards: { label: "Choose" },
    },
  },
  {
    name: "hover",
    result: { command: "hover", browserId: BROWSER_ID, ref: "@e4" },
    expected: { command: "hover", browserId: BROWSER_ID, ref: "@e4" },
  },
  {
    name: "drag",
    result: { command: "drag", browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
    expected: { command: "drag", browserId: BROWSER_ID, sourceRef: "@e4", targetRef: "@e5" },
  },
  {
    name: "logs",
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
    expected: {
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
  {
    name: "evaluate",
    result: {
      command: "evaluate",
      browserId: BROWSER_ID,
      resultJson: '{"title":"Fixture"}',
      truncated: false,
    },
    expected: {
      command: "evaluate",
      browserId: BROWSER_ID,
      resultJson: '{"title":"Fixture"}',
      truncated: false,
    },
  },
  {
    name: "scroll",
    result: {
      command: "scroll",
      browserId: BROWSER_ID,
      ref: "@e1",
      deltaX: 10,
      deltaY: 400,
      x: 40,
      y: 30,
    },
    expected: {
      command: "scroll",
      browserId: BROWSER_ID,
      ref: "@e1",
      deltaX: 10,
      deltaY: 400,
      x: 40,
      y: 30,
    },
  },
  {
    name: "resize",
    result: {
      command: "resize",
      browserId: BROWSER_ID,
      width: 1024,
      height: 768,
    },
    expected: {
      command: "resize",
      browserId: BROWSER_ID,
      width: 1024,
      height: 768,
    },
  },
  {
    name: "close_tab",
    result: {
      command: "close_tab",
      browserId: BROWSER_ID,
    },
    expected: {
      command: "close_tab",
      browserId: BROWSER_ID,
    },
  },
] as const;

describe("browser automation execute RPC schemas", () => {
  test("list tabs reads workspace from the request envelope", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-list-tabs",
      workspaceId: "workspace-1",
      command: { command: "list_tabs", args: {} },
    });

    expect(parsed).toEqual({
      type: "browser.automation.execute.request",
      requestId: "req-list-tabs",
      workspaceId: "workspace-1",
      command: { command: "list_tabs", args: {} },
    });
  });

  test("new tab reads workspace from the request envelope", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-new-tab",
      workspaceId: "workspace-1",
      command: { command: "new_tab", args: { url: "https://example.com" } },
    });

    expect(parsed.command).toEqual({
      command: "new_tab",
      args: { url: "https://example.com" },
    });
  });

  test("tab commands require a browser id from browser_new_tab or browser_list_tabs", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-snapshot",
      workspaceId: "workspace-1",
      command: { command: "snapshot", args: {} },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test("tab commands reject hallucinated browser ids", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-snapshot",
      workspaceId: "workspace-1",
      command: { command: "snapshot", args: { browserId: "default" } },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test("tab commands parse browser ids produced by the fallback generator", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-snapshot",
      workspaceId: "workspace-1",
      command: { command: "snapshot", args: { browserId: FALLBACK_BROWSER_ID } },
    });

    expect(parsed.command).toEqual({
      command: "snapshot",
      args: { browserId: FALLBACK_BROWSER_ID },
    });
  });

  test("requests reject browser id in the envelope", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-click",
      workspaceId: "workspace-1",
      browserId: BROWSER_ID,
      command: { command: "click", args: { browserId: BROWSER_ID, ref: "@e1" } },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: 'Unrecognized key: "browserId"' })] },
    });
  });

  test("tab commands reject workspace id in command args", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-click",
      workspaceId: "workspace-1",
      command: {
        command: "click",
        args: { workspaceId: "workspace-1", browserId: BROWSER_ID, ref: "@e1" },
      },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: 'Unrecognized key: "workspaceId"' })] },
    });
  });

  test("wait rejects calls without exactly one condition", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-wait",
      command: { command: "wait", args: { browserId: BROWSER_ID } },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: WAIT_CONDITION_MESSAGE })] },
    });
  });

  test("wait rejects calls with both text and url conditions", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-wait",
      command: {
        command: "wait",
        args: { browserId: BROWSER_ID, text: "Ready", url: "/ready" },
      },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: WAIT_CONDITION_MESSAGE })] },
    });
  });

  test("wait accepts one text condition", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-wait",
      command: {
        command: "wait",
        args: { browserId: BROWSER_ID, text: "Ready", timeoutMs: 1000 },
      },
    });

    expect(parsed.command).toEqual({
      command: "wait",
      args: { browserId: BROWSER_ID, text: "Ready", timeoutMs: 1000 },
    });
  });

  test.each([
    { condition: { selector: "#ready" }, label: "selector" },
    { condition: { script: "window.appReady === true" }, label: "script" },
    { condition: { load: "load" }, label: "load" },
    { condition: { load: "networkidle" }, label: "networkidle" },
  ])("wait accepts one $label condition", ({ condition }) => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-wait",
      command: { command: "wait", args: { browserId: BROWSER_ID, ...condition } },
    });

    expect(parsed.command).toEqual({
      command: "wait",
      args: { browserId: BROWSER_ID, ...condition },
    });
  });

  test("wait rejects two of the new conditions together and unknown load states", () => {
    for (const args of [
      { selector: "#ready", script: "true" },
      { text: "Ready", load: "load" },
      { load: "domcontentloaded" },
    ]) {
      const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-wait",
        command: { command: "wait", args: { browserId: BROWSER_ID, ...args } },
      });
      expect(parsed.success).toBe(false);
    }
  });

  test("read defaults to the main scope with links and 40000 characters", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-read",
      command: { command: "read", args: { browserId: BROWSER_ID } },
    });

    expect(parsed.command).toEqual({
      command: "read",
      args: { browserId: BROWSER_ID, scope: "main", links: true, maxChars: 40_000 },
    });
  });

  test("read rejects maxChars over 120000 and unknown scopes", () => {
    for (const args of [{ maxChars: 120_001 }, { scope: "article" }]) {
      const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-read",
        command: { command: "read", args: { browserId: BROWSER_ID, ...args } },
      });
      expect(parsed.success).toBe(false);
    }
  });

  test("find requires a role or a name and defaults to 10 inexact matches", () => {
    const missing = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-find",
      command: { command: "find", args: { browserId: BROWSER_ID } },
    });
    expect(missing).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: FIND_QUERY_MESSAGE })] },
    });

    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-find",
      command: { command: "find", args: { browserId: BROWSER_ID, role: "button" } },
    });
    expect(parsed.command).toEqual({
      command: "find",
      args: { browserId: BROWSER_ID, role: "button", exact: false, limit: 10 },
    });

    const overLimit = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-find",
      command: { command: "find", args: { browserId: BROWSER_ID, name: "Cart", limit: 51 } },
    });
    expect(overLimit.success).toBe(false);
  });

  test("navigation results without HTTP status still parse (old hosts)", () => {
    for (const result of [
      { command: "navigate", browserId: BROWSER_ID, url: "https://example.com/" },
      { command: "back", browserId: BROWSER_ID },
      { command: "forward", browserId: BROWSER_ID },
      { command: "reload", browserId: BROWSER_ID },
    ]) {
      const parsed = BrowserAutomationExecuteResponseSchema.parse({
        type: "browser.automation.execute.response",
        payload: { requestId: "req-nav", ok: true, result },
      });
      expect(parsed.payload).toEqual({ requestId: "req-nav", ok: true, result });
    }
  });

  test("navigation results carry the HTTP status of the committed response", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-nav",
        ok: true,
        result: {
          command: "back",
          browserId: BROWSER_ID,
          url: "https://example.com/missing",
          httpStatus: 404,
          httpStatusText: "Not Found",
        },
      },
    });
    expect(parsed.payload).toMatchObject({
      result: { httpStatus: 404, httpStatusText: "Not Found" },
    });
  });

  test("read and find results parse", () => {
    const read = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-read",
        ok: true,
        result: {
          command: "read",
          browserId: BROWSER_ID,
          url: "https://shop.example/p/1",
          title: "Shirt",
          format: "markdown",
          scope: "page",
          mainFallback: "product_page",
          content: "# Shirt",
          truncated: false,
          stats: { chars: 7, links: 0, structuredDataFound: true },
        },
      },
    });
    expect(read.payload).toMatchObject({
      result: { command: "read", scope: "page", mainFallback: "product_page" },
    });

    const find = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-find",
        ok: true,
        result: {
          command: "find",
          browserId: BROWSER_ID,
          matches: [
            {
              ref: "@e3",
              role: "button",
              name: "Add to cart",
              states: ["disabled=true"],
              landmark: 'main "Product"',
            },
            { role: "heading", name: "Shirt", states: ["level=1"] },
          ],
          total: 2,
        },
      },
    });
    expect(find.payload).toMatchObject({ result: { command: "find", total: 2 } });
  });

  test("wait results name the new conditions", () => {
    for (const matched of ["selector", "script", "load", "networkidle"] as const) {
      const parsed = BrowserAutomationExecuteResponseSchema.parse({
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-wait",
          ok: true,
          result: { command: "wait", browserId: BROWSER_ID, matched },
        },
      });
      expect(parsed.payload).toMatchObject({ result: { matched } });
    }
  });

  test.each(commandParseCases)(
    "$name requests parse explicit browser ids",
    ({ command, expected }) => {
      const parsed = BrowserAutomationExecuteRequestSchema.parse({
        type: "browser.automation.execute.request",
        requestId: "req-command",
        workspaceId: "workspace-1",
        command,
      });

      expect(parsed.command).toEqual(expected);
    },
  );

  test("navigate rejects non-http URLs at the protocol boundary", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-navigate",
      command: {
        command: "navigate",
        args: { browserId: BROWSER_ID, url: "file:///tmp/secret.txt" },
      },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: "URL must use http or https" })] },
    });
  });

  test("new tab responses declare the generated browser id shape", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-new-tab",
        ok: true,
        result: {
          command: "new_tab",
          browserId: BROWSER_ID,
          workspaceId: "workspace-1",
          url: "https://example.com",
        },
      },
    });

    expect(parsed.payload).toEqual({
      requestId: "req-new-tab",
      ok: true,
      result: {
        command: "new_tab",
        browserId: BROWSER_ID,
        workspaceId: "workspace-1",
        url: "https://example.com",
      },
    });
  });

  test("list tabs responses preserve optional popup ownership without requiring it from old hosts", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-list-tabs",
        ok: true,
        result: {
          command: "list_tabs",
          tabs: [
            {
              browserId: BROWSER_ID,
              workspaceId: "workspace-1",
              url: "https://example.com",
              title: "Root",
            },
            {
              browserId: POPUP_BROWSER_ID,
              workspaceId: "workspace-1",
              kind: "popup",
              rootBrowserId: BROWSER_ID,
              openerBrowserId: BROWSER_ID,
              url: "https://login.example.com",
              title: "Sign in",
              isActive: true,
            },
          ],
        },
      },
    });

    expect(parsed.payload).toEqual({
      requestId: "req-list-tabs",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_ID,
            workspaceId: "workspace-1",
            url: "https://example.com",
            title: "Root",
            isActive: false,
            isLoading: false,
          },
          {
            browserId: POPUP_BROWSER_ID,
            workspaceId: "workspace-1",
            kind: "popup",
            rootBrowserId: BROWSER_ID,
            openerBrowserId: BROWSER_ID,
            url: "https://login.example.com",
            title: "Sign in",
            isActive: true,
            isLoading: false,
          },
        ],
      },
    });
  });

  test("responses reject hallucinated browser ids", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.safeParse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-snapshot",
        ok: true,
        result: {
          command: "snapshot",
          browserId: "default",
          workspaceId: "workspace-1",
          url: "https://example.com",
          title: "Example",
          format: "aria-yaml",
          snapshot: "- document",
          truncated: false,
          stats: { nodeCount: 1, refCount: 0, textLength: 10 },
        },
      },
    });

    expect(parsed).toMatchObject({
      success: false,
      error: { issues: [expect.objectContaining({ message: BROWSER_ID_MESSAGE })] },
    });
  });

  test.each(resultParseCases)(
    "$name results parse under the response payload",
    ({ result, expected }) => {
      const parsed = BrowserAutomationExecuteResponseSchema.parse({
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-result",
          ok: true,
          result,
        },
      });

      expect(parsed.payload).toEqual({
        requestId: "req-result",
        ok: true,
        result: expected,
      });
    },
  );

  test("success responses can report handled dialogs", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-click",
        ok: true,
        result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
        dialogs: [
          {
            type: "alert",
            message: "Saved",
            action: "accepted",
            timestamp: 123,
          },
          {
            type: "prompt",
            message: "Name?",
            defaultValue: "Maya",
            action: "dismissed",
            timestamp: 124,
          },
        ],
      },
    });

    expect(parsed.payload).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_ID, ref: "@e1" },
      dialogs: [
        {
          type: "alert",
          message: "Saved",
          action: "accepted",
          timestamp: 123,
        },
        {
          type: "prompt",
          message: "Name?",
          defaultValue: "Maya",
          action: "dismissed",
          timestamp: 124,
        },
      ],
    });
  });

  test("error responses keep stable codes, messages, and retry defaults", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-error",
        ok: false,
        error: {
          code: "browser_no_host",
          message: "No browser automation host is connected.",
        },
      },
    });

    expect(parsed.payload).toEqual({
      requestId: "req-error",
      ok: false,
      error: {
        code: "browser_no_host",
        message: "No browser automation host is connected.",
        retryable: false,
      },
    });
  });

  test("failure responses can report handled dialogs", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-navigate",
        ok: false,
        error: {
          code: "browser_timeout",
          message: "Timed out waiting for browser URL: /next",
        },
        dialogs: [
          {
            type: "beforeunload",
            message: "Leave site?",
            action: "dismissed",
            timestamp: 200,
          },
        ],
      },
    });

    expect(parsed.payload).toEqual({
      requestId: "req-navigate",
      ok: false,
      error: {
        code: "browser_timeout",
        message: "Timed out waiting for browser URL: /next",
        retryable: false,
      },
      dialogs: [
        {
          type: "beforeunload",
          message: "Leave site?",
          action: "dismissed",
          timestamp: 200,
        },
      ],
    });
  });

  test("network commands default to 50 entries without bodies and reject unknown actions", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-network",
      command: { command: "network", args: { browserId: BROWSER_ID, action: "list" } },
    });
    expect(parsed.command).toEqual({
      command: "network",
      args: {
        browserId: BROWSER_ID,
        action: "list",
        maxEntries: 50,
        includeBodies: false,
        includeRequestBodies: false,
      },
    });
    expect(
      BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-network",
        command: { command: "network", args: { browserId: BROWSER_ID, action: "clear" } },
      }).success,
    ).toBe(false);
  });

  test("network list responses carry captured requests and the cursor", () => {
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-network",
        ok: true,
        result: {
          command: "network",
          browserId: BROWSER_ID,
          action: "list",
          capturing: true,
          entries: [
            {
              seq: 1,
              method: "POST",
              url: "https://shop.test/api/cart",
              resourceType: "fetch",
              status: 200,
              startedAt: 1,
              requestHeaders: { authorization: "<redacted>" },
              responseBody: "{}",
            },
          ],
          cursor: 1,
          hasMore: false,
          pendingCount: 0,
          droppedCount: 0,
        },
      },
    });
    expect(parsed.payload).toMatchObject({
      ok: true,
      result: { cursor: 1, entries: [{ seq: 1 }] },
    });
  });
});

describe("browser passkeys command (Daseo delta 78)", () => {
  test("list needs no tab and defaults the action", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-passkeys",
      command: { command: "passkeys", args: {} },
    });
    expect(parsed.command).toEqual({ command: "passkeys", args: { action: "list" } });
  });

  test("status carries the tab, delete the credential id, and a result lists no private key", () => {
    const status = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-passkeys",
      command: { command: "passkeys", args: { action: "status", browserId: BROWSER_ID } },
    });
    expect(status.command).toEqual({
      command: "passkeys",
      args: { action: "status", browserId: BROWSER_ID },
    });
    const result = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      requestId: "req-passkeys",
      payload: {
        requestId: "req-passkeys",
        ok: true,
        result: {
          command: "passkeys",
          action: "delete",
          deleted: true,
          passkeys: [
            {
              credentialId: "sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4",
              rpId: "chatgpt.com",
              userName: "dgk@dfcorp.co.kr",
              createdAt: "2026-11-02T03:00:00.000Z",
              signCount: 3,
            },
          ],
          storage: { path: "/tmp/browser-passkeys.json", encrypted: true },
        },
      },
    });
    expect(result.payload.ok).toBe(true);
    expect(
      BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-passkeys",
        command: { command: "passkeys", args: { action: "delete", privateKey: "x" } },
      }).success,
    ).toBe(false);
  });

  test("passkey_use carries the tab and an optional account; its result names no private key (delta 102)", () => {
    const parsed = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-passkey-use",
      command: { command: "passkey_use", args: { browserId: BROWSER_ID, account: "ax-dfcorp" } },
    });
    expect(parsed.command).toEqual({
      command: "passkey_use",
      args: { browserId: BROWSER_ID, account: "ax-dfcorp" },
    });
    expect(
      BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-passkey-use",
        command: { command: "passkey_use", args: { browserId: BROWSER_ID, credentialIds: [] } },
      }).success,
    ).toBe(false);
    const request = {
      rpId: "github.com",
      reason: "no_gesture",
      since: "2026-11-13T05:00:00.000Z",
      accounts: [
        { credentialId: "sPZ3IokjIrg4qoUzz7mCEXfH9NRTc3-DGVL6f9WjGF4", account: "ax•••p" },
      ],
    };
    for (const result of [
      { command: "passkey_use", browserId: BROWSER_ID, outcome: "none" },
      {
        command: "passkey_use",
        browserId: BROWSER_ID,
        outcome: "choose",
        request,
        unmatchedAccount: "x",
      },
      {
        command: "passkey_use",
        browserId: BROWSER_ID,
        outcome: "used",
        used: { rpId: "github.com", credentialId: "AAAA", account: "ax•••p" },
      },
    ]) {
      expect(
        BrowserAutomationExecuteResponseSchema.safeParse({
          type: "browser.automation.execute.response",
          requestId: "req-passkey-use",
          payload: { requestId: "req-passkey-use", ok: true, result },
        }).success,
      ).toBe(true);
    }
    // A status result carries the waiting request; an older daemon's schema strips it.
    const status = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      requestId: "req-passkeys",
      payload: {
        requestId: "req-passkeys",
        ok: true,
        result: {
          command: "passkeys",
          action: "status",
          passkeys: [],
          tab: { browserId: BROWSER_ID, host: "github.com", installed: true, request },
          storage: { path: "/tmp/browser-passkeys.json", encrypted: true },
        },
      },
    });
    expect(status.payload.ok && status.payload.result).toMatchObject({ tab: { request } });
  });

  test("tab_report takes no arguments and its result keeps optional fields optional (delta 97)", () => {
    expect(
      BrowserAutomationExecuteRequestSchema.parse({
        type: "browser.automation.execute.request",
        requestId: "req-tab-report",
        command: { command: "tab_report" },
      }).command,
    ).toEqual({ command: "tab_report", args: {} });
    expect(
      BrowserAutomationExecuteRequestSchema.safeParse({
        type: "browser.automation.execute.request",
        requestId: "req-tab-report",
        command: { command: "tab_report", args: { browserId: "x" } },
      }).success,
    ).toBe(false);
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: {
        requestId: "req-tab-report",
        ok: true,
        result: {
          command: "tab_report",
          tabs: [
            {
              browserId: "11111111-1111-4111-8111-111111111111",
              url: "https://example.com/",
              title: "Example",
              state: "discarded",
              held: false,
              idleMinutes: 200,
            },
            {
              browserId: "22222222-2222-4222-8222-222222222222",
              kind: "tab",
              url: "https://example.org/",
              title: "",
              state: "frozen",
              held: false,
              idleMinutes: 31,
              rendererPid: 4242,
              footprintBytes: 123_456_789,
              discardBlockedBy: "a-reason-from-a-newer-host",
            },
          ],
        },
      },
    });
    expect(parsed.payload.ok && parsed.payload.result.command).toBe("tab_report");
  });
});

describe("browser network export (Daseo delta 99)", () => {
  test("an old network list request parses unchanged and the new header flag stays optional", () => {
    const old = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-network",
      command: { command: "network", args: { browserId: BROWSER_ID, action: "list" } },
    });
    expect(old.command.args).not.toHaveProperty("includeResponseHeaders");
    const withHeaders = BrowserAutomationExecuteRequestSchema.parse({
      type: "browser.automation.execute.request",
      requestId: "req-network",
      command: {
        command: "network",
        args: { browserId: BROWSER_ID, action: "list", includeResponseHeaders: true },
      },
    });
    expect(withHeaders.command.args).toMatchObject({ includeResponseHeaders: true });
  });

  test("network_export fills its defaults and stays strict", () => {
    expect(
      BrowserAutomationExecuteRequestSchema.parse({
        type: "browser.automation.execute.request",
        requestId: "req-export",
        command: { command: "network_export", args: { browserId: BROWSER_ID } },
      }).command,
    ).toEqual({
      command: "network_export",
      args: { browserId: BROWSER_ID, bodies: "api", includeWebSocket: true, overwrite: false },
    });
    expect(
      BrowserAutomationExecuteRequestSchema.parse({
        type: "browser.automation.execute.request",
        requestId: "req-export",
        command: {
          command: "network_export",
          args: {
            browserId: BROWSER_ID,
            path: "/Users/a/flow.har",
            bodies: "none",
            urlIncludes: "/api/",
            method: "POST",
            resourceType: "xhr",
            since: 3,
            includeWebSocket: false,
            overwrite: true,
          },
        },
      }).command.args,
    ).toMatchObject({ path: "/Users/a/flow.har", bodies: "none", since: 3 });
    for (const args of [
      { browserId: BROWSER_ID, bodies: "all" },
      { browserId: BROWSER_ID, raw: true },
    ]) {
      expect(
        BrowserAutomationExecuteRequestSchema.safeParse({
          type: "browser.automation.execute.request",
          requestId: "req-export",
          command: { command: "network_export", args },
        }).success,
      ).toBe(false);
    }
  });

  test("network_export results round-trip, with and without a written file", () => {
    const result = {
      command: "network_export",
      browserId: BROWSER_ID,
      path: "/Users/a/Downloads/Daseo/network-shop.test-20261113-090507.har",
      bytes: 2048,
      entries: 12,
      pages: 2,
      pendingCount: 1,
      droppedCount: 0,
      bodies: {
        embedded: 9,
        truncated: 1,
        unavailable: { binary: 0, evicted: 1, budget: 0, redirect: 1, failed: 0, notCaptured: 1 },
      },
      webSockets: { sockets: 1, frames: 6, framesDropped: 0 },
      redactions: {
        headers: 2,
        cookies: 3,
        parameters: 1,
        bodyFields: 1,
        propagated: 4,
        jwts: 0,
      },
      hosts: [{ host: "shop.test", requests: 12 }],
      window: { firstStartedAt: 1, lastStartedAt: 2 },
    };
    const parsed = BrowserAutomationExecuteResponseSchema.parse({
      type: "browser.automation.execute.response",
      payload: { requestId: "req-export", ok: true, result },
    });
    expect(parsed.payload).toEqual({ requestId: "req-export", ok: true, result });
    const { path: _path, window: _window, ...empty } = result;
    expect(
      BrowserAutomationExecuteResponseSchema.safeParse({
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-export",
          ok: true,
          result: { ...empty, bytes: 0, entries: 0 },
        },
      }).success,
    ).toBe(true);
  });

  test("network_export results parse with and without skippedNonNetwork", () => {
    const result = {
      command: "network_export",
      browserId: BROWSER_ID,
      path: "/tmp/a.har",
      bytes: 10,
      entries: 1,
      pages: 0,
      pendingCount: 0,
      droppedCount: 0,
      bodies: { embedded: 1, truncated: 0, unavailable: {} },
      webSockets: { sockets: 0, frames: 0, framesDropped: 0 },
      redactions: {},
      hosts: [{ host: "shop.test", requests: 1 }],
    };
    for (const variant of [result, { ...result, skippedNonNetwork: 4 }]) {
      expect(
        BrowserAutomationExecuteResponseSchema.parse({
          type: "browser.automation.execute.response",
          payload: { requestId: "req-export", ok: true, result: variant },
        }).payload,
      ).toEqual({ requestId: "req-export", ok: true, result: variant });
    }
    expect(
      BrowserAutomationExecuteResponseSchema.safeParse({
        type: "browser.automation.execute.response",
        payload: {
          requestId: "req-export",
          ok: true,
          result: { ...result, skippedNonNetwork: -1 },
        },
      }).success,
    ).toBe(false);
  });

  test("an old network list result without response headers still parses, and the new one does", () => {
    const entry = {
      seq: 1,
      method: "GET",
      url: "https://shop.test/api/items",
      resourceType: "xhr",
      startedAt: 1,
      requestHeaders: {},
    };
    for (const entries of [[entry], [{ ...entry, responseHeaders: { "x-total": "3" } }]]) {
      expect(
        BrowserAutomationExecuteResponseSchema.safeParse({
          type: "browser.automation.execute.response",
          payload: {
            requestId: "req-network",
            ok: true,
            result: {
              command: "network",
              browserId: BROWSER_ID,
              action: "list",
              capturing: true,
              entries,
            },
          },
        }).success,
      ).toBe(true);
    }
  });
});

describe("snapshot after an action and settle (Daseo delta 104)", () => {
  const request = (command: unknown) =>
    BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: "req-settle",
      command,
    });
  const response = (payload: unknown) =>
    BrowserAutomationExecuteResponseSchema.safeParse({
      type: "browser.automation.execute.response",
      payload,
    });
  const snapshot = {
    command: "snapshot",
    browserId: BROWSER_ID,
    url: "https://a.test/",
    title: "A",
    format: "aria-yaml",
    snapshot: '- link "Sign in" [ref=@e1]',
    truncated: false,
    stats: { nodeCount: 2, refCount: 1, textLength: 26 },
  };

  test("the listed actions take an optional snapshot; others still reject it", () => {
    for (const command of [
      { command: "click", args: { browserId: BROWSER_ID, ref: "@e1", snapshot: true } },
      { command: "fill", args: { browserId: BROWSER_ID, ref: "@e1", value: "x", snapshot: true } },
      { command: "type", args: { browserId: BROWSER_ID, text: "x", snapshot: true } },
      { command: "keypress", args: { browserId: BROWSER_ID, key: "Enter", snapshot: true } },
      {
        command: "navigate",
        args: { browserId: BROWSER_ID, url: "https://a.test/", snapshot: true },
      },
      { command: "back", args: { browserId: BROWSER_ID, snapshot: true } },
      { command: "forward", args: { browserId: BROWSER_ID, snapshot: true } },
      { command: "reload", args: { browserId: BROWSER_ID, snapshot: true } },
      {
        command: "select",
        args: { browserId: BROWSER_ID, ref: "@e1", value: "a", snapshot: true },
      },
      { command: "hover", args: { browserId: BROWSER_ID, ref: "@e1", snapshot: true } },
      { command: "scroll", args: { browserId: BROWSER_ID, deltaX: 0, deltaY: 1, snapshot: true } },
      { command: "handle_dialog", args: { browserId: BROWSER_ID, accept: true, snapshot: true } },
    ]) {
      expect(request(command).success, command.command).toBe(true);
    }
    expect(request({ command: "back", args: { browserId: BROWSER_ID } }).success).toBe(true);
    expect(
      request({
        command: "drag",
        args: { browserId: BROWSER_ID, sourceRef: "@e1", targetRef: "@e2", snapshot: true },
      }).success,
    ).toBe(false);
  });

  test("settle takes a tab, an optional timeout up to 30 s, and an optional snapshot", () => {
    expect(request({ command: "settle", args: { browserId: BROWSER_ID } }).success).toBe(true);
    expect(
      request({
        command: "settle",
        args: { browserId: BROWSER_ID, timeoutMs: 30_000, snapshot: true },
      }).success,
    ).toBe(true);
    expect(
      request({ command: "settle", args: { browserId: BROWSER_ID, timeoutMs: 30_001 } }).success,
    ).toBe(false);
  });

  test("settle results and an action's pageAfter parse; a payload without pageAfter is unchanged", () => {
    expect(
      response({
        requestId: "req-settle",
        ok: true,
        result: {
          command: "settle",
          browserId: BROWSER_ID,
          settled: false,
          elapsedMs: 4000,
          inflightRequests: 1,
          networkWatched: false,
          snapshotError: "The page did not answer the snapshot within 5s.",
        },
      }).success,
    ).toBe(true);
    const click = { command: "click", browserId: BROWSER_ID, ref: "@e1" };
    const withPage = response({
      requestId: "req-click",
      ok: true,
      result: click,
      pageAfter: {
        command: "settle",
        browserId: BROWSER_ID,
        settled: true,
        elapsedMs: 210,
        snapshot,
      },
    });
    expect(withPage.success).toBe(true);
    expect(withPage.data?.payload).toMatchObject({
      pageAfter: { snapshot: { url: "https://a.test/" } },
    });
    const plain = response({ requestId: "req-click", ok: true, result: click });
    expect(plain.data?.payload).toEqual({ requestId: "req-click", ok: true, result: click });
  });

  test("takes the delta 175 fields as optional and still parses payloads without them", () => {
    const browserId = "11111111-1111-4111-8111-111111111111";
    const commands = [
      { command: "new_tab", args: {} },
      { command: "new_tab", args: { keepOpen: "Report to read" } },
      { command: "fill", args: { browserId, ref: "@e1", value: "a" } },
      { command: "fill", args: { browserId, ref: "@e1", value: "a", valueVisible: true } },
      { command: "type", args: { browserId, text: "a", valueVisible: true } },
      { command: "select", args: { browserId, ref: "@e1", value: "a", valueVisible: true } },
      { command: "keep_tab", args: { browserId } },
      { command: "keep_tab", args: { browserId, keepOpen: "Report to read" } },
    ];
    for (const command of commands) {
      expect(BrowserAutomationCommandSchema.parse(command)).toEqual(command);
    }
    const results = [
      { command: "select", browserId, ref: "@e1", value: "KR" },
      { command: "select", browserId, ref: "@e1", value: "KR", label: "South Korea" },
      { command: "keep_tab", browserId },
      { command: "keep_tab", browserId, keepOpen: "Report to read" },
    ];
    for (const result of results) {
      expect(BrowserAutomationResultSchema.parse(result)).toEqual(result);
    }
  });
});
