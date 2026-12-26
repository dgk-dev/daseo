import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { requestListArchive } from "./agent-list-archive";

const SERVER_ID = "server-1";
const labels = { confirmLabel: "Archive", cancelLabel: "Cancel" };

function seed(agents: Array<Partial<Agent> & Pick<Agent, "id">>, client: unknown = {}): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client as DaemonClient);
  store.setAgents(
    SERVER_ID,
    new Map(agents.map((agent) => [agent.id, { status: "idle", labels: {}, ...agent } as Agent])),
  );
}

async function longPress(status: string, answer = false) {
  const confirm = vi.fn(async (_input: ConfirmDialogInput) => answer);
  const showSheet = vi.fn();
  const archive = vi.fn();
  const agent = { serverId: SERVER_ID, id: "agent", status };
  await requestListArchive(agent, { ...labels, confirm, showSheet, archive });
  return {
    question: confirm.mock.calls[0]?.[0],
    sheets: showSheet.mock.calls.length,
    archived: archive.mock.calls.length,
  };
}

afterEach(() => useSessionStore.getState().clearSession(SERVER_ID));

describe("a long press in the agent list", () => {
  it("archives a finished agent right away", async () => {
    seed([{ id: "agent" }]);
    expect(await longPress("idle")).toEqual({ question: undefined, sheets: 0, archived: 1 });
  });

  it.each<[string, Array<Partial<Agent> & Pick<Agent, "id">>, string]>([
    ["waits", [{ id: "agent", backgroundWaits: { pending: 1, labels: ["build"] } }], "build"],
    ["asks", [{ id: "agent", attentionReason: "permission" }], "question"],
    [
      "has a working subagent",
      [{ id: "agent" }, { id: "child", parentAgentId: "agent", status: "running" }],
      "1 working subagent",
    ],
  ])("asks before archiving an idle agent that %s", async (_name, agents, lost) => {
    seed(agents);
    const refused = await longPress("idle", false);
    expect(refused.question?.title).toBe("Archive unfinished agent?");
    expect(refused.question?.message).toMatch(
      /^This agent is not finished\. Archiving it will end what it still has going\. /,
    );
    expect(refused.question?.message).toContain(lost);
    expect(refused.question?.message).not.toMatch(/tab/i);
    expect(refused.archived).toBe(0);
    expect((await longPress("idle", true)).archived).toBe(1);
  });

  it("keeps the sheet for a running agent, also with waits, and for an offline host", async () => {
    const backgroundWaits = { pending: 1, labels: ["build"] };
    seed([{ id: "agent", status: "running", backgroundWaits }]);
    // The row can be older than the store.
    for (const status of ["running", "idle"]) {
      expect(await longPress(status)).toEqual({ question: undefined, sheets: 1, archived: 0 });
    }
    useSessionStore.getState().clearSession(SERVER_ID);
    expect(await longPress("idle")).toEqual({ question: undefined, sheets: 1, archived: 0 });
  });
});
