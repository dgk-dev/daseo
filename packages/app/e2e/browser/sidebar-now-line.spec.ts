import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import {
  openMobileAgentSidebar,
  selectSidebarStatusGrouping,
  showWorkspaceHoverCard,
} from "../support/helpers/sidebar";

/**
 * Daseo delta 186: the main line of a sidebar row says where the session stands now, and the
 * line under it is its fixed name. Without such a line the name is the main line, alone.
 *
 * Set NOW_LINE_SHOTS_DIR to also save screenshots of the sidebar at each width.
 */
const SHOTS_DIR = process.env.NOW_LINE_SHOTS_DIR;
const PINNED_AT = "2026-12-26T01:00:00.000Z";

interface FixtureRow {
  name: string;
  nowLine: string | null;
  status?: "running" | "attention" | "needs_input";
  pinnedAt?: string;
  projectDisplayName?: string;
}

const HOST_NAME = "Guesuks-Mac-mini";
const SELECTED = 1;
const ROWS: FixtureRow[] = [
  { name: "대한민국 학생 시위 니즈와 지원 방향 조사", nowLine: "학생 발언 캐러셀 게시 결정" },
  {
    name: "dailremote 전면 최적화",
    nowLine: "원격 입력 수정·폰 터치 기본값 빌드 중",
    status: "running",
  },
  { name: "거실 리폼등 연결 방법", nowLine: null },
  {
    name: "자체 기장·급여·연말정산 진행 현황과 2027년 1월 실제 장부 전환 준비 전수조사",
    nowLine: "HYM 연습 장부 야간 시험 예약됨; 2027 실장부 선택 대기",
    status: "attention",
  },
  {
    name: "Check Remaining Korean Agent Directions",
    nowLine: "English blocks added for Korean messages",
  },
  {
    name: "월마감 위하고 연습 전표 초기화",
    nowLine: "사업소득 중복 건 문의 예약",
    pinnedAt: PINNED_AT,
  },
];

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

/** Patches rows in the app's session store through Metro's dev module registry: no Luna here. */
async function patchRows(page: Page, rows: Array<{ id: string } & Partial<FixtureRow>>) {
  const patched = await page.evaluate(
    ({ serverId, patches }) => {
      interface MetroModule {
        verboseName?: string;
        isInitialized?: boolean;
        publicModule?: { exports?: Record<string, unknown> };
      }
      interface Store {
        getState(): {
          sessions: Record<string, { workspaces: Map<string, Record<string, unknown>> }>;
          setWorkspaces(id: string, workspaces: Map<string, unknown>): void;
        };
      }
      const registry = (globalThis as { __r?: { getModules?: () => Map<number, MetroModule> } })
        .__r;
      for (const module of registry?.getModules?.().values() ?? []) {
        if (!module.isInitialized || !module.verboseName?.endsWith("stores/session-store.ts")) {
          continue;
        }
        const store = module.publicModule?.exports?.useSessionStore as Store | undefined;
        const workspaces = store?.getState().sessions[serverId]?.workspaces;
        if (!store || !workspaces) return false;
        const next = new Map<string, unknown>(workspaces);
        for (const { id, ...patch } of patches) {
          const current = workspaces.get(id);
          if (!current) return false;
          next.set(id, { ...current, ...patch });
        }
        store.getState().setWorkspaces(serverId, next);
        return true;
      }
      return false;
    },
    { serverId: getServerId(), patches: rows },
  );
  expect(patched).toBe(true);
}

async function setSidebarWidth(page: Page, width: number): Promise<void> {
  const applied = await page.evaluate((next) => {
    interface MetroModule {
      verboseName?: string;
      isInitialized?: boolean;
      publicModule?: { exports?: Record<string, unknown> };
    }
    const registry = (globalThis as { __r?: { getModules?: () => Map<number, MetroModule> } }).__r;
    for (const module of registry?.getModules?.().values() ?? []) {
      if (!module.isInitialized || !module.verboseName?.endsWith("panel-store/index.ts")) continue;
      const store = module.publicModule?.exports?.usePanelStore as
        | { getState(): { setSidebarWidth(value: number): void } }
        | undefined;
      store?.getState().setSidebarWidth(next);
      return Boolean(store);
    }
    return false;
  }, width);
  expect(applied).toBe(true);
}

const rowOf = (page: Page, id: string) =>
  page.getByTestId(`sidebar-workspace-row-${getServerId()}:${id}`);

/** The two lines of a row: same left edge, one line each, the name below the main line. */
async function expectAligned(page: Page, id: string, name: string): Promise<void> {
  const row = rowOf(page, id);
  await expect(row.getByTestId("sidebar-workspace-secondary-line")).toHaveText(name);
  const title = await row.getByTestId("sidebar-workspace-main-line").boundingBox();
  const line = await row.getByTestId("sidebar-workspace-secondary-line").boundingBox();
  const bounds = await row.boundingBox();
  if (!title || !line || !bounds) throw new Error(`Row ${id} is not drawn`);
  expect(Math.abs(title.x - line.x)).toBeLessThanOrEqual(0.5);
  expect(line.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
  expect(line.height).toBeLessThanOrEqual(17);
  expect(line.x + line.width).toBeLessThanOrEqual(bounds.x + bounds.width);
}

test("a row says where its session stands, at every width", async ({ page }) => {
  test.setTimeout(240_000);
  const seeded = await seedWorkspace({
    repoPrefix: "now-line-",
    git: false,
    title: ROWS[0]!.name,
  });
  try {
    const ids = [seeded.workspaceId];
    for (const { name } of ROWS.slice(1)) {
      const created = await seeded.client.createWorkspace({
        source: { kind: "directory", path: seeded.repoPath, projectId: seeded.projectId },
        title: name,
      });
      if (!created.workspace) throw new Error(created.error ?? "No workspace");
      ids.push(created.workspace.id);
    }
    const id = (index: number) => ids[index]!;
    const patches = ROWS.map(({ name: _name, ...patch }, index) => ({ id: id(index), ...patch }));
    const topOf = async (index: number) => (await rowOf(page, id(index)).boundingBox())!.y;

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppShell(page);
    await rowOf(page, id(SELECTED)).click();
    await expect(page.getByTestId("workspace-header-title")).toHaveText(ROWS[SELECTED]!.name);
    const headerHeight = async () =>
      (await page
        .getByTestId("workspace-header-title")
        .locator("xpath=ancestor::*[5]")
        .boundingBox())!.height;
    const headerBefore = await headerHeight();
    const plainRowHeight = (await rowOf(page, id(2)).boundingBox())!.height;
    await patchRows(page, patches);

    for (const [index, row] of ROWS.entries()) {
      const drawn = rowOf(page, id(index));
      await expect(drawn.getByTestId("sidebar-workspace-main-line")).toHaveText(
        row.nowLine ?? row.name,
      );
      if (row.nowLine === null) {
        await expect(drawn.getByTestId("sidebar-workspace-secondary-line")).toHaveCount(0);
        continue;
      }
      await expectAligned(page, id(index), row.name);
    }
    // No line, no space for one; with one, exactly the 16pt second line more, whatever its length.
    expect((await rowOf(page, id(2)).boundingBox())!.height).toBe(plainRowHeight);
    for (const index of [0, 1, 3, 4]) {
      expect((await rowOf(page, id(index)).boundingBox())!.height).toBe(plainRowHeight + 16);
    }
    await expect(rowOf(page, id(0))).toHaveAttribute(
      "aria-label",
      new RegExp(`${ROWS[0]!.nowLine}, ${ROWS[0]!.name}`),
    );
    await expect(page.getByTestId("workspace-header-title")).toHaveText(ROWS[SELECTED]!.nowLine!);
    await expect(page.getByTestId("workspace-header-secondary-title")).toHaveText(
      ROWS[SELECTED]!.name,
    );
    expect(await headerHeight()).toBe(headerBefore);
    await shot(page, "1440-sidebar-320");

    // A new line moves no row and changes no header height.
    const before = [await topOf(0), await topOf(3), await topOf(4)];
    await patchRows(page, [{ id: id(SELECTED), nowLine: "빌드 확인 대기" }]);
    await expect(page.getByTestId("workspace-header-title")).toHaveText("빌드 확인 대기");
    expect([await topOf(0), await topOf(3), await topOf(4)]).toEqual(before);
    expect(await headerHeight()).toBe(headerBefore);
    await patchRows(page, patches);

    await showWorkspaceHoverCard(page, id(3));
    await expect(page.getByTestId("hover-card-workspace-main-line")).toHaveText(ROWS[3]!.nowLine!);
    await expect(page.getByTestId("hover-card-workspace-secondary-line")).toHaveText(ROWS[3]!.name);
    // The card fades in; the picture is of the finished one.
    await page.waitForTimeout(400);
    await shot(page, "1440-hover-card");
    await page.mouse.move(900, 500);
    await expect(page.getByTestId("workspace-hover-card")).toHaveCount(0);

    await setSidebarWidth(page, 160);
    await expect
      .poll(async () => (await rowOf(page, id(0)).boundingBox())!.width)
      .toBeLessThan(165);
    await expectAligned(page, id(3), ROWS[3]!.name);
    await shot(page, "1440-sidebar-160");
    await setSidebarWidth(page, 320);

    await selectSidebarStatusGrouping(page);
    await expect(page.getByTestId("sidebar-display-preferences-content")).toHaveCount(0);
    await expectAligned(page, id(3), ROWS[3]!.name);
    await shot(page, "1440-status-groups");

    // Phone, with the host and folder names of the real setup. The fixture seeds the host list on
    // every load, so the name is set after it and the page loaded again.
    await page.addInitScript((label) => {
      const key = "@paseo:daemon-registry";
      const hosts = JSON.parse(localStorage.getItem(key) ?? "[]") as Array<{ label?: string }>;
      for (const host of hosts) host.label = label;
      localStorage.setItem(key, JSON.stringify(hosts));
    }, HOST_NAME);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const title = page.getByTestId("workspace-header-title").first();
    // Its text is the now line or the name, depending on how much the app has restored so far.
    await expect(title).toBeVisible();
    const project = page.getByTestId("workspace-header-subtitle").first();
    const host = page
      .getByTestId("workspace-header-title")
      .locator("xpath=..")
      .getByText(HOST_NAME);
    const secondary = page.getByTestId("workspace-header-secondary-title");
    const setHeader = (nowLine: string | null, name = ROWS[SELECTED]!.name) =>
      patchRows(page, [
        { ...patches[SELECTED]!, name, nowLine, projectDisplayName: "hym-feedback" },
      ]);

    // The reloaded app is still restoring its rows, which can undo the first patches.
    await expect(async () => {
      await setHeader(null);
      await page.waitForTimeout(500);
      await expect(secondary).toHaveCount(0, { timeout: 100 });
      await expect(project).toHaveText("hym-feedback", { timeout: 100 });
    }).toPass({ timeout: 30_000 });
    await expect(host).toBeVisible();
    const phoneHeader = await headerHeight();
    const titleTop = (await title.boundingBox())!.y;
    const menuLeft = (await page
      .getByTestId("workspace-header-menu-trigger")
      .first()
      .boundingBox())!.x;
    await shot(page, "390-header-no-line");

    for (const [shotName, line, name, projectFits] of [
      ["short", "초안 승인 대기", "매장 안내", true],
      ["long", "연습 장부 시험 결과 확인 후 배포 승인 중", ROWS[3]!.name, false],
    ] as const) {
      await setHeader(line, name);
      await expect(title).toHaveText(line);
      await expect(secondary).toHaveText(name);
      const row = (await secondary.locator("xpath=..").boundingBox())!;
      const box = (await secondary.boundingBox())!;
      // First on the row, and cut only when the row itself is too narrow.
      expect(box.x).toBeCloseTo((await title.boundingBox())!.x, 0);
      expect(box.x + box.width).toBeLessThanOrEqual(menuLeft);
      const cut = await secondary.evaluate((el) => el.scrollWidth > el.clientWidth);
      if (cut) expect(box.width).toBeCloseTo(row.width, 0);
      // The project and the host are there whole or not at all.
      const projectBox = (await project.boundingBox())!;
      expect(projectBox.y < row.y + row.height - 1).toBe(projectFits);
      for (const item of [project, host]) {
        const itemBox = (await item.boundingBox())!;
        const inRow = itemBox.y < row.y + row.height - 1;
        if (inRow) expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(row.x + row.width);
      }
      expect(await headerHeight()).toBe(phoneHeader);
      expect(Math.abs((await title.boundingBox())!.y - titleTop)).toBeLessThanOrEqual(0.5);
      await shot(page, `390-header-${shotName}`);
    }
    await patchRows(page, patches);
    await patchRows(page, [{ id: id(SELECTED), name: ROWS[SELECTED]!.name }]);
    await openMobileAgentSidebar(page);
    await expect(rowOf(page, id(0))).toBeInViewport({ ratio: 1 });
    await expectAligned(page, id(0), ROWS[0]!.name);
    await page.waitForTimeout(400);
    await shot(page, "390-sidebar");
  } finally {
    await seeded.cleanup();
  }
});
