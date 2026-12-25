import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import type {
  AgentBackgroundWaitItemPayload,
  AgentBackgroundWaitsPayload,
  AgentWorkPulsePayload,
} from "@getpaseo/protocol/messages";
import { test, expect } from "../support/fixtures";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  type MockAgentWorkspace,
} from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";

/**
 * Daseo delta 180: what background waits and subagents are doing, in the line under the finished
 * turn and in the subagents track.
 *
 * Set BACKGROUND_PROGRESS_SHOTS_DIR to also save screenshots of each state at each width.
 */
const SHOTS_DIR = process.env.BACKGROUND_PROGRESS_SHOTS_DIR;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 884, height: 1104 },
  { width: 390, height: 844 },
  { width: 344, height: 882 },
];
const SECOND = 1000;
const MINUTE = 60 * SECOND;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

interface FixtureAgent {
  attentionReason?: "permission";
  id: string;
  title?: string;
  status?: string;
  createdAt?: number;
  lastActivityAt?: number;
  backgroundWaits?: AgentBackgroundWaitsPayload;
  workPulse?: AgentWorkPulsePayload & { runningSince?: number };
}

/**
 * Puts reports into the app's session store through Metro's dev module registry: the mock provider
 * registers no waits. The agent with `parentId` is updated; the others become its subagents.
 */
async function injectAgents(
  page: Page,
  parentId: string,
  parent: Omit<FixtureAgent, "id">,
  children: FixtureAgent[] = [],
): Promise<void> {
  const injected = await page.evaluate(
    ({ serverId, targetId, parentPatch, childAgents }) => {
      interface MetroModule {
        verboseName?: string;
        isInitialized?: boolean;
        publicModule?: { exports?: Record<string, unknown> };
      }
      interface Store {
        getState(): {
          sessions: Record<string, { agents: Map<string, Record<string, unknown>> }>;
          setAgents(id: string, agents: Map<string, unknown>): void;
        };
      }
      const registry = (globalThis as { __r?: { getModules?: () => Map<number, MetroModule> } })
        .__r;
      for (const module of registry?.getModules?.().values() ?? []) {
        if (!module.isInitialized || !module.verboseName?.endsWith("stores/session-store.ts")) {
          continue;
        }
        const store = module.publicModule?.exports?.useSessionStore as Store | undefined;
        const agents = store?.getState().sessions[serverId]?.agents;
        const base = agents?.get(targetId);
        if (!store || !agents || !base) return false;
        const patched = (patch: Record<string, unknown>) => ({
          ...patch,
          ...(patch.createdAt ? { createdAt: new Date(patch.createdAt as number) } : {}),
          ...(patch.lastActivityAt
            ? { lastActivityAt: new Date(patch.lastActivityAt as number) }
            : {}),
        });
        const next = new Map<string, unknown>([
          [
            targetId,
            { ...base, backgroundWaits: undefined, workPulse: undefined, ...patched(parentPatch) },
          ],
        ]);
        for (const child of childAgents) {
          next.set(child.id, {
            ...base,
            backgroundWaits: undefined,
            workPulse: undefined,
            parentAgentId: targetId,
            ...patched({ ...child }),
          });
        }
        store.getState().setAgents(serverId, next);
        return true;
      }
      return false;
    },
    {
      serverId: getServerId(),
      targetId: parentId,
      parentPatch: { ...parent },
      childAgents: children.map((child) => ({ ...child })),
    },
  );
  expect(injected).toBe(true);
}

/** Every state of the approved sketch, seconds old at the time of the call. */
function fixtureWaits() {
  const now = Date.now();
  const ago = (ms: number) => now - ms;
  const at = (ms: number) => ({ changedAt: ago(ms), outputAt: ago(ms), activeAt: ago(ms) });
  const items = {
    moving: {
      id: "moving",
      label: "푸시 검사",
      startedAt: ago(3 * MINUTE + 12 * SECOND),
      ...at(8 * SECOND),
      line: "office-typecheck passed in 41s",
      done: 4,
      total: 7,
    },
    stage: {
      id: "stage",
      label: "오피스 배포",
      startedAt: ago(2 * MINUTE + 5 * SECOND),
      ...at(12 * SECOND),
      line: "BUILDING hym-office",
      stage: "building",
    },
    working: {
      id: "working",
      label: "과거 자료 채우기",
      startedAt: ago(21 * MINUTE),
      changedAt: ago(4 * MINUTE),
      outputAt: ago(4 * MINUTE),
      activeAt: ago(3 * SECOND),
      line: "batch 14",
    },
    same: {
      id: "same",
      label: "시딩 배포 확인",
      startedAt: ago(9 * MINUTE),
      changedAt: ago(6 * MINUTE),
      outputAt: ago(20 * SECOND),
      activeAt: ago(20 * SECOND),
      line: "parse-error",
    },
    quiet: {
      id: "quiet",
      label: "폰 설치",
      startedAt: ago(14 * MINUTE),
      ...at(7 * MINUTE),
      line: "Performing Streamed Install",
    },
    timer: {
      id: "timer",
      label: "캐시 풀릴 때까지 대기",
      startedAt: ago(5 * MINUTE),
      changedAt: ago(5 * MINUTE),
      activeAt: ago(5 * MINUTE),
      endsAt: now + 10 * MINUTE + 30 * SECOND,
    },
  } satisfies Record<string, AgentBackgroundWaitItemPayload>;
  const lost = [{ label: "푸시", at: ago(8 * MINUTE), cause: "daemon_restart" }];
  return { now, ago, items, lost };
}

type ItemName = keyof ReturnType<typeof fixtureWaits>["items"];

function waitsOf(
  names: ItemName[],
  overrides: Partial<AgentBackgroundWaitsPayload> = {},
): AgentBackgroundWaitsPayload {
  const { items, now } = fixtureWaits();
  const list = names.map((name) => items[name]);
  return {
    pending: list.length,
    labels: list.map((entry) => entry.label).slice(0, 3),
    items: list,
    observedAt: now - SECOND,
    ...overrides,
  };
}

const SINGLE_STATES: Array<[string, () => AgentBackgroundWaitsPayload, RegExp]> = [
  ["moving", () => waitsOf(["timer", "moving", "stage"]), /· \d+s ago$/],
  ["stage", () => waitsOf(["stage"]), /· \d+s ago$/],
  ["working", () => waitsOf(["working"]), /· working/],
  ["same", () => waitsOf(["moving", "same"]), /· same output for 6min$/],
  ["quiet", () => waitsOf(["moving", "quiet"]), /· no change for 7min$/],
  ["timer", () => waitsOf(["timer"]), /· ends in 10min$/],
  [
    "unchecked",
    () => waitsOf(["moving", "stage"], { observedAt: Date.now() - 2 * MINUTE - SECOND }),
    /· not checked/,
  ],
  [
    "lost",
    () => ({ pending: 0, labels: [], items: [], lost: fixtureWaits().lost }),
    /· lost · Daseo restarted$/,
  ],
];
const MOVING_STATES = new Set(["moving", "stage", "working", "timer"]);

/**
 * Runs in the page: an agent update along the same path as a message from the host, so every
 * parsed object in it is new.
 */
function applyHostReport(input: {
  serverId: string;
  agentId: string;
  backgroundWaits: AgentBackgroundWaitsPayload;
}): void {
  interface MetroModule {
    verboseName?: string;
    isInitialized?: boolean;
    publicModule?: { exports?: Record<string, unknown> };
  }
  const registry = (globalThis as { __r?: { getModules?: () => Map<number, MetroModule> } }).__r;
  const modules = [...(registry?.getModules?.().values() ?? [])];
  const exportsOf = (name: string) =>
    modules.find((entry) => entry.isInitialized && entry.verboseName?.endsWith(name))?.publicModule
      ?.exports as Record<string, (...args: unknown[]) => unknown>;
  const store = exportsOf("stores/session-store.ts").useSessionStore as unknown as {
    getState(): { sessions: Record<string, { agents: Map<string, unknown> }> };
  };
  const current = store.getState().sessions[input.serverId]?.agents.get(input.agentId);
  const snapshot = exportsOf("utils/agent-snapshots.ts").projectAgentSnapshot(current) as object;
  const payload = JSON.parse(
    JSON.stringify({ ...snapshot, backgroundWaits: input.backgroundWaits }),
  );
  exportsOf("utils/agent-directory-sync.ts").applyAgentDirectoryDelta({
    serverId: input.serverId,
    delta: { kind: "upsert", agent: payload },
  });
}

function readRenderProfile() {
  return {
    ids: (globalThis.__PASEO_RENDER_PROFILE__ ?? []).map((sample) => sample.id),
    reasons: globalThis.__PASEO_RENDER_PROFILE_REASONS__ ?? {},
  };
}

test.describe("Background progress", () => {
  let agent: MockAgentWorkspace;

  test.describe.configure({ timeout: 240_000 });

  test.beforeAll(async () => {
    agent = await seedMockAgentWorkspace({
      repoPrefix: "background-progress-",
      title: "Background progress",
      initialPrompt: "emit 2 agent stream updates",
    });
    await agent.client.waitForAgentUpsert(agent.agentId, (entry) => entry.status === "idle");
  });

  test.afterAll(async () => {
    await agent?.cleanup();
  });

  async function open(page: Page, viewport: { width: number; height: number }) {
    await page.setViewportSize(viewport);
    await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
    await expect(page.getByRole("textbox", { name: "Message agent..." }).first()).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("turn-working-indicator")).toHaveCount(0, { timeout: 30_000 });
  }

  /** The label, count and state are whole on screen: nothing is cut inside or past the edge. */
  async function expectReadable(page: Page, testIds: string[], viewportWidth: number) {
    for (const testId of testIds) {
      const target = page.getByTestId(testId).first();
      const fits = await target.evaluate((node) => node.scrollWidth <= node.clientWidth + 1);
      expect(fits, `${testId} is cut at ${viewportWidth}`).toBe(true);
      const box = await target.boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewportWidth);
    }
  }

  test("one line says what the wait does, and opens to all of them", async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await open(page, viewport);
      const status = page.getByTestId("turn-background-wait-status");
      for (const [name, build, words] of SINGLE_STATES) {
        await injectAgents(page, agent.agentId, { backgroundWaits: build() });
        await expect(status).toHaveText(words);
        const line = page.getByTestId("turn-background-wait-indicator");
        expect((await line.boundingBox())?.height).toBeLessThanOrEqual(26);
        await expect(line.getByTestId("turn-working-spinner")).toHaveCount(
          MOVING_STATES.has(name) ? 1 : 0,
        );
        await expectReadable(
          page,
          ["turn-background-wait-label", "turn-background-wait-status"],
          viewport.width,
        );
        await shot(page, `line-${name}-${viewport.width}`);
      }

      const { lost } = fixtureWaits();
      const all = waitsOf(["moving", "stage", "working", "same", "quiet", "timer"], { lost });
      await injectAgents(page, agent.agentId, { backgroundWaits: all });
      const toggle = page.getByTestId("turn-background-wait-toggle");
      await expect(toggle).toHaveAccessibleName("Background work: 푸시, lost, 6 more");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByTestId("background-wait-detail-lost")).toHaveText(
        "lost · Daseo restarted",
      );
      const list = page.getByTestId("turn-background-wait-list");
      // A long list scrolls inside its cap, so it cannot push the pressed line out of view.
      // Its own width decides whether rows are stacked: at 884 the sidebar leaves the pane narrow.
      const maxHeight = ((await list.boundingBox())?.width ?? 0) < 600 ? 280 : 200;
      await expect(list.locator('[data-testid^="background-wait-row-"]')).toHaveCount(6);
      expect((await list.boundingBox())?.height).toBeLessThanOrEqual(maxHeight);
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await expect(list).toBeInViewport({ ratio: 1 });
      await shot(page, `list-${viewport.width}`);

      const { items } = fixtureWaits();
      const longStage = {
        ...items.stage,
        label: "폰 앱 설치 확인",
        stage: "building android release apk for the fold",
      };
      const many = Array.from({ length: 15 }, (_, index) => ({
        ...(index % 2 === 0 ? items.moving : items.working),
        id: `many-${index}`,
        label: `대기 ${index + 1}`,
      }));
      await injectAgents(page, agent.agentId, {
        backgroundWaits: waitsOf([], { pending: 16, items: [longStage, ...many] }),
      });
      await expect(list.locator('[data-testid^="background-wait-row-"]')).toHaveCount(15);
      expect((await list.boundingBox())?.height).toBeLessThanOrEqual(maxHeight);
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await expectReadable(page, ["background-wait-name"], viewport.width);
      await shot(page, `list-long-${viewport.width}`);
      await toggle.click();
      await expect(list).toHaveCount(0);

      await injectAgents(page, agent.agentId, {
        backgroundWaits: { pending: 3, labels: ["푸시 검사", "오피스 배포", "폰 설치"] },
      });
      await expect(page.getByTestId("turn-background-wait-label")).toHaveText(
        "Waiting in background · 푸시 검사 +2",
      );
      await shot(page, `old-extension-${viewport.width}`);
    }
  });

  function fixtureSubagents(): FixtureAgent[] {
    const { ago, items } = fixtureWaits();
    const waiting = (item: AgentBackgroundWaitItemPayload): AgentBackgroundWaitsPayload => ({
      pending: 1,
      labels: [item.label],
      items: [item],
      observedAt: ago(SECOND),
    });
    return [
      {
        id: "child-moving",
        title: "implement: 환불 붙여넣기",
        status: "running",
        createdAt: ago(29 * MINUTE),
        workPulse: { at: ago(20 * SECOND), text: "browser_screenshot", done: 6, total: 8 },
      },
      {
        id: "child-quiet",
        title: "implement: 폰 앱 연결 버튼",
        status: "running",
        createdAt: ago(51 * MINUTE),
        workPulse: { at: ago(12 * MINUTE), text: "bash phone-unlock", done: 5, total: 6 },
      },
      {
        id: "child-waiting",
        title: "implement: 오피스 알림 문구",
        status: "idle",
        createdAt: ago(18 * MINUTE),
        backgroundWaits: waiting({ ...items.moving, label: "푸시 검사" }),
        workPulse: { at: ago(3 * MINUTE), text: "wait_for" },
      },
      {
        id: "child-lost",
        title: "implement: 재고 화면",
        status: "idle",
        createdAt: ago(40 * MINUTE),
        lastActivityAt: ago(9 * MINUTE),
        backgroundWaits: {
          pending: 0,
          labels: [],
          lost: [{ label: "오피스 배포", at: ago(8 * MINUTE), cause: "reload" }],
        },
      },
      {
        id: "child-done",
        title: "implement: 쿠팡 정산",
        status: "idle",
        createdAt: ago(70 * MINUTE),
        lastActivityAt: ago(10 * MINUTE),
        workPulse: { at: ago(10 * MINUTE), text: "write", done: 8, total: 8 },
      },
    ];
  }

  test("subagent rows say what each one does", async ({ page }) => {
    const detail = (id: string) => page.getByTestId(`subagents-track-detail-${id}`);
    for (const viewport of VIEWPORTS) {
      await open(page, viewport);
      const { ago } = fixtureWaits();
      const children = fixtureSubagents();
      await injectAgents(
        page,
        agent.agentId,
        { lastActivityAt: ago(60 * MINUTE), backgroundWaits: undefined },
        children,
      );
      const header = page.getByTestId("subagents-track-header");
      await expect(header).toHaveAccessibleName("Running 3/5 · 1 lost · 1 quiet");
      await shot(page, `track-collapsed-${viewport.width}`);
      await header.click();
      await expect(detail("child-moving")).toHaveText(/^\d+s ago · browser_screenshot$/);
      await expect(detail("child-quiet")).toHaveText("no change for 12min · bash phone-unlock");
      await expect(detail("child-waiting")).toHaveText(/^\d+s ago · 푸시 검사$/);
      await expect(detail("child-lost")).toHaveText("session reloaded · 오피스 배포");
      await expect(detail("child-done")).toHaveCount(0);
      await expect(page.getByTestId("subagents-track-count-child-quiet")).toHaveText("5/6");
      await expect(page.getByTestId("subagents-track-glyph-quiet")).toHaveText("!");
      await shot(page, `track-expanded-${viewport.width}`);

      // Nothing runs any more and the lead has been idle since before the child ended.
      await injectAgents(page, agent.agentId, { lastActivityAt: ago(60 * MINUTE) }, [children[4]]);
      await expect(detail("child-done")).toHaveText(
        "finished 10min ago · lead has not picked it up",
      );
      if (viewport.width < 600) {
        const facts = detail("child-done").locator("..");
        expect(await facts.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(
          true,
        );
      }
      await shot(page, `track-not-picked-up-${viewport.width}`);

      // An older host reports neither pulses nor items: the plain rows of before.
      await injectAgents(
        page,
        agent.agentId,
        { lastActivityAt: Date.now() },
        children.slice(0, 2).map(({ workPulse: _pulse, ...child }) => child),
      );
      await expect(header).toHaveAccessibleName("Running 2/2");
      await expect(page.locator('[data-testid^="subagents-track-detail-"]')).toHaveCount(0);
      await expect(page.locator('[data-testid^="subagents-track-count-"]')).toHaveCount(0);
      await shot(page, `track-old-host-${viewport.width}`);
    }
  });

  test("the track names the subagents that need a look, and archiving says what is lost", async ({
    page,
  }) => {
    const questions: string[] = [];
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      void dialog.dismiss();
    });
    for (const viewport of VIEWPORTS) {
      await open(page, viewport);
      const { ago } = fixtureWaits();
      const [, quiet, waiting] = fixtureSubagents();
      const children: FixtureAgent[] = [
        {
          ...quiet,
          id: "child-long",
          workPulse: {
            at: ago(12 * MINUTE),
            text: "bash npm run typecheck",
            runningSince: ago(13 * MINUTE),
          },
        },
        waiting,
        {
          id: "child-asks",
          title: "implement: 권한 확인",
          status: "running",
          createdAt: ago(16 * MINUTE),
          attentionReason: "permission",
        },
        {
          id: "child-failed",
          title: "implement: 배송 조회",
          status: "error",
          createdAt: ago(15 * MINUTE),
          lastActivityAt: ago(5 * MINUTE),
        },
      ];
      await injectAgents(page, agent.agentId, { lastActivityAt: Date.now() }, children);
      const header = page.getByTestId("subagents-track-header");
      await expect(header).toHaveAccessibleName("Running 2/4 · 1 waiting · 1 failed");
      await shot(page, `track-look-collapsed-${viewport.width}`);
      await header.click();
      await expect(page.getByTestId("subagents-track-detail-child-long")).toHaveText(
        "on this for 13min · bash npm run typecheck",
      );
      await expect(page.getByTestId("subagents-track-time-child-asks")).toHaveCount(0);
      await shot(page, `track-look-expanded-${viewport.width}`);

      questions.length = 0;
      await page.getByTestId("subagents-track-row-child-waiting").hover();
      await page.getByTestId("subagents-track-archive-child-waiting").click();
      await expect.poll(() => questions.join()).toContain("will not wake it: 푸시 검사.");
      await expect(page.getByTestId("subagents-track-row-child-waiting")).toBeVisible();
    }
  });

  test("a report that only moves times leaves the conversation and the composer alone", async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS[0]);
    await open(page, VIEWPORTS[0]);
    await page.goto(`${page.url()}${page.url().includes("?") ? "&" : "?"}renderProfile=1`);
    await expect(page.getByRole("textbox", { name: "Message agent..." }).first()).toBeVisible({
      timeout: 60_000,
    });
    const report = (waits: AgentBackgroundWaitsPayload) =>
      page.evaluate(applyHostReport, {
        serverId: getServerId(),
        agentId: agent.agentId,
        backgroundWaits: waits,
      });
    const status = page.getByTestId("turn-background-wait-status");
    await report(waitsOf(["quiet"]));
    await expect(status).toHaveText("· no change for 7min");
    await page.waitForTimeout(1_000);
    await page.evaluate(() => globalThis.__PASEO_RESET_RENDER_PROFILE__?.());

    const { items, ago } = fixtureWaits();
    const seenAgain = (seconds: number) => ({
      ...items.quiet,
      changedAt: ago(seconds * SECOND),
      outputAt: ago(seconds * SECOND),
      activeAt: ago(seconds * SECOND),
    });
    await report(waitsOf(["quiet"], { items: [seenAgain(60 * 3)] }));
    await expect(status).toHaveText("· 3min ago");
    await report(waitsOf(["quiet"], { items: [seenAgain(20)] }));
    await expect(status).toHaveText(/^· \d+s ago$/);

    const profile = await page.evaluate(readRenderProfile);
    expect(profile.ids.filter((id) => id.startsWith("AgentComposerSection"))).toEqual([]);
    expect(profile.reasons).toEqual({});
    // The line itself is inside the stream section, so the profile was running.
    expect(profile.ids.some((id) => id.startsWith("AgentStreamSection"))).toBe(true);
  });
});
