import { describe, expect, it } from "vitest";
import pino from "pino";
import { ScheduleSession } from "./schedule-session.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { findByType } from "../../test-utils/session-stubs.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import type { ScheduleService } from "../../schedule/service.js";

function makeSession(schedule: { [K in keyof ScheduleService]?: unknown }) {
  const emitted: SessionOutboundMessage[] = [];
  const session = new ScheduleSession({
    host: { emit: (message) => emitted.push(message) },
    scheduleService: createStub<ScheduleService>(schedule),
    logger: pino({ level: "silent" }),
  });
  return { session, emitted };
}

describe("ScheduleSession", () => {
  it("schedule/create returns a summary with the runs stripped", async () => {
    const stored = {
      id: "s1",
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "a" },
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [
        {
          id: "run-1",
          scheduledFor: "2026-01-01T00:00:00.000Z",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: null,
          status: "running" as const,
          agentId: null,
          output: null,
          error: null,
        },
      ],
    };
    const { session, emitted } = makeSession({ create: async () => stored });

    await session.handleScheduleCreateRequest({
      type: "schedule/create",
      requestId: "sc1",
      prompt: "p",
      cadence: { type: "every", everyMs: 1000 },
      target: { type: "agent", agentId: "a" },
    });

    const response = findByType(emitted, "schedule/create/response");
    expect(response?.payload.schedule).toBeDefined();
    expect(response?.payload.schedule).not.toHaveProperty("runs");
    expect(response?.payload.schedule.id).toBe("s1");
  });

  it("the listed summary says whether the latest ended run failed (delta 194)", async () => {
    const at = (minute: number) => `2026-01-01T00:0${minute}:00.000Z`;
    const run = (minute: number, overrides: Partial<ScheduleRun>): ScheduleRun => ({
      id: `run-${minute}`,
      scheduledFor: at(minute),
      startedAt: at(minute),
      endedAt: at(minute),
      status: "succeeded",
      agentId: null,
      output: null,
      error: null,
      ...overrides,
    });
    const cases: Record<string, ScheduleRun[]> = {
      failed: [run(1, {}), run(2, { status: "failed", error: "down" })],
      succeeded: [run(1, { status: "failed", error: "down" }), run(2, {})],
      never: [],
      // Waiting for the second attempt: the first failure is recorded, the run is not over.
      waiting: [run(1, { status: "running", error: "down" })],
      runningAgain: [run(1, {}), run(2, { status: "running", endedAt: null })],
    };
    const schedules = Object.entries(cases).map(([id, runs]) => ({
      id,
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "a" },
      status: "active" as const,
      createdAt: at(0),
      updatedAt: at(0),
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs,
    }));
    const { session, emitted } = makeSession({ list: async () => schedules });

    await session.handleScheduleListRequest({ type: "schedule/list", requestId: "sl1" });

    const listed = findByType(emitted, "schedule/list/response")?.payload.schedules ?? [];
    expect(Object.fromEntries(listed.map((entry) => [entry.id, entry.lastRunFailed]))).toEqual({
      failed: true,
      succeeded: false,
      never: false,
      waiting: false,
      runningAgain: false,
    });
  });

  it("schedule/create remaps a self target to an agent target before creating", async () => {
    let received: Parameters<ScheduleService["create"]>[0] | undefined;
    const stored = {
      id: "s2",
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "agent-9" },
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    };
    const { session, emitted } = makeSession({
      create: async (input: Parameters<ScheduleService["create"]>[0]) => {
        received = input;
        return stored;
      },
    });

    await session.handleScheduleCreateRequest({
      type: "schedule/create",
      requestId: "sc2",
      prompt: "p",
      cadence: { type: "every", everyMs: 1000 },
      target: { type: "self", agentId: "agent-9" },
    });

    expect(received?.target).toEqual({ type: "agent", agentId: "agent-9" });
    expect(findByType(emitted, "schedule/create/response")?.payload.error).toBeNull();
  });
});
