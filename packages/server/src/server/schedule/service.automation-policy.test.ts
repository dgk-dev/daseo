import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { createAgentCommand } from "../agent/create-agent/create.js";
import type { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createWorkspaceProvisioningService } from "../session/workspace-provisioning/workspace-provisioning-service.js";
import { createNoopWorkspaceGitService } from "../test-utils/workspace-git-service-stub.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "../workspace-registry.js";
import { promptSha256 } from "../automation-policy.js";
import { SECOND_ATTEMPT_DELAY_MS, ScheduleService, type ScheduleUserNotice } from "./service.js";
import { ScheduleStore } from "./store.js";

// Delta 169: automation-policy.json routing, quiet checks and failure notices.

const UNATTENDED: Pick<ProviderSnapshotManager, "resolveCreateConfig"> = {
  async resolveCreateConfig(input) {
    return { modeId: input.requestedMode, featureValues: input.featureValues };
  },
};

interface Harness {
  service: ScheduleService;
  manager: AgentManager;
  projectRegistry: FileBackedProjectRegistry;
  workspaceRegistry: FileBackedWorkspaceRegistry;
  notices: ScheduleUserNotice[];
  archivedWorkspaceIds: string[];
}

describe("ScheduleService with automation-policy.json (delta 169)", () => {
  let tempDir: string;
  let paseoHome: string;
  let home: string;
  let company: string;
  let cafe24: string;
  let office: string;
  let piLocal: string;
  let agentStorage: AgentStorage;
  let now: Date;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "schedule-automation-policy-"));
    paseoHome = join(tempDir, "paseo-home");
    home = join(tempDir, "home");
    company = join(home, "ws", "hym");
    cafe24 = join(home, "ws", "hdex-cafe24");
    office = join(company, "apps", "office");
    piLocal = join(home, "ws", "pi-local");
    for (const dir of [paseoHome, office, cafe24, piLocal, join(paseoHome, "agents")]) {
      await mkdir(dir, { recursive: true });
    }
    agentStorage = new AgentStorage(join(paseoHome, "agents"), createTestLogger());
    await agentStorage.initialize();
    now = new Date("2026-01-01T00:00:00.000Z");
  });

  afterEach(async () => {
    await agentStorage.flush();
    await rm(tempDir, { recursive: true, force: true });
  });

  async function writePolicy(extra: Record<string, unknown> = {}, policyHome = home) {
    await writeFile(
      join(paseoHome, "automation-policy.json"),
      JSON.stringify({
        version: 1,
        home: policyHome,
        company,
        companyRoots: [cafe24],
        ...extra,
      }),
    );
  }

  async function writeQuietCheck(script: string): Promise<string> {
    const scriptPath = join(tempDir, "check.mjs");
    await writeFile(scriptPath, script);
    return scriptPath;
  }

  async function createHarness(options?: {
    quietScript?: string;
    createAgentFails?: boolean;
    beforeCreateAgent?: () => Promise<void>;
  }): Promise<Harness> {
    const archivedWorkspaceIds: string[] = [];
    const projectRegistry = new FileBackedProjectRegistry(
      join(paseoHome, "projects", "projects.json"),
      createTestLogger(),
    );
    const workspaceRegistry = new FileBackedWorkspaceRegistry(
      join(paseoHome, "projects", "workspaces.json"),
      createTestLogger(),
    );
    await projectRegistry.initialize();
    await workspaceRegistry.initialize();
    const provisioning = createWorkspaceProvisioningService({
      unarchiveWorkspaceAgents: async () => {},
      projectRegistry,
      workspaceRegistry,
      workspaceGitService: createNoopWorkspaceGitService(),
      logger: createTestLogger(),
    });
    const manager = new AgentManager({
      logger: createTestLogger(),
      clients: createTestAgentClients(),
      registry: agentStorage,
    });
    const notices: ScheduleUserNotice[] = [];
    const scriptPath = options?.quietScript ? await writeQuietCheck(options.quietScript) : null;
    const quietCheckCommand = scriptPath
      ? { executable: process.execPath, scriptPath, timeoutMs: 5_000 }
      : { executable: join(tempDir, "missing-node"), scriptPath: "none", timeoutMs: 1_000 };
    const service = new ScheduleService({
      resolveProviderModel: async (value) => value,
      paseoHome,
      homeDir: home,
      logger: createTestLogger(),
      agentManager: manager,
      agentStorage,
      createAgent: options?.createAgentFails
        ? async () => {
            await options.beforeCreateAgent?.();
            throw new Error("provider misconfigured");
          }
        : (input) =>
            createAgentCommand(
              {
                agentManager: manager,
                agentStorage,
                logger: createTestLogger(),
                providerSnapshotManager: UNATTENDED as ProviderSnapshotManager,
              },
              input,
            ),
      createDirectoryWorkspace: async (input) =>
        provisioning.createWorkspaceForDirectory(input.cwd, input.firstAgentContext.prompt),
      createPaseoWorktreeWorkspace: async () => {
        throw new Error("worktree not used here");
      },
      archiveWorkspace: async (workspaceId) => {
        archivedWorkspaceIds.push(workspaceId);
        await workspaceRegistry.archive(workspaceId, new Date().toISOString());
      },
      now: () => now,
      quietCheckCommand,
      notifyUser: async (notice) => {
        notices.push(notice);
      },
    });
    return { service, manager, projectRegistry, workspaceRegistry, notices, archivedWorkspaceIds };
  }

  async function createSchedule(
    service: ScheduleService,
    input: {
      prompt: string;
      cwd: string;
      isolation?: "local" | "worktree";
      archiveOnFinish?: boolean;
    },
  ) {
    return service.create({
      prompt: input.prompt,
      cadence: { type: "every", everyMs: 60_000 },
      target: {
        type: "new-agent",
        config: {
          provider: "claude",
          model: "test-model",
          cwd: input.cwd,
          isolation: input.isolation ?? "local",
          ...(input.archiveOnFinish === undefined
            ? {}
            : { archiveOnFinish: input.archiveOnFinish }),
        },
      },
      runOnCreate: false,
    });
  }

  async function workspaceCwds(harness: Harness): Promise<string[]> {
    return (await harness.workspaceRegistry.list()).map((workspace) => workspace.cwd);
  }

  async function activeProjectRoots(registry: FileBackedProjectRegistry): Promise<string[]> {
    return (await registry.list())
      .filter((project) => !project.archivedAt)
      .map((project) => project.rootPath)
      .sort();
  }

  test("without a policy file a run keeps the legacy placement in its own folder", async () => {
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, { prompt: "legacy", cwd: cafe24 });
    const runPrompt = vi.spyOn(harness.manager, "runAgent");

    const result = await harness.service.runOnce(schedule.id);

    expect(result.runs[0]).toMatchObject({ status: "succeeded" });
    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([cafe24]);
    expect(runPrompt.mock.calls[0]?.[1]).toBe("legacy");
    expect(harness.notices).toEqual([]);
  });

  test("a policy for another home changes nothing", async () => {
    await writePolicy({}, join(tempDir, "someone-else"));
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, { prompt: "legacy", cwd: cafe24 });

    await harness.service.runOnce(schedule.id);

    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([cafe24]);
  });

  test("company folders land in the company workspace and the agent keeps the original cwd", async () => {
    await writePolicy();
    const harness = await createHarness();
    const fromCafe24 = await createSchedule(harness.service, { prompt: "cafe24", cwd: cafe24 });
    const fromOffice = await createSchedule(harness.service, { prompt: "office", cwd: office });
    const runPrompt = vi.spyOn(harness.manager, "runAgent");

    const first = await harness.service.runOnce(fromCafe24.id);
    const second = await harness.service.runOnce(fromOffice.id);

    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([company]);
    const workspaces = await harness.workspaceRegistry.list();
    expect(workspaces.map((workspace) => workspace.cwd)).toEqual([company, company]);
    const firstAgent = await agentStorage.get(first.runs[0]!.agentId!);
    const secondAgent = await agentStorage.get(second.runs[0]!.agentId!);
    expect(firstAgent).toMatchObject({ cwd: cafe24, workspaceId: workspaces[0]!.workspaceId });
    expect(secondAgent).toMatchObject({ cwd: office, workspaceId: workspaces[1]!.workspaceId });
    const prompt = String(runPrompt.mock.calls[0]?.[1]);
    expect(prompt.startsWith("cafe24\n\n[Daseo scheduled run]")).toBe(true);
    expect(prompt).toContain(`Working directory: ${cafe24}.`);
    expect(prompt).toContain("Previous run: none.");
    // The stored schedule, its cadence and its cwd are not rewritten.
    const stored = await harness.service.inspect(fromCafe24.id);
    expect(stored.prompt).toBe("cafe24");
    expect(stored.target).toEqual(fromCafe24.target);
    expect(stored.cadence).toEqual(fromCafe24.cadence);
  });

  test("personal and tool folders land at home; an override and the first line choose the company", async () => {
    await writePolicy();
    const harness = await createHarness();
    const personal = await createSchedule(harness.service, { prompt: "tools", cwd: piLocal });
    await harness.service.runOnce(personal.id);
    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([home]);

    const directive = await createSchedule(harness.service, {
      prompt: "Daseo landing: hym\ncompany task from home",
      cwd: home,
    });
    const overridden = await createSchedule(harness.service, { prompt: "override", cwd: home });
    await writePolicy({ landingByScheduleId: { [overridden.id]: "hym" } });
    await harness.service.runOnce(directive.id);
    await harness.service.runOnce(overridden.id);

    const workspaces = await harness.workspaceRegistry.list();
    expect(workspaces.map((workspace) => workspace.cwd)).toEqual([home, company, company]);
    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([home, company].sort());
  });

  test("a paused and resumed schedule keeps its identity and lands by the policy", async () => {
    await writePolicy();
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, { prompt: "paused", cwd: cafe24 });
    await harness.service.pause(schedule.id);
    const resumed = await harness.service.resume(schedule.id);
    expect(resumed.id).toBe(schedule.id);
    now = new Date(resumed.nextRunAt!);

    await harness.service.tick();

    const inspected = await harness.service.inspect(schedule.id);
    expect(inspected.runs).toHaveLength(1);
    expect(inspected.target).toEqual(schedule.target);
    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([company]);
  });

  test("worktree schedules keep their own placement", async () => {
    await writePolicy();
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, {
      prompt: "isolated",
      cwd: cafe24,
      isolation: "worktree",
    });

    const result = await harness.service.runOnce(schedule.id);

    expect(result.runs[0]?.error).toBe("worktree not used here");
    expect(await harness.projectRegistry.list()).toEqual([]);
  });

  test("a malformed landing line is refused on create and update", async () => {
    const harness = await createHarness();
    await expect(
      createSchedule(harness.service, { prompt: "Daseo landing: automations\nx", cwd: home }),
    ).rejects.toThrow(/Invalid landing/);
    const schedule = await createSchedule(harness.service, { prompt: "fine", cwd: home });
    await expect(
      harness.service.update({ id: schedule.id, prompt: "Daseo landing: Hym\nx" }),
    ).rejects.toThrow(/Invalid landing/);
  });

  test("the MCP createOrReplace path refuses a malformed line and keeps one identity", async () => {
    const harness = await createHarness();
    const input = {
      name: "daily",
      prompt: "Daseo landing: hym\ncheck",
      cadence: { type: "every" as const, everyMs: 60_000 },
      target: { type: "new-agent" as const, config: { provider: "claude", cwd: home } },
      runOnCreate: false,
    };
    await expect(
      harness.service.createOrReplace({ ...input, prompt: "Daseo landing: work\ncheck" }),
    ).rejects.toThrow(/Invalid landing/);
    const first = await harness.service.createOrReplace(input);
    const second = await harness.service.createOrReplace(input);
    expect(second.id).toBe(first.id);
    expect(await harness.service.list()).toHaveLength(1);
  });

  test("an invalid policy runs the legacy way and tells the owner once", async () => {
    await writeFile(join(paseoHome, "automation-policy.json"), "{ broken");
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, { prompt: "legacy", cwd: cafe24 });

    await harness.service.runOnce(schedule.id);
    await harness.service.runOnce(schedule.id);

    expect(await activeProjectRoots(harness.projectRegistry)).toEqual([cafe24]);
    expect(harness.notices).toHaveLength(1);
    expect(harness.notices[0]?.title).toBe("Daseo automation policy is invalid");
  });

  describe("quiet checks", () => {
    const quietOutput = (outcome: string, extra = "") =>
      `const [id, sha] = process.argv.slice(2);
       ${extra}
       process.stdout.write(JSON.stringify({ version: 1, scheduleId: id, promptSha256: sha,
         outcome: ${JSON.stringify(outcome)}, summary: "기준 09:00, 대기 0건" }));`;

    async function enrolledSchedule(
      harness: Harness,
      prompt = "photo check",
      archiveOnFinish?: boolean,
    ) {
      const schedule = await createSchedule(harness.service, {
        prompt,
        cwd: company,
        archiveOnFinish,
      });
      await writePolicy({ quietChecks: { [schedule.id]: promptSha256(prompt) } });
      return schedule;
    }

    test("a proven normal finishes with no workspace, no agent and no notice", async () => {
      const harness = await createHarness({ quietScript: quietOutput("normal") });
      const schedule = await enrolledSchedule(harness);

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs[0]).toMatchObject({
        status: "succeeded",
        agentId: null,
        output: "[Quiet check: normal] 기준 09:00, 대기 0건",
      });
      expect(result.runs[0]?.workspaceId ?? null).toBeNull();
      expect(await harness.workspaceRegistry.list()).toEqual([]);
      expect(await harness.projectRegistry.list()).toEqual([]);
      expect(harness.notices).toEqual([]);
      // The record stays after the schedule store is re-read from disk.
      const reread = await new ScheduleStore(join(paseoHome, "schedules"), createTestLogger()).get(
        schedule.id,
      );
      expect(reread?.runs[0]?.output).toBe("[Quiet check: normal] 기준 09:00, 대기 0건");
    });

    test("action launches one visible task told why", async () => {
      const harness = await createHarness({ quietScript: quietOutput("action") });
      const schedule = await enrolledSchedule(harness);
      const runPrompt = vi.spyOn(harness.manager, "runAgent");

      const result = await harness.service.runOnce(schedule.id);

      expect(runPrompt).toHaveBeenCalledTimes(1);
      const prompt = String(runPrompt.mock.calls[0]?.[1]);
      expect(prompt).toContain("The quiet check reported that action is needed.");
      expect(prompt).toContain(`inspect_schedule ${schedule.id}`);
      // The check's summary is data and is not copied into the agent's prompt.
      expect(prompt).not.toContain("대기 0건");
      expect(result.runs[0]?.agentId).toMatch(/^[0-9a-f-]{36}$/);
      expect(result.runs[0]?.output?.startsWith("[Quiet check: action]")).toBe(true);
      expect(await workspaceCwds(harness)).toEqual([company]);
    });

    test.each([
      ["bad output", `process.stdout.write("all normal");`, "output is not JSON"],
      ["exit error", `process.exit(3);`, "exit code 3"],
      [
        "wrong hash",
        `process.stdout.write(JSON.stringify({ version: 1, scheduleId: process.argv[2],
          promptSha256: "0".repeat(64), outcome: "normal", summary: "ok" }));`,
        "output is for another prompt",
      ],
    ])("%s launches the full task once and marks the check failed", async (_name, script, why) => {
      const harness = await createHarness({ quietScript: script });
      const schedule = await enrolledSchedule(harness);
      const runPrompt = vi.spyOn(harness.manager, "runAgent");

      const result = await harness.service.runOnce(schedule.id);

      expect(runPrompt).toHaveBeenCalledTimes(1);
      expect(result.runs).toHaveLength(1);
      expect(result.runs[0]?.output).toContain(
        `[Quiet check failed: ${why}; ran the full task instead]`,
      );
    });

    test("a missing check program launches the full task", async () => {
      const harness = await createHarness();
      const schedule = await enrolledSchedule(harness);

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs[0]?.agentId).not.toBeNull();
      expect(result.runs[0]?.output).toContain("[Quiet check failed: could not start:");
    });

    test("an edited prompt is stale and never runs the check", async () => {
      const marker = join(tempDir, "ran");
      const harness = await createHarness({
        quietScript: quietOutput(
          "normal",
          `(await import("node:fs")).writeFileSync(${JSON.stringify(marker)}, "x");`,
        ),
      });
      const schedule = await enrolledSchedule(harness);
      await harness.service.update({ id: schedule.id, prompt: "photo check, edited" });

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs[0]?.output).toContain(
        "[Quiet check failed: the schedule prompt changed after it was enrolled",
      );
      expect(result.runs[0]?.agentId).not.toBeNull();
      await expect(stat(marker)).rejects.toThrow();
    });

    test("a schedule that is not enrolled never runs the check", async () => {
      const harness = await createHarness({ quietScript: `process.exit(9);` });
      const schedule = await createSchedule(harness.service, { prompt: "other", cwd: company });
      await writePolicy({ quietChecks: { someoneelse: promptSha256("other") } });

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs[0]?.output ?? "").not.toContain("Quiet check");
      expect(result.runs[0]?.agentId).not.toBeNull();
    });

    test("when the task cannot launch the failure is recorded and told once", async () => {
      const harness = await createHarness({
        quietScript: quietOutput("action"),
        createAgentFails: true,
      });
      const schedule = await enrolledSchedule(harness);

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs).toHaveLength(1);
      expect(result.runs[0]).toMatchObject({ status: "failed", agentId: null });
      expect(result.runs[0]?.error).toBe(
        "[Quiet check: action] 기준 09:00, 대기 0건 provider misconfigured",
      );
      expect(harness.notices).toHaveLength(1);
      expect(harness.notices[0]).toMatchObject({ title: "Scheduled run failed" });
      expect(harness.notices[0]?.body).toBe(
        `Schedule ${schedule.id}: the task could not start. Details are in the schedule history.`,
      );
    });

    test("a scheduled launch failure is told after the second attempt, not after the first (delta 194)", async () => {
      const harness = await createHarness({
        quietScript: quietOutput("action"),
        createAgentFails: true,
      });
      const schedule = await enrolledSchedule(harness);
      now = new Date(schedule.nextRunAt!);
      await harness.service.tick();
      expect(harness.notices).toEqual([]);

      now = new Date(now.getTime() + SECOND_ATTEMPT_DELAY_MS);
      await harness.service.tick();
      expect(harness.notices).toHaveLength(1);
      expect((await harness.service.inspect(schedule.id)).runs[0]?.error).toContain(
        "(tried twice)",
      );
    });

    test("the reason is on the run before the task launches", async () => {
      let seen: string | null | undefined;
      const harness = await createHarness({
        quietScript: quietOutput("action"),
        createAgentFails: true,
        beforeCreateAgent: async () => {
          const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
          const schedules = await store.list();
          seen = schedules[0]?.runs[0]?.output;
        },
      });
      await enrolledSchedule(harness);
      await harness.service.runOnce((await harness.service.list())[0]!.id);
      expect(seen).toBe("[Quiet check: action] 기준 09:00, 대기 0건");
    });

    test("archiveOnFinish never hides the session an action launched", async () => {
      const harness = await createHarness({ quietScript: quietOutput("action") });
      const schedule = await enrolledSchedule(harness, "photo check", true);

      const result = await harness.service.runOnce(schedule.id);

      expect(result.runs[0]?.agentId).not.toBeNull();
      expect(harness.archivedWorkspaceIds).toEqual([]);
      expect((await agentStorage.get(result.runs[0]!.agentId!))?.archivedAt ?? null).toBeNull();
    });

    test("archiveOnFinish still archives a schedule that is not enrolled", async () => {
      await writePolicy();
      const harness = await createHarness();
      const schedule = await createSchedule(harness.service, {
        prompt: "plain",
        cwd: company,
        archiveOnFinish: true,
      });

      await harness.service.runOnce(schedule.id);

      expect(harness.archivedWorkspaceIds).toHaveLength(1);
    });
  });

  test("a missing working directory stops the schedule and tells the owner", async () => {
    await writePolicy();
    const harness = await createHarness();
    const schedule = await createSchedule(harness.service, {
      prompt: "gone",
      cwd: join(home, "ws", "removed"),
    });

    const result = await harness.service.runOnce(schedule.id);

    expect(result.status).toBe("completed");
    expect(harness.notices[0]?.body).toBe(
      `Schedule ${schedule.id}: its working directory is gone, so the schedule stopped. Details are in the schedule history.`,
    );
    expect(await harness.projectRegistry.list()).toEqual([]);
  });

  test("runs interrupted by a restart and skipped slots are told once after recovery", async () => {
    await writePolicy();
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    await store.create({
      name: "md photo",
      prompt: "interrupted",
      cadence: { type: "every", everyMs: 60_000 },
      target: { type: "new-agent", config: { provider: "claude", cwd: company } },
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: "2026-01-01T00:00:00.000Z",
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [
        {
          id: "run-1",
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: "00000000-0000-4000-8000-000000000001",
          output: null,
          error: null,
        },
      ],
    });
    now = new Date("2026-01-01T00:02:30.000Z");
    const harness = await createHarness();

    await harness.service.start();
    await harness.service.stop();

    expect(harness.notices).toHaveLength(1);
    expect(harness.notices[0]?.body).toContain("1 run(s) interrupted, 3 due run(s) skipped");
    expect(harness.notices[0]?.body).not.toContain("md photo");
  });

  test("restart recovery keeps an enrolled check's interrupted session despite archiveOnFinish", async () => {
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    const created = await store.create({
      name: null,
      prompt: "photo check",
      cadence: { type: "every", everyMs: 60_000 },
      target: {
        type: "new-agent",
        config: { provider: "claude", cwd: company, archiveOnFinish: true },
      },
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: "2026-01-01T00:01:00.000Z",
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [
        {
          id: "run-1",
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: "00000000-0000-4000-8000-000000000001",
          workspaceId: "wks_visible",
          output: "[Quiet check: action] summary",
          error: null,
        },
      ],
    });
    await writePolicy({ quietChecks: { [created.id]: promptSha256("photo check") } });
    const harness = await createHarness();

    await harness.service.start();
    await harness.service.stop();

    expect(harness.archivedWorkspaceIds).toEqual([]);
    const inspected = await harness.service.inspect(created.id);
    expect(inspected.runs[0]).toMatchObject({
      status: "failed",
      output: "[Quiet check: action] summary",
    });
  });

  test("restart recovery says nothing without a policy (legacy)", async () => {
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    await store.create({
      name: null,
      prompt: "interrupted",
      cadence: { type: "every", everyMs: 60_000 },
      target: { type: "new-agent", config: { provider: "claude", cwd: company } },
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: "2026-01-01T00:00:00.000Z",
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    });
    now = new Date("2026-01-01T00:02:30.000Z");
    const harness = await createHarness();

    await harness.service.start();
    await harness.service.stop();

    expect(harness.notices).toEqual([]);
  });
});
