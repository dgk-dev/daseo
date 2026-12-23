import { describe, expect, test } from "vitest";

import {
  appendLostBackgroundWaits,
  describeLostBackgroundWaits,
  restoreLostBackgroundWaits,
  type LostBackgroundWaits,
} from "./lost-background-waits.js";

const at = new Date("2026-12-23T01:00:00Z");

describe("lost background waits", () => {
  test("one entry per wait, also for those known only by the count", () => {
    expect(
      describeLostBackgroundWaits({ cause: "reload", at, waits: { pending: 2, labels: ["push"] } }),
    ).toEqual([
      { label: "push", at: at.getTime(), cause: "reload" },
      { label: "Background wait", at: at.getTime(), cause: "reload" },
    ]);
  });

  test("a later loss adds to the earlier one, newest first and bounded", () => {
    const first = describeLostBackgroundWaits({
      cause: "daemon_restart",
      at,
      waits: { pending: 1, labels: ["build"] },
    });
    const both = appendLostBackgroundWaits(first, {
      cause: "pi_exit",
      at,
      waits: { pending: 1, labels: ["deploy"] },
    });
    expect(both.map((entry) => entry.label)).toEqual(["deploy", "build"]);
    expect(
      appendLostBackgroundWaits(both, { cause: "pi_exit", at, waits: { pending: 50, labels: [] } }),
    ).toHaveLength(8);
  });

  test("the journal restores this restart's waits and those of notices still deferred", () => {
    const recorded: Array<[string, LostBackgroundWaits]> = [];
    restoreLostBackgroundWaits(
      {
        version: 1,
        writtenAt: at.toISOString(),
        agents: {
          a: { waits: { pending: 1, labels: ["build"] }, updatedAt: at.toISOString() },
          b: { running: true, updatedAt: at.toISOString() },
        },
        watchers: {},
        recoveredAt: {},
        deferredNotices: {
          c: {
            cause: "pi_exit",
            lostWaits: { pending: 1, labels: ["deploy"] },
            at: "2026-12-23T00:55:00.000Z",
            deferredAt: "2026-12-23T00:55:00.000Z",
          },
          d: {
            cause: "daemon_restart",
            turnInterrupted: true,
            at: at.toISOString(),
            deferredAt: at.toISOString(),
          },
        },
      },
      (agentId, lost) => recorded.push([agentId, lost]),
    );
    expect(recorded).toEqual([
      [
        "c",
        {
          cause: "pi_exit",
          at: new Date("2026-12-23T00:55:00Z"),
          waits: { pending: 1, labels: ["deploy"] },
        },
      ],
      ["a", { cause: "daemon_restart", at, waits: { pending: 1, labels: ["build"] } }],
    ]);
    restoreLostBackgroundWaits(null, () => {
      throw new Error("nothing to restore");
    });
  });
});
