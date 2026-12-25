import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import {
  awaitAssistantMessage,
  expectAgentIdle,
  expectInlineWorkingIndicator,
  expectRunningAgentChrome,
  expectTurnCopyButton,
  expectScrollFollowsNewContent,
} from "../support/helpers/agent-stream";
import {
  expectScrollStaysFixed,
  clickToolCallBesideScrollToBottomButton,
  readScrollMetrics,
  scrollAgentChatToBottom,
  scrollChatAwayFromBottom,
  waitForScrollableChat,
} from "../support/helpers/agent-bottom-anchor";
import { delayCreatedAgentInitialTailResponse } from "../support/helpers/agent-timeline-gate";
import { selectModel } from "../support/helpers/app";
import { clickNewChat } from "../support/helpers/launcher";
import { expectComposerVisible, startRunningMockAgent } from "../support/helpers/composer";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  seedRunningMockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";

const SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE = 360;

/** Set AGENT_STREAM_SHOTS_DIR to also save a screenshot of the folded turn at each width. */
const SHOTS_DIR = process.env.AGENT_STREAM_SHOTS_DIR;

interface TurnRow {
  kind: "prompt" | "sent" | "tool" | "answer";
  text: string;
}

/**
 * Puts a finished turn into the app's session store through Metro's dev module registry: the mock
 * provider takes no messages into a running turn.
 */
async function showFinishedTurn(page: Page, agentId: string, rows: TurnRow[]): Promise<void> {
  const injected = await page.evaluate(
    ({ serverId, targetId, turn }) => {
      interface MetroModule {
        verboseName?: string;
        isInitialized?: boolean;
        publicModule?: { exports?: Record<string, unknown> };
      }
      interface Store {
        getState(): {
          setAgentStreamState(
            serverId: string,
            agentId: string,
            state: { tail: unknown[]; head: unknown[] },
          ): void;
        };
      }
      const startedAt = Date.now() - turn.length * 60_000;
      const tail = turn.map((row, index) => {
        const base = { id: `turn-row-${index}`, timestamp: new Date(startedAt + index * 60_000) };
        if (row.kind === "answer") {
          return { ...base, kind: "assistant_message", messageId: base.id, text: row.text };
        }
        if (row.kind === "tool") {
          const data = {
            provider: "mock",
            callId: base.id,
            name: "shell",
            status: "completed",
            error: null,
            detail: { type: "shell", command: row.text, output: "" },
          };
          return { ...base, kind: "tool_call", payload: { source: "agent", data } };
        }
        return {
          ...base,
          kind: "user_message",
          messageId: base.id,
          text: row.text,
          ...(row.kind === "sent" ? { steering: true } : {}),
        };
      });
      const registry = (globalThis as { __r?: { getModules?: () => Map<number, MetroModule> } })
        .__r;
      for (const module of registry?.getModules?.().values() ?? []) {
        if (!module.isInitialized || !module.verboseName?.endsWith("stores/session-store.ts")) {
          continue;
        }
        const store = module.publicModule?.exports?.useSessionStore as Store | undefined;
        store?.getState().setAgentStreamState(serverId, targetId, { tail, head: [] });
        return store !== undefined;
      }
      return false;
    },
    { serverId: getServerId(), targetId: agentId, turn: rows },
  );
  expect(injected).toBe(true);
}

/** The chat from top to bottom as it is drawn: the known texts, and "work" for a work row. */
async function readChatFromTop(page: Page, texts: string[]): Promise<string[]> {
  const rows = await page.getByTestId("agent-chat-scroll").evaluate((chat) => {
    const nodes = chat.querySelectorAll(
      '[data-testid="user-message"], [data-testid="assistant-message"], [data-testid="collapsed-work-row"], [data-testid="tool-call-badge"]',
    );
    return Array.from(nodes, (node) => ({
      top: node.getBoundingClientRect().top,
      text: node.textContent ?? "",
      isWorkRow: node.getAttribute("data-testid") === "collapsed-work-row",
    }));
  });
  rows.sort((left, right) => left.top - right.top);
  return rows.map((row) =>
    row.isWorkRow ? "work" : (texts.find((text) => row.text.includes(text)) ?? row.text),
  );
}

async function expandLatestCompletedWork(page: Page): Promise<void> {
  const workSummary = page.getByTestId("collapsed-work-row").last();
  if (!(await workSummary.isVisible({ timeout: 1_000 }).catch(() => false))) return;
  await workSummary.click();
  await expect(workSummary).toHaveAttribute("aria-label", /hide work details/i);
}

test.describe("Agent stream UI", () => {
  test("keeps running agent chrome after page refresh", async ({ page }) => {
    const title = "Running agent refresh";
    const agent = await seedRunningMockAgentWorkspace({
      repoPrefix: "stream-running-refresh-",
      title,
      model: "five-minute-stream",
      initialPrompt: "Stay running while the page refreshes.",
    });
    try {
      await openAgentRoute(page, agent);
      await expectRunningAgentChrome(page, title);

      await page.reload();

      await expectRunningAgentChrome(page, title);
    } finally {
      await agent.cleanup();
    }
  });

  test("auto-scroll sticks to bottom across token bursts", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-scroll-",
      model: "one-minute-stream",
      prompt: "Stream for auto-scroll test.",
    });
    try {
      await awaitAssistantMessage(page);
      await expectScrollFollowsNewContent(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the active Markdown root mounted across streamed text updates", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-markdown-root-",
      model: "one-minute-stream",
      prompt: "Stream for Markdown root stability test.",
    });
    try {
      const assistantMessage = page.getByTestId("assistant-message").last();
      await expect(assistantMessage).toContainText("walking through", { timeout: 30_000 });

      const activeBlock = assistantMessage.locator(":scope > *").last();
      const initialText = (await activeBlock.textContent()) ?? "";
      const activeBlockHandle = await activeBlock.elementHandle();
      if (!activeBlockHandle) {
        throw new Error("Expected the active assistant message to contain a block");
      }
      const markdownRoot = await activeBlock.locator(":scope > *").first().elementHandle();
      if (!markdownRoot) {
        throw new Error("Expected the active assistant block to contain a Markdown root");
      }

      await page.evaluate((block) => {
        const evidence = {
          addedNodes: 0,
          characterDataMutations: 0,
          removedNodes: 0,
        };
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            evidence.addedNodes += record.addedNodes.length;
            evidence.removedNodes += record.removedNodes.length;
            if (record.type === "characterData") {
              evidence.characterDataMutations += 1;
            }
          }
        });
        observer.observe(block, { characterData: true, childList: true, subtree: true });
        Object.assign(window, {
          __markdownRootEvidence: evidence,
          __markdownRootObserver: observer,
        });
      }, activeBlockHandle);

      await expect
        .poll(async () => ((await activeBlock.textContent()) ?? "").length)
        .toBeGreaterThan(initialText.length + 80);

      const evidence = await page.evaluate((root) => {
        const state = window as typeof window & {
          __markdownRootEvidence?: {
            addedNodes: number;
            characterDataMutations: number;
            removedNodes: number;
          };
          __markdownRootObserver?: MutationObserver;
        };
        state.__markdownRootObserver?.disconnect();
        const messages = document.querySelectorAll('[data-testid="assistant-message"]');
        const message = messages.item(messages.length - 1);
        const block = message?.lastElementChild;
        return {
          ...state.__markdownRootEvidence,
          connected: root.isConnected,
          sameRoot: block?.firstElementChild === root,
        };
      }, markdownRoot);

      await testInfo.attach("markdown-root-stability", {
        body: JSON.stringify(evidence, null, 2),
        contentType: "application/json",
      });
      expect(evidence.connected).toBe(true);
      expect(evidence.sameRoot).toBe(true);
      expect(
        evidence.removedNodes,
        `Streaming Markdown replaced mounted descendants: ${JSON.stringify(evidence)}`,
      ).toBe(0);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the viewport fixed after the user scrolls away during a stream", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "stream-scroll-away-",
      title: "Scroll-away anchor",
      model: "five-minute-stream",
      initialPrompt: "emit 120 agent stream updates for scroll-away setup.",
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await openAgentRoute(page, {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
      });
      await expectComposerVisible(page);
      await expandLatestCompletedWork(page);
      await agent.client.sendAgentMessage(agent.agentId, "Stream for scroll-away anchor test.");
      await expect(page.getByRole("button", { name: /stop|cancel/i }).first()).toBeVisible({
        timeout: 30_000,
      });
      await awaitAssistantMessage(page);
      await waitForScrollableChat(page, {
        minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
        timeout: 30_000,
      });
      const baseline = await scrollChatAwayFromBottom(page, {
        deltaY: -900,
        minDistanceFromBottom: 300,
      });
      await expectScrollStaysFixed(page, baseline, { durationMs: 30_000 });

      const finalMetrics = await readScrollMetrics(page);
      expect(finalMetrics.contentHeight).toBeGreaterThan(baseline.contentHeight);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the viewport fixed when delayed authoritative history arrives after scroll-away", async ({
    page,
    withWorkspace,
  }) => {
    test.setTimeout(180_000);
    const timelineGate = await delayCreatedAgentInitialTailResponse(page);
    const workspace = await withWorkspace({
      prefix: "stream-scroll-away-delayed-history-",
    });
    await workspace.navigateTo();
    await clickNewChat(page);
    await page.getByText("Model defaults are still loading").waitFor({
      state: "hidden",
      timeout: 30_000,
    });
    await expectComposerVisible(page);
    await selectModel(page, "Five minute stream");

    const prompt = "Stream for delayed authoritative history scroll-away test.";
    const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText(prompt, { exact: true }).first().waitFor({
      state: "visible",
      timeout: 30_000,
    });
    await timelineGate.waitForCreatedAgent();
    await timelineGate.waitForDelayedResponse();
    await expect(page.getByRole("button", { name: /stop|cancel/i }).first()).toBeVisible({
      timeout: 30_000,
    });
    await awaitAssistantMessage(page);
    await waitForScrollableChat(page, {
      minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
      timeout: 45_000,
    });
    const baseline = await scrollChatAwayFromBottom(page, {
      deltaY: -900,
      minDistanceFromBottom: 300,
    });

    timelineGate.release();
    await timelineGate.waitForForwardedResponse();
    await expectScrollStaysFixed(page, baseline);
  });

  test("keeps tool calls clickable beside the scroll-to-bottom button", async ({ page }) => {
    test.setTimeout(60_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "stream-scroll-button-hit-area-",
      title: "Scroll button hit area",
      model: "ten-second-stream",
      initialPrompt: "Stream enough content to exercise the scroll button hit area.",
    });
    try {
      await agent.client.waitForFinish(agent.agentId, 30_000);
      // Only the phone layout floats the button over the chat; on desktop it is a word in the
      // composer (delta 89).
      await page.setViewportSize({ width: 390, height: 844 });
      await openAgentRoute(page, {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
      });
      await expandLatestCompletedWork(page);
      await waitForScrollableChat(page, {
        minScrollableDistance: SCROLL_AWAY_MIN_SCROLLABLE_DISTANCE,
        timeout: 30_000,
      });

      const hitArea = await clickToolCallBesideScrollToBottomButton(page);

      expect(hitArea).toEqual({
        outsideButton: true,
        toolCallReceivesPointer: true,
        withinButtonBand: true,
      });
    } finally {
      await agent.cleanup();
    }
  });

  test("working-indicator transitions to copy-button when stream ends", async ({ page }) => {
    test.setTimeout(60_000);
    const agent = await startRunningMockAgent(page, {
      prefix: "stream-indicator-",
      model: "ten-second-stream",
      prompt: "Stream briefly for indicator transition test.",
    });
    try {
      await awaitAssistantMessage(page);
      await expectInlineWorkingIndicator(page);
      await expectAgentIdle(page, 30_000);
      await scrollAgentChatToBottom(page);
      await expectTurnCopyButton(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("shows elapsed timer on first app-created running turn", async ({ page, withWorkspace }) => {
    test.setTimeout(90_000);
    const workspace = await withWorkspace({ prefix: "stream-first-app-turn-timer-" });
    await workspace.navigateTo();
    await clickNewChat(page);
    await page.getByText("Model defaults are still loading").waitFor({
      state: "hidden",
      timeout: 30_000,
    });
    const prompt = "Stream briefly for first app-created turn timer test.";
    const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText(prompt, { exact: true }).first().waitFor({ state: "visible" });
    await awaitAssistantMessage(page);
    await expectInlineWorkingIndicator(page);
    await page.getByTestId("turn-working-elapsed").waitFor({ state: "visible", timeout: 5_000 });
  });

  test("keeps each message sent into a turn beside its own answer once the turn folds", async ({
    page,
  }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "stream-sent-into-turn-",
      title: "Messages sent into a turn",
    });
    try {
      await openAgentRoute(page, agent);
      await expectComposerVisible(page);
      const answered: TurnRow[] = [
        { kind: "prompt", text: "Fix the order of the messages." },
        { kind: "tool", text: "rg order" },
        { kind: "answer", text: "The order comes from the reducer." },
        { kind: "sent", text: "Does the phone have it too?" },
        { kind: "tool", text: "rg phone" },
        { kind: "answer", text: "Yes, the phone draws the same rows." },
        { kind: "sent", text: "Then fix both." },
        { kind: "tool", text: "npm test" },
        { kind: "answer", text: "Both are fixed." },
      ];
      // The same turn with a message that got no answer of its own before the next one.
      const unanswered = answered.toSpliced(5, 1);

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [name, turn] of Object.entries({ answered, unanswered })) {
          await showFinishedTurn(page, agent.agentId, turn);
          const texts = turn.filter((row) => row.kind !== "tool").map((row) => row.text);
          // One work row per part: above the answer it led to, or below the message without one.
          const workRowAt = name === "answered" ? [1, 4, 7] : [1, 4, 6];
          const expected = [...texts];
          for (const index of workRowAt) expected.splice(index, 0, "work");
          await expect.poll(() => readChatFromTop(page, texts)).toEqual(expected);
          if (SHOTS_DIR) {
            mkdirSync(SHOTS_DIR, { recursive: true });
            await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-${width}.png`) });
          }
        }
      }
    } finally {
      await agent.cleanup();
    }
  });
});
