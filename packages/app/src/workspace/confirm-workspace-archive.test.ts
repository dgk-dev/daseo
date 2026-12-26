import { describe, expect, it, vi } from "vitest";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { confirmWorkspaceArchive } from "./confirm-workspace-archive";

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));

const unfinished = { workingAgents: 1, questions: 0, pendingWaits: 1, waitLabels: ["build"] };

function answering(answer: boolean) {
  return vi.fn(async (_input: ConfirmDialogInput) => answer);
}

describe("archiving a workspace", () => {
  it("does not ask when nothing is lost", async () => {
    const confirm = answering(false);
    const clean = { isDirty: false, aheadOfOrigin: 0 };
    for (const worktreeRisk of [null, clean]) {
      const question = { name: "Done", worktreeRisk, unfinished: null };
      expect(await confirmWorkspaceArchive(question, undefined, confirm)).toBe(true);
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks once for unfinished work and unsaved changes together", async () => {
    const confirm = answering(false);
    const worktreeRisk = { isDirty: true, aheadOfOrigin: 0 };
    const question = { name: "Busy", worktreeRisk, unfinished };
    expect(await confirmWorkspaceArchive(question, undefined, confirm)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      title: 'Archive "Busy"?',
      message: [
        "Uncommitted changes",
        "1 agent is still working and will be stopped.",
        "1 background wait will be stopped and will not wake its agent: build.",
      ].join("\n"),
      destructive: true,
    });
  });

  it("goes on when he agrees", async () => {
    const question = { name: "Busy", worktreeRisk: null, unfinished };
    expect(await confirmWorkspaceArchive(question, undefined, answering(true))).toBe(true);
  });
});
