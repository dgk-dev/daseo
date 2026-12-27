import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";

/**
 * Daseo delta 189: the session task list is gone from every layout, for a session that recorded one
 * and for one that did not. A panel state stored while the rail was open leaves no empty column.
 *
 * Set NO_TASK_RAIL_SHOTS_DIR to also save screenshots of each state.
 */
const SHOTS_DIR = process.env.NO_TASK_RAIL_SHOTS_DIR;

// The mock provider's stress turn records one-item task lists.
const TASK_PROMPT = "emit 2 agent stream updates";

const LAYOUTS = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, sidebarWidth: 320 },
  { name: "fold-inner", viewport: { width: 875, height: 1000 }, sidebarWidth: 320 },
  { name: "phone", viewport: { width: 390, height: 844 }, sidebarWidth: 0 },
] as const;

const SESSIONS = [
  { name: "with-tasks", initialPrompt: TASK_PROMPT },
  { name: "without-tasks", initialPrompt: undefined },
] as const;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

/** What 0.5.206 stored with the rail open; written once, so a reload keeps what the app wrote. */
async function storeOpenTaskRail(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (localStorage.getItem("panel-state")) return;
    localStorage.setItem(
      "panel-state",
      JSON.stringify({
        state: {
          desktop: { agentListOpen: true, fileExplorerOpen: true, focusModeEnabled: false },
          sidebarWidth: 320,
          explorerWidth: 240,
        },
        version: 14,
      }),
    );
  });
}

async function openSession(page: Page, agent: MockAgentWorkspace, hasTasks: boolean) {
  await openAgentRoute(page, agent);
  await expect(page.getByRole("textbox", { name: "Message agent..." }).first()).toBeVisible({
    timeout: 30_000,
  });
  if (hasTasks) {
    // The transcript still shows the session's task calls, and their tasks when opened.
    const row = page.getByRole("button", { name: "Created 1 tasks" }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();
    await expect(page.getByText(/^stress-update-\d$/).first()).toBeVisible();
  }
}

async function expectNoTaskUi(page: Page): Promise<void> {
  await expect(page.getByTestId("workspace-explorer-toggle")).toHaveCount(0);
  await expect(page.locator('[data-testid^="task-sidebar"]')).toHaveCount(0);
  await expect(page.getByTestId("explorer-header")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /\d+\/\d+ tasks/ })).toHaveCount(0);
  await expect(page.getByText("no tasks", { exact: true })).toHaveCount(0);
}

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({ viewport: layout.viewport });

    for (const session of SESSIONS) {
      test(`${session.name}: no rail, toggle, or gap`, async ({ page }) => {
        const agent = await seedMockAgentWorkspace({
          repoPrefix: `no-task-rail-${layout.name}-`,
          title: `Session ${session.name}`,
          initialPrompt: session.initialPrompt,
        });
        try {
          await storeOpenTaskRail(page);
          await openSession(page, agent, session.initialPrompt !== undefined);
          await expectNoTaskUi(page);

          // The chat runs from the left sidebar to the window's right edge.
          const chat = page.getByTestId("agent-chat-scroll").filter({ visible: true }).first();
          await expect
            .poll(async () => {
              const box = await chat.boundingBox();
              return box ? [Math.round(box.x), Math.round(box.x + box.width)] : null;
            })
            .toEqual([layout.sidebarWidth, layout.viewport.width]);
          await shot(page, `${layout.name}-${session.name}`);

          const stored = await page.evaluate(() => localStorage.getItem("panel-state"));
          expect(stored).toContain('"version":15');
          expect(stored).not.toContain("fileExplorerOpen");
        } finally {
          await agent.cleanup();
        }
      });
    }
  });
}

test.describe("focus mode", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("draws no task line above the composer", async ({ page }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "no-task-rail-focus-",
      title: "Session in focus mode",
      initialPrompt: TASK_PROMPT,
    });
    try {
      await openSession(page, agent, true);
      const modifier = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${modifier}+Shift+F`);
      await expect(page.getByRole("button", { name: "Exit focus mode" })).toBeVisible();
      await expectNoTaskUi(page);
      await shot(page, "desktop-focus-mode-with-tasks");
    } finally {
      await agent.cleanup();
    }
  });
});
