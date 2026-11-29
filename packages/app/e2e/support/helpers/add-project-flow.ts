import { expect, type Locator, type Page } from "@playwright/test";
import { parseHostWorkspaceRouteFromPathname } from "../../../src/utils/host-routes";
import { expectComposerVisible } from "./composer";
import { connectSeedClient } from "./seed-client";

export type AddProjectFlowPage =
  | "host"
  | "method"
  | "directory-search"
  | "github-search"
  | "github-location"
  | "new-directory-parent"
  | "new-directory-name";

export type AddProjectMethod = "directory-search" | "browse" | "github" | "new-directory";

const METHOD_DESTINATIONS: Record<Exclude<AddProjectMethod, "browse">, AddProjectFlowPage> = {
  "directory-search": "directory-search",
  github: "github-search",
  "new-directory": "new-directory-parent",
};

export function addProjectFlow(page: Page): Locator {
  return page.getByTestId("add-project-flow");
}

export function addProjectFlowInput(page: Page): Locator {
  return page.getByTestId("add-project-flow-input");
}

export function addProjectFlowBack(page: Page): Locator {
  return page.getByTestId("add-project-flow-back");
}

export function addProjectFlowHost(page: Page, serverId: string): Locator {
  return page.getByTestId(`add-project-flow-host-${serverId}`);
}

export function addProjectFlowMethod(page: Page, method: AddProjectMethod): Locator {
  return page.getByTestId(`add-project-flow-method-${method}`);
}

export async function expectAddProjectPage(page: Page, kind: AddProjectFlowPage): Promise<Locator> {
  const currentPage = page.getByTestId(`add-project-flow-page-${kind}`);
  await expect(currentPage).toBeVisible({ timeout: 30_000 });
  return currentPage;
}

async function openAddProjectFlowSurface(
  page: Page,
  expectedPage: "host" | "method",
): Promise<void> {
  await page.getByTestId("sidebar-add-project").click();
  await expect(addProjectFlow(page)).toBeVisible({ timeout: 30_000 });
  await expectAddProjectPage(page, expectedPage);
}

export async function openAddProjectFlow(page: Page): Promise<void> {
  await openAddProjectFlowSurface(page, "method");
}

export async function openAddProjectHostSelection(page: Page): Promise<void> {
  await openAddProjectFlowSurface(page, "host");
  await expect(addProjectFlowInput(page)).toBeFocused();
}

export async function chooseAddProjectMethod(page: Page, method: AddProjectMethod): Promise<void> {
  const option = addProjectFlowMethod(page, method);
  await expect(option).toBeVisible();
  await option.click();
  if (method !== "browse") {
    await expectAddProjectPage(page, METHOD_DESTINATIONS[method]);
  }
}

export interface AddedProjectWorkspace {
  projectId: string;
  workspaceId: string;
}

/**
 * Adding a project creates one empty workspace right away and lands in the
 * normal workspace screen (Daseo delta 9), not the New Workspace intro form.
 * Reads the project id from the daemon that owns the workspace.
 */
export async function expectAddedProjectWorkspace(
  page: Page,
  input: {
    projectName: string;
    serverId: string;
    /** Daemon port of `serverId` when it is not the default e2e daemon. */
    port?: number;
  },
): Promise<AddedProjectWorkspace> {
  await expect(
    page.locator('[data-testid^="sidebar-project-row-"]').filter({ hasText: input.projectName }),
  ).not.toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(() => parseHostWorkspaceRouteFromPathname(new URL(page.url()).pathname)?.serverId, {
      timeout: 30_000,
    })
    .toBe(input.serverId);
  const route = parseHostWorkspaceRouteFromPathname(new URL(page.url()).pathname);
  expect(route).not.toBeNull();
  const workspaceId = route!.workspaceId;
  await expectComposerVisible(page, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Workspace project" })).toHaveCount(0);

  const client = await connectSeedClient({ port: input.port });
  try {
    const workspace = (await client.fetchWorkspaces()).entries.find(
      (entry) => entry.id === workspaceId,
    );
    expect(workspace?.projectDisplayName).toBe(input.projectName);
    const projectId = workspace!.projectId;
    const projectWorkspaces = await client.fetchWorkspaces({ filter: { projectId } });
    expect(projectWorkspaces.entries.map((entry) => entry.id)).toEqual([workspaceId]);
    const agents = await client.fetchAgents({ scope: "active" });
    expect(agents.entries.filter((entry) => entry.agent.workspaceId === workspaceId)).toEqual([]);
    return { projectId, workspaceId };
  } finally {
    await client.close();
  }
}
