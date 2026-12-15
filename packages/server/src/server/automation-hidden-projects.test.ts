import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { reconcileHiddenEmptyProjects } from "./automation-hidden-projects.js";
import { parseAutomationPolicy, type AutomationPolicyState } from "./automation-policy.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  type ProjectMutation,
} from "./workspace-registry.js";

const HOME = "/Users/tester";
const COMPANY = "/Users/tester/ws/hym";
const CAFE24 = "/Users/tester/ws/hdex-cafe24";
const MANUAL = "/Users/tester/ws/sstapt";
const T0 = "2026-12-01T00:00:00.000Z";

function policy(hideEmptyProjects: string[]): AutomationPolicyState {
  return parseAutomationPolicy(
    { version: 1, home: HOME, company: COMPANY, hideEmptyProjects },
    HOME,
  );
}

describe("hideEmptyProjects (delta 169)", () => {
  let dir: string;
  let projects: FileBackedProjectRegistry;
  let workspaces: FileBackedWorkspaceRegistry;
  let mutations: ProjectMutation[];
  let clock: Date;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "hidden-projects-test-"));
    projects = new FileBackedProjectRegistry(join(dir, "projects.json"), createTestLogger());
    workspaces = new FileBackedWorkspaceRegistry(join(dir, "workspaces.json"), createTestLogger());
    await projects.initialize();
    await workspaces.initialize();
    mutations = [];
    projects.subscribeToMutations((mutation) => {
      mutations.push(mutation);
    });
    clock = new Date("2026-12-15T00:00:00.000Z");
    for (const [projectId, rootPath] of [
      ["prj_cafe24", CAFE24],
      ["prj_manual", MANUAL],
      ["prj_hym", COMPANY],
    ] as const) {
      await projects.upsert(
        createPersistedProjectRecord({
          projectId,
          rootPath,
          kind: "non_git",
          displayName: rootPath.split("/").at(-1)!,
          createdAt: T0,
          updatedAt: T0,
        }),
      );
    }
    // History: an archived run workspace under the cafe24 project.
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "wks_old_run",
        projectId: "prj_cafe24",
        cwd: CAFE24,
        kind: "directory",
        displayName: "hdex-cafe24",
        createdAt: T0,
        updatedAt: T0,
        archivedAt: T0,
      }),
    );
    // A manual project with a live workspace.
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "wks_manual",
        projectId: "prj_manual",
        cwd: MANUAL,
        kind: "directory",
        displayName: "sstapt",
        createdAt: T0,
        updatedAt: T0,
      }),
    );
    mutations.length = 0;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const reconcile = (policyState: AutomationPolicyState) =>
    reconcileHiddenEmptyProjects({
      paseoHome: dir,
      policyState,
      projectRegistry: projects,
      workspaceRegistry: workspaces,
      now: () => clock,
      logger: createTestLogger(),
    });

  test("hides only empty listed projects and keeps their history", async () => {
    const result = await reconcile(policy([CAFE24, MANUAL]));

    expect(result).toEqual({ hidden: [CAFE24], restored: [] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBe(clock.toISOString());
    expect((await projects.get("prj_manual"))?.archivedAt).toBeNull();
    expect((await projects.get("prj_hym"))?.archivedAt).toBeNull();
    expect(await workspaces.get("wks_old_run")).toMatchObject({ projectId: "prj_cafe24" });
    expect((await workspaces.get("wks_manual"))?.archivedAt).toBeNull();
    expect(mutations.map((mutation) => [mutation.kind, mutation.projectId])).toEqual([
      ["archive", "prj_cafe24"],
    ]);
    const ledger = JSON.parse(await readFile(join(dir, "automation-hidden-projects.json"), "utf8"));
    expect(ledger.projects.prj_cafe24).toEqual({
      rootPath: CAFE24,
      archivedAt: clock.toISOString(),
    });
  });

  test("is idempotent", async () => {
    await reconcile(policy([CAFE24]));
    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [], restored: [] });
  });

  test("unlisting a root or removing the policy restores what it hid", async () => {
    await reconcile(policy([CAFE24]));
    clock = new Date("2026-12-16T00:00:00.000Z");

    expect(await reconcile({ status: "absent" })).toEqual({ hidden: [], restored: [CAFE24] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
    expect((await projects.get("prj_cafe24"))?.projectId).toBe("prj_cafe24");
  });

  test("an invalid policy neither hides nor restores", async () => {
    await reconcile(policy([CAFE24]));
    expect(await reconcile({ status: "invalid", error: "x" })).toEqual({
      hidden: [],
      restored: [],
    });
    expect((await projects.get("prj_cafe24"))?.archivedAt).not.toBeNull();
  });

  const openWorkspace = (
    workspaceId: string,
    extra: { archivedAt?: string; pinnedAt?: string } = {},
  ) =>
    workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId,
        projectId: "prj_cafe24",
        cwd: CAFE24,
        kind: "directory",
        displayName: "hdex-cafe24",
        createdAt: T0,
        updatedAt: T0,
        ...extra,
      }),
    );

  test("work opened while the project is being hidden brings it straight back", async () => {
    const archive = projects.archive.bind(projects);
    projects.archive = async (projectId, archivedAt) => {
      await archive(projectId, archivedAt);
      await openWorkspace("wks_opened_meanwhile");
    };

    const result = await reconcile(policy([CAFE24]));

    expect(result).toEqual({ hidden: [], restored: [CAFE24] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
    const ledger = JSON.parse(await readFile(join(dir, "automation-hidden-projects.json"), "utf8"));
    expect(ledger.projects).toEqual({});
  });

  test("a hidden project with open work is restored even while still listed", async () => {
    await reconcile(policy([CAFE24]));
    await openWorkspace("wks_later");

    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [], restored: [CAFE24] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
  });

  test("an archived workspace with a past pin neither blocks hiding nor restores", async () => {
    await openWorkspace("wks_old_pin", { archivedAt: T0, pinnedAt: T0 });

    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [CAFE24], restored: [] });
    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [], restored: [] });
    // History and the old pin are kept as they were.
    expect(await workspaces.get("wks_old_pin")).toMatchObject({
      projectId: "prj_cafe24",
      archivedAt: T0,
      pinnedAt: T0,
    });
  });

  test("an active pinned workspace keeps the project visible", async () => {
    await openWorkspace("wks_pinned_live", { pinnedAt: T0 });

    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [], restored: [] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
  });

  test("mixed: old pins hide, then an active workspace restores and unlisting keeps it", async () => {
    await openWorkspace("wks_old_pin_a", { archivedAt: T0, pinnedAt: T0 });
    await openWorkspace("wks_old_pin_b", { archivedAt: T0, pinnedAt: T0 });
    expect(await reconcile(policy([CAFE24, MANUAL]))).toEqual({ hidden: [CAFE24], restored: [] });

    await openWorkspace("wks_new_live");
    expect(await reconcile(policy([CAFE24, MANUAL]))).toEqual({ hidden: [], restored: [CAFE24] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
    expect((await projects.get("prj_manual"))?.archivedAt).toBeNull();
    expect(await reconcile({ status: "absent" })).toEqual({ hidden: [], restored: [] });
  });

  test("a crash between the intent and the archive leaves nothing to undo", async () => {
    projects.archive = async () => {
      throw new Error("crash");
    };
    await expect(reconcile(policy([CAFE24]))).rejects.toThrow("crash");
    const ledger = JSON.parse(await readFile(join(dir, "automation-hidden-projects.json"), "utf8"));
    expect(Object.keys(ledger.projects)).toEqual(["prj_cafe24"]);
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();

    // Next pass (policy removed): the stale intent is dropped, nothing is restored or archived.
    const fresh = new FileBackedProjectRegistry(join(dir, "projects.json"), createTestLogger());
    await fresh.initialize();
    const next = await reconcileHiddenEmptyProjects({
      paseoHome: dir,
      policyState: { status: "absent" },
      projectRegistry: fresh,
      workspaceRegistry: workspaces,
      now: () => clock,
      logger: createTestLogger(),
    });
    expect(next).toEqual({ hidden: [], restored: [] });
    const after = JSON.parse(await readFile(join(dir, "automation-hidden-projects.json"), "utf8"));
    expect(after.projects).toEqual({});
  });

  test("an invalid policy still restores a hidden project that has open work", async () => {
    await reconcile(policy([CAFE24]));
    await openWorkspace("wks_later");
    expect(await reconcile({ status: "invalid", error: "x" })).toEqual({
      hidden: [],
      restored: [CAFE24],
    });
  });

  test("the company project, the Slack intake and their parents can never be listed", () => {
    for (const root of [COMPANY, `${COMPANY}/hym-feedback`, HOME, "/Users/tester/ws"]) {
      expect(policy([root]).status).toBe("invalid");
    }
    expect(policy([`${COMPANY}/apps/office`]).status).toBe("enabled");
  });

  test("a project restored by the owner meanwhile is left alone", async () => {
    await reconcile(policy([CAFE24]));
    const project = (await projects.get("prj_cafe24"))!;
    await projects.upsert({ ...project, archivedAt: null });
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "wks_manual_open",
        projectId: "prj_cafe24",
        cwd: CAFE24,
        kind: "directory",
        displayName: "hdex-cafe24",
        createdAt: T0,
        updatedAt: T0,
      }),
    );

    expect(await reconcile(policy([CAFE24]))).toEqual({ hidden: [], restored: [] });
    expect((await projects.get("prj_cafe24"))?.archivedAt).toBeNull();
  });
});
