import type {
  BrowserAutomationExecuteRequest,
  BrowserAutomationExecuteResponse,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { BROWSER_AUTOMATION_COMMAND_NAMES } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { expect, test } from "vitest";

import { BrowserToolsBroker } from "./broker.js";

// Daseo delta 161: the broker's tab-to-host map must not keep tabs that are gone.

const TAB_X = "11111111-1111-4111-8111-111111111111";
const TAB_Y = "22222222-2222-4222-8222-222222222222";

interface Harness {
  broker: BrowserToolsBroker;
  requests: BrowserAutomationExecuteRequest[];
  unregister: () => void;
  advance(ms: number): void;
  answer(payload: BrowserAutomationExecuteResponse["payload"] | Record<string, unknown>): void;
}

function createHarness(): Harness {
  let now = 1_000_000;
  let index = 0;
  const broker = new BrowserToolsBroker({
    timeLimitMs: () => 5_000,
    createRequestId: () => `req-${++index}`,
    strandedTabTtlMs: 30 * 60_000,
    now: () => now,
  });
  const requests: BrowserAutomationExecuteRequest[] = [];
  const unregister = broker.registerClient({
    id: "desktop-1",
    hostKind: "desktop app",
    supportedCommands: BROWSER_AUTOMATION_COMMAND_NAMES,
    sendBrowserAutomationRequest: (request) => {
      requests.push(request);
    },
  });
  return {
    broker,
    requests,
    unregister,
    advance(ms) {
      now += ms;
    },
    answer(payload) {
      broker.receiveResponse({ type: "browser.automation.execute.response", payload });
    },
  };
}

function tab(browserId: string) {
  return { browserId, url: "https://example.test/", title: "t", isActive: false, isLoading: false };
}

async function listTabs(
  harness: Harness,
  browserIds: string[],
  options: { workspaceId?: string; events?: unknown[] } = {},
): Promise<void> {
  const result = harness.broker.execute({
    ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
    command: { command: "list_tabs", args: {} },
  });
  const request = harness.requests.at(-1)!;
  harness.answer({
    requestId: request.requestId,
    ok: true,
    result: { command: "list_tabs", tabs: browserIds.map(tab) },
    ...(options.events ? { events: options.events } : {}),
  });
  await expect(result).resolves.toMatchObject({ ok: true });
}

test("a tab_closed event from the host forgets the tab", async () => {
  const harness = createHarness();
  await listTabs(harness, [TAB_X, TAB_Y], { workspaceId: "ws-1" });
  expect(harness.broker.getRememberedTabCount().connected).toBe(2);

  await listTabs(harness, [TAB_Y], {
    workspaceId: "ws-1",
    events: [{ type: "tab_closed", browserId: TAB_X, timestamp: 1 }],
  });

  expect(harness.broker.getRememberedTabCount().connected).toBe(1);
});

test("a tab-gone error from the tab's host forgets the tab", async () => {
  const harness = createHarness();
  await listTabs(harness, [TAB_X], { workspaceId: "ws-1" });

  const result = harness.broker.execute({
    command: { command: "snapshot", args: { browserId: TAB_X } },
  });
  harness.answer({
    requestId: harness.requests.at(-1)!.requestId,
    ok: false,
    error: { code: "browser_tab_not_found", message: "Tab is gone." },
  });

  await expect(result).resolves.toMatchObject({ ok: false });
  expect(harness.broker.getRememberedTabCount().connected).toBe(0);
});

test("an unscoped tab list replaces the host's tabs; a workspace list does not", async () => {
  const harness = createHarness();
  await listTabs(harness, [TAB_X, TAB_Y]);
  expect(harness.broker.getRememberedTabCount().connected).toBe(2);

  await listTabs(harness, [], { workspaceId: "ws-2" });
  expect(harness.broker.getRememberedTabCount().connected).toBe(2);

  await listTabs(harness, [TAB_Y]);
  expect(harness.broker.getRememberedTabCount().connected).toBe(1);
});

test("a disconnected host's tabs are forgotten after the stranded expiry", async () => {
  const harness = createHarness();
  await listTabs(harness, [TAB_X, TAB_Y]);
  harness.unregister();
  expect(harness.broker.getRememberedTabCount()).toEqual({ connected: 0, stranded: 2 });

  harness.advance(29 * 60_000);
  expect(harness.broker.getRememberedTabCount().stranded).toBe(2);
  harness.advance(60_000);
  expect(harness.broker.getRememberedTabCount().stranded).toBe(0);
});

test("an answer that fails validation fails the waiting command at once", async () => {
  const harness = createHarness();
  const result = harness.broker.execute({ command: { command: "list_tabs", args: {} } });

  harness.answer({
    requestId: harness.requests.at(-1)!.requestId,
    ok: true,
    result: { command: "list_tabs", tabs: [{ browserId: "not-a-uuid" }] },
  });

  await expect(result).resolves.toMatchObject({
    ok: false,
    error: { code: "browser_unknown_error" },
  });
  expect(harness.broker.getPendingRequestCount()).toBe(0);
});
