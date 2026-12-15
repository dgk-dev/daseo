import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { writeJsonFileAtomic } from "./atomic-file.js";
import type { AutomationPolicyState } from "./automation-policy.js";
import { isPathWithin } from "./automation-policy.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "./workspace-registry.js";

// Local fork (DASEO.md delta 169). `hideEmptyProjects` in automation-policy.json hides project
// headers that scheduled runs left behind (hdex-cafe24 and the like). Hiding is the project
// registry's own soft archive: the project, its archived workspaces and their history stay on
// disk, and restoring an archived workspace brings the project back. A project is hidden only
// while it has no active workspace, so a folder opened by hand stays visible. This file records
// which projects the policy hid, so removing a root from the list (or removing the policy)
// restores exactly those.

export const AUTOMATION_HIDDEN_PROJECTS_FILENAME = "automation-hidden-projects.json";

const HiddenProjectsFileSchema = z.object({
  version: z.literal(1),
  projects: z.record(z.string(), z.object({ rootPath: z.string(), archivedAt: z.string() })),
});
type HiddenProjectsFile = z.infer<typeof HiddenProjectsFileSchema>;

export interface HiddenProjectRegistry {
  list(): Promise<PersistedProjectRecord[]>;
  archive(projectId: string, archivedAt: string): Promise<void>;
  upsert(record: PersistedProjectRecord): Promise<void>;
}

export interface HiddenProjectWorkspaceRegistry {
  list(): Promise<PersistedWorkspaceRecord[]>;
}

async function readHiddenProjects(path: string): Promise<HiddenProjectsFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, projects: {} };
    throw error;
  }
  return HiddenProjectsFileSchema.parse(JSON.parse(text));
}

export interface HiddenProjectsReconcileResult {
  hidden: string[];
  restored: string[];
}

/**
 * Only an active workspace (pinned or not) keeps a project visible. An archived workspace keeps
 * its old `pinnedAt` as history (hdex-cafe24 had two such from 2026-09 and 2026-11); it neither
 * blocks hiding nor triggers a restore.
 */
function hasOpenWork(workspaces: PersistedWorkspaceRecord[], projectId: string): boolean {
  return workspaces.some((workspace) => workspace.projectId === projectId && !workspace.archivedAt);
}

/**
 * Hides empty listed projects and restores the ones this policy hid that are unlisted or have
 * open work again. Never touches a workspace or an agent. An invalid policy hides nothing and
 * restores only projects that have open work (an invalid file must not undo the owner's choice);
 * an absent or disabled policy restores everything it hid.
 *
 * Crash and race safety: the ledger entry (with the exact archivedAt) is written before the
 * archive, so a crash between the two leaves an entry the next pass drops; workspaces are read
 * again right after each archive, and a project that gained open work meanwhile is restored at
 * once; every pass restores a hidden project that has open work, listed or not.
 */
export async function reconcileHiddenEmptyProjects(input: {
  paseoHome: string;
  policyState: AutomationPolicyState;
  projectRegistry: HiddenProjectRegistry;
  workspaceRegistry: HiddenProjectWorkspaceRegistry;
  now: () => Date;
  logger: Logger;
}): Promise<HiddenProjectsReconcileResult> {
  const result: HiddenProjectsReconcileResult = { hidden: [], restored: [] };
  const ledgerPath = join(input.paseoHome, AUTOMATION_HIDDEN_PROJECTS_FILENAME);
  const ledger = await readHiddenProjects(ledgerPath);
  const invalid = input.policyState.status === "invalid";
  const hideRoots =
    input.policyState.status === "enabled" ? input.policyState.policy.hideEmptyProjects : [];
  const isListed = (rootPath: string) =>
    hideRoots.some((root) => isPathWithin(rootPath, root) && isPathWithin(root, rootPath));
  const projects = await input.projectRegistry.list();
  let workspaces = await input.workspaceRegistry.list();

  const restore = async (project: PersistedProjectRecord): Promise<void> => {
    const anotherActiveAtRoot = (await input.projectRegistry.list()).some(
      (candidate) =>
        candidate.projectId !== project.projectId &&
        !candidate.archivedAt &&
        isPathWithin(candidate.rootPath, project.rootPath) &&
        isPathWithin(project.rootPath, candidate.rootPath),
    );
    // With another active project at that root, unarchiving would show the folder twice; the
    // open work is then under the other project, or the owner restores one by hand.
    if (!anotherActiveAtRoot || hasOpenWork(workspaces, project.projectId)) {
      await input.projectRegistry.upsert({
        ...project,
        archivedAt: null,
        updatedAt: input.now().toISOString(),
      });
      result.restored.push(project.rootPath);
    }
    delete ledger.projects[project.projectId];
    await writeJsonFileAtomic(ledgerPath, ledger);
  };

  for (const [projectId, entry] of Object.entries(ledger.projects)) {
    const project = projects.find((candidate) => candidate.projectId === projectId);
    if (!project || !project.archivedAt || project.archivedAt !== entry.archivedAt) {
      // Removed, restored, archived again by someone else, or a crash before the archive:
      // no longer ours to restore.
      delete ledger.projects[projectId];
      await writeJsonFileAtomic(ledgerPath, ledger);
      continue;
    }
    const openWork = hasOpenWork(workspaces, projectId);
    if (openWork || (!invalid && !isListed(project.rootPath))) {
      await restore(project);
    }
  }

  if (invalid) return result;

  for (const project of projects) {
    if (project.archivedAt || !isListed(project.rootPath)) continue;
    if (hasOpenWork(workspaces, project.projectId)) continue;
    const archivedAt = input.now().toISOString();
    ledger.projects[project.projectId] = { rootPath: project.rootPath, archivedAt };
    await writeJsonFileAtomic(ledgerPath, ledger);
    await input.projectRegistry.archive(project.projectId, archivedAt);
    workspaces = await input.workspaceRegistry.list();
    if (hasOpenWork(workspaces, project.projectId)) {
      // Someone opened work in it while we were hiding it.
      await restore({ ...project, archivedAt });
      continue;
    }
    result.hidden.push(project.rootPath);
  }

  if (result.hidden.length > 0 || result.restored.length > 0) {
    input.logger.info(result, "Applied hideEmptyProjects from automation policy");
  }
  return result;
}

export const HIDDEN_PROJECTS_RECONCILE_INTERVAL_MS = 10 * 60 * 1000;

/** Applies `hideEmptyProjects` at start and every ten minutes; returns the stop function. */
export function startHiddenProjectReconciler(input: {
  paseoHome: string;
  readPolicy: () => Promise<AutomationPolicyState>;
  projectRegistry: HiddenProjectRegistry;
  workspaceRegistry: HiddenProjectWorkspaceRegistry;
  logger: Logger;
  intervalMs?: number;
}): () => void {
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      await reconcileHiddenEmptyProjects({
        paseoHome: input.paseoHome,
        policyState: await input.readPolicy(),
        projectRegistry: input.projectRegistry,
        workspaceRegistry: input.workspaceRegistry,
        now: () => new Date(),
        logger: input.logger,
      });
    } catch (error) {
      input.logger.warn({ err: error }, "Failed to apply hideEmptyProjects");
    } finally {
      running = false;
    }
  };
  void pass();
  const timer = setInterval(
    () => void pass(),
    input.intervalMs ?? HIDDEN_PROJECTS_RECONCILE_INTERVAL_MS,
  );
  timer.unref?.();
  return () => clearInterval(timer);
}
