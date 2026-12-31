import { expect, test } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { fetchAgentTimelineOnce, mayApplyTimelinePage } from "./fetch-agent-timeline-once";

type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;

test("concurrent identical timeline reads share one request", async () => {
  let resolvePage: (page: TimelinePage) => void = () => {};
  const page = new Promise<TimelinePage>((resolve) => {
    resolvePage = resolve;
  });
  const requests: Array<{ agentId: string; direction: string }> = [];
  const client = {
    fetchAgentTimeline: async (
      agentId: string,
      request: Parameters<DaemonClient["fetchAgentTimeline"]>[1],
    ) => {
      requests.push({ agentId, direction: request?.direction ?? "tail" });
      return page;
    },
  };
  const request = { direction: "tail" as const, limit: 100, projection: "projected" as const };

  const first = fetchAgentTimelineOnce(client, "agent", request);
  const second = fetchAgentTimelineOnce(client, "agent", request);
  resolvePage({ hasNewer: false } as TimelinePage);

  await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  expect(requests).toEqual([{ agentId: "agent", direction: "tail" }]);
});

function createClient() {
  const sent: Array<{ requestId?: string; answer(page: Partial<TimelinePage>): TimelinePage }> = [];
  return {
    sent,
    client: {
      fetchAgentTimeline: (
        _agentId: string,
        request: Parameters<DaemonClient["fetchAgentTimeline"]>[1],
      ) =>
        new Promise<TimelinePage>((resolve) => {
          sent.push({
            requestId: request?.requestId,
            answer: (fields) => {
              const page = { requestId: request?.requestId ?? "r", ...fields } as TimelinePage;
              resolve(page);
              return page;
            },
          });
        }),
    },
  };
}

const latestAfter = {
  direction: "after" as const,
  cursor: { epoch: "e", seq: 10 },
  limit: 40,
  projection: "projected" as const,
  overflow: "tail" as const,
};

test("the oldest missing page of an older daemon is dropped before it is drawn", async () => {
  const { client, sent } = createClient();
  const oldDaemon = fetchAgentTimelineOnce(client, "agent", latestAfter);
  const page = sent[0].answer({ direction: "after", hasNewer: true, reset: false, error: null });
  expect(mayApplyTimelinePage(client, page)).toBe(false);
  await expect(oldDaemon).resolves.toBe(page);

  void fetchAgentTimelineOnce(client, "agent", latestAfter);
  const tail = sent[1].answer({ direction: "after", hasNewer: false, reset: true, error: null });
  expect(mayApplyTimelinePage(client, tail)).toBe(true);
});

test("a paged gap recovery applies every page", () => {
  const { client, sent } = createClient();
  const { overflow: _overflow, ...gap } = latestAfter;
  void fetchAgentTimelineOnce(client, "agent", gap);
  const page = sent[0].answer({ direction: "after", hasNewer: true, reset: false, error: null });
  expect(mayApplyTimelinePage(client, page)).toBe(true);
});

test("a page whose requester was overtaken is dropped", () => {
  const { client, sent } = createClient();
  let current = true;
  void fetchAgentTimelineOnce(client, "agent", { direction: "tail" }, { mayApply: () => current });
  const page = sent[0].answer({ direction: "tail", hasNewer: false });
  expect(mayApplyTimelinePage(client, page)).toBe(true);
  current = false;
  expect(mayApplyTimelinePage(client, page)).toBe(false);
});
