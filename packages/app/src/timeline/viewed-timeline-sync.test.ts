import { describe, expect, test, vi } from "vitest";
import { BACKGROUND_FILL_DELAY_MS, type BackgroundFillChat } from "./background-timeline-fill";
import type { ProjectedTimelineForwardFetchPlan } from "./timeline-sync-plan";
import {
  createViewedTimelineSync,
  VIEWED_TIMELINE_HOT_AGENT_LIMIT,
  type ViewedTimelineSync,
  type ViewedTimelineSyncTraceEvent,
} from "./viewed-timeline-sync";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface MembershipRequest {
  agentIds: string[];
  succeed(): void;
  fail(message: string): void;
}

interface TimelineFetch {
  agentId: string;
  request: ProjectedTimelineForwardFetchPlan;
  mayApply(): boolean;
  respond(input: { hasNewer: boolean; seq?: number }): void;
  fail(message: string): void;
}

// Fails at once instead of at the test timeout when the sync never issues the request.
async function soon<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`expected ${what}`)), 50);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Lets every settled promise chain run; no timer of the sync is due before that. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class TimelineWorld {
  readonly errors: string[] = [];
  readonly traces: ViewedTimelineSyncTraceEvent[] = [];
  readonly cursors = new Map<string, { epoch: string; endSeq: number }>();
  readonly sent: string[] = [];
  fillableChats: BackgroundFillChat[] = [];
  readonly sync: ViewedTimelineSync;

  constructor(options: { initialConnected?: boolean; initialConnectionEpoch?: number } = {}) {
    this.sync = createViewedTimelineSync({
      initialDeliveryMode: "selective",
      initialConnected: options.initialConnected ?? false,
      initialConnectionEpoch: options.initialConnectionEpoch,
      setSubscription: async (agentIds) => {
        const result = deferred<void>();
        this.sent.push(`subscription:${agentIds.join(",")}`);
        this.memberships.push({
          agentIds,
          succeed: () => result.resolve(),
          fail: (message) => result.reject(new Error(message)),
        });
        this.releaseMembershipWaiter();
        return result.promise;
      },
      readCursor: (agentId) => this.cursors.get(agentId),
      listFillableChats: () => this.fillableChats,
      fetchPage: async (agentId, request, pageOptions) => {
        this.sent.push(`page:${agentId}`);
        const result = deferred<{
          hasNewer: boolean;
          endCursor: { epoch: string; seq: number } | null;
        }>();
        this.fetches.push({
          agentId,
          request,
          mayApply: pageOptions?.mayApply ?? (() => true),
          respond: ({ hasNewer, seq = 1 }) =>
            result.resolve({
              hasNewer,
              endCursor: { epoch: `epoch-${agentId}`, seq },
            }),
          fail: (message) => result.reject(new Error(message)),
        });
        this.releaseFetchWaiters();
        return result.promise;
      },
      fetchLatestTail: (agentId) =>
        this.fetchTimeline(agentId, {
          direction: "tail",
          limit: 40,
          projection: "projected",
        }),
      reportError: (error) => {
        this.errors.push(error instanceof Error ? error.message : String(error));
        const waiter = this.errorWaiters.shift();
        if (waiter) waiter(this.errors.at(-1) ?? "");
      },
      schedule: (task, delayMs) => {
        const scheduled = { task, delayMs };
        this.scheduled.push(scheduled);
        const waiterIndex = this.retryWaiters.findIndex((waiter) => waiter.delayMs === delayMs);
        if (waiterIndex >= 0) {
          const [waiter] = this.retryWaiters.splice(waiterIndex, 1);
          this.scheduled.splice(this.scheduled.indexOf(scheduled), 1);
          waiter.resolve(task);
        }
        return () => {
          const index = this.scheduled.indexOf(scheduled);
          if (index >= 0) this.scheduled.splice(index, 1);
        };
      },
      trace: (event) => this.traces.push(event),
    });
  }

  private readonly memberships: MembershipRequest[] = [];
  private readonly membershipWaiters: Array<(request: MembershipRequest) => void> = [];
  private readonly fetches: TimelineFetch[] = [];
  private readonly fetchWaiters: Array<{
    agentId: string;
    resolve(fetch: TimelineFetch): void;
  }> = [];
  private readonly errorWaiters: Array<(message: string) => void> = [];
  private readonly scheduled: Array<{ task: () => void; delayMs: number }> = [];
  private readonly retryWaiters: Array<{
    delayMs: number;
    resolve(retry: () => void): void;
  }> = [];

  private fetchTimeline(
    agentId: string,
    request: ProjectedTimelineForwardFetchPlan,
  ): Promise<{ hasNewer: boolean; endCursor: { epoch: string; seq: number } | null }> {
    const result = deferred<{
      hasNewer: boolean;
      endCursor: { epoch: string; seq: number } | null;
    }>();
    this.fetches.push({
      agentId,
      request,
      mayApply: () => true,
      respond: ({ hasNewer, seq = 1 }) =>
        result.resolve({ hasNewer, endCursor: { epoch: `epoch-${agentId}`, seq } }),
      fail: (message) => result.reject(new Error(message)),
    });
    this.releaseFetchWaiters();
    return result.promise;
  }

  nextMembership(): Promise<MembershipRequest> {
    const request = this.memberships.shift();
    if (request) return Promise.resolve(request);
    return new Promise((resolve) => this.membershipWaiters.push(resolve));
  }

  nextFetch(agentId: string): Promise<TimelineFetch> {
    const index = this.fetches.findIndex((fetch) => fetch.agentId === agentId);
    if (index >= 0) return Promise.resolve(this.fetches.splice(index, 1)[0]);
    return new Promise((resolve) => this.fetchWaiters.push({ agentId, resolve }));
  }

  takeAnyFetch(): TimelineFetch | undefined {
    return this.fetches.shift();
  }

  takePendingMembership(): MembershipRequest {
    const request = this.memberships.shift();
    if (!request) throw new Error("expected a pending timeline subscription request");
    return request;
  }

  expectNoPendingMembership(): void {
    expect(this.memberships).toEqual([]);
  }

  expectNoPendingFetch(): void {
    expect(this.fetches).toEqual([]);
  }

  nextError(): Promise<string> {
    const message = this.errors.at(-1);
    if (message) return Promise.resolve(message);
    return new Promise((resolve) => this.errorWaiters.push(resolve));
  }

  nextRetry(delayMs = 1_000): Promise<() => void> {
    const index = this.scheduled.findIndex((entry) => entry.delayMs === delayMs);
    if (index >= 0) return Promise.resolve(this.scheduled.splice(index, 1)[0].task);
    return new Promise((resolve) => this.retryWaiters.push({ delayMs, resolve }));
  }

  elapse(elapsedMs: number): void {
    const due = this.scheduled.filter((entry) => entry.delayMs <= elapsedMs);
    this.scheduled.splice(
      0,
      this.scheduled.length,
      ...this.scheduled.filter((entry) => entry.delayMs > elapsedMs),
    );
    for (const entry of due) entry.task();
  }

  private releaseMembershipWaiter(): void {
    const waiter = this.membershipWaiters.shift();
    if (!waiter) return;
    const request = this.memberships.shift();
    if (request) waiter(request);
  }

  private releaseFetchWaiters(): void {
    for (let waiterIndex = this.fetchWaiters.length - 1; waiterIndex >= 0; waiterIndex -= 1) {
      const waiter = this.fetchWaiters[waiterIndex];
      const index = this.fetches.findIndex((fetch) => fetch.agentId === waiter.agentId);
      if (index < 0) continue;
      this.fetchWaiters.splice(waiterIndex, 1);
      waiter.resolve(this.fetches.splice(index, 1)[0]);
    }
  }
}

test("uses a tail fetch when an agent becomes visible", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const fetch = await world.nextFetch("agent-a");
  expect(fetch.request).toEqual({ direction: "tail", limit: 40, projection: "projected" });
  fetch.respond({ hasNewer: false });
});

test("catches up after the restored cursor when an agent becomes visible", async () => {
  const world = new TimelineWorld();
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const fetch = await world.nextFetch("agent-a");
  expect(fetch.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 42 },
    limit: 40,
    projection: "projected",
    overflow: "tail",
  });
  fetch.respond({ hasNewer: false });
});

test("an older daemon that ignores the overflow answer gets one more request for the latest tail", async () => {
  const world = new TimelineWorld();
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const probe = await world.nextFetch("agent-a");
  expect(probe.request.direction).toBe("after");
  probe.respond({ hasNewer: true, seq: 82 });

  const fallback = await world.nextFetch("agent-a");
  expect(fallback.request).toEqual({ direction: "tail", limit: 40, projection: "projected" });
  fallback.respond({ hasNewer: false });
});

test("a gap absorbed by a running tail is recovered after the tail completes", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();
  const tail = await world.nextFetch("agent-a");

  world.sync.recoverGap("agent-a", { epoch: "epoch-agent-a", endSeq: 9 });

  world.expectNoPendingFetch();
  tail.respond({ hasNewer: false });

  const recovery = await world.nextFetch("agent-a");
  expect(recovery.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 9 },
    limit: 40,
    projection: "projected",
  });
  recovery.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("unchanged visible-set publication does not cancel paged catch-up", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
  const membership = await world.nextMembership();
  membership.succeed();
  const firstPage = await world.nextFetch("agent-a");

  world.sync.replaceVisibleAgentIds("workspace", ["agent-a", "agent-a"]);
  firstPage.respond({ hasNewer: true, seq: 5 });
  const secondPage = await world.nextFetch("agent-a");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
  secondPage.respond({ hasNewer: false });

  await vi.waitFor(() => {
    expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready");
  });

  expect(secondPage.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 5 },
    limit: 40,
    projection: "projected",
  });
  world.expectNoPendingMembership();
});

test("all acknowledged agents begin catch-up independently", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-b", "agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const [agentA, agentB] = await Promise.all([
    world.nextFetch("agent-a"),
    world.nextFetch("agent-b"),
  ]);
  agentA.respond({ hasNewer: false });
  agentB.respond({ hasNewer: false });

  expect(membership.agentIds).toEqual(["agent-a", "agent-b"]);
});

test("the page request goes out behind the subscription without waiting for its answer", async () => {
  const world = new TimelineWorld({ initialConnected: true });
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  expect(world.sent).toEqual(["subscription:agent-a", "page:agent-a"]);
  const membership = world.takePendingMembership();
  const page = await world.nextFetch("agent-a");
  page.respond({ hasNewer: false, seq: 60 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  membership.succeed();
  await settle();
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready");
  world.expectNoPendingFetch();
  world.expectNoPendingMembership();
});

test("a page that arrived behind a failed subscription does not count as current", async () => {
  const world = new TimelineWorld({ initialConnected: true });
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const failed = world.takePendingMembership();
  (await world.nextFetch("agent-a")).respond({ hasNewer: false, seq: 60 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 60 });

  failed.fail("subscription unavailable");
  const retry = await world.nextRetry();
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");
  retry();
  (await world.nextMembership()).succeed();
  const again = await soon(world.nextFetch("agent-a"), "a page behind the new subscription");
  expect(again.request).toMatchObject({ direction: "after", cursor: { seq: 60 } });
  again.respond({ hasNewer: false, seq: 61 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("a gap reported before the page arrives is covered by that page", async () => {
  const world = new TimelineWorld();
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const page = await world.nextFetch("agent-a");

  // Live rows come in as soon as the daemon installs the subscription, ahead of both answers.
  world.sync.recoverGap("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.expectNoPendingFetch();
  page.respond({ hasNewer: false, seq: 60 });
  world.takePendingMembership().succeed();
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
  world.expectNoPendingFetch();
});

test("a chat evicted while its page is in flight no longer owns a catch-up", async () => {
  const world = new TimelineWorld();
  const agents = hotSetAgentIds(VIEWED_TIMELINE_HOT_AGENT_LIMIT + 1);
  const staleVisible = agents.slice(0, VIEWED_TIMELINE_HOT_AGENT_LIMIT);
  const newcomer = agents[VIEWED_TIMELINE_HOT_AGENT_LIMIT];
  // The newcomer takes the slot of the hidden agent listed last.
  const evicted = staleVisible.at(-1)!;
  const current = [...staleVisible.slice(0, -1), newcomer];
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", staleVisible);
  const staleMembership = await world.nextMembership();
  const evictedPage = await world.nextFetch(evicted);
  world.sync.replaceVisibleAgentIds("workspace", [newcomer]);
  evictedPage.respond({ hasNewer: true, seq: 5 });
  staleMembership.succeed();
  const currentMembership = await world.nextMembership();
  currentMembership.succeed();
  const currentCatchUps = await Promise.all(current.map((agentId) => world.nextFetch(agentId)));
  for (const catchUp of currentCatchUps) catchUp.respond({ hasNewer: false });
  await settle();

  expect({ stale: staleMembership.agentIds, current: currentMembership.agentIds }).toEqual({
    stale: staleVisible,
    current,
  });
  world.expectNoPendingFetch();
});

test("disconnect cancels paging and reconnect restores membership before fresh catch-up", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const firstMembership = await world.nextMembership();
  firstMembership.succeed();
  const stalePage = await world.nextFetch("agent-a");

  world.sync.setConnected(false);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
  stalePage.respond({ hasNewer: true, seq: 8 });
  world.sync.setConnected(true);
  const restoredMembership = await world.nextMembership();
  restoredMembership.succeed();
  const restoredPage = await world.nextFetch("agent-a");
  restoredPage.respond({ hasNewer: false });

  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  expect(restoredMembership.agentIds).toEqual(["agent-a"]);
  world.expectNoPendingFetch();
});

test("navigation while disconnected reconnects only the currently visible agent", async () => {
  const world = new TimelineWorld();
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);

  world.sync.setConnected(true);
  const membership = await world.nextMembership();
  membership.succeed();
  const catchUp = await world.nextFetch("agent-b");
  catchUp.respond({ hasNewer: false });

  expect(membership.agentIds).toEqual(["agent-b"]);
  world.expectNoPendingFetch();
});

test("overlapping sources deduplicate membership and retain hidden hot agents", async () => {
  const world = new TimelineWorld();
  world.sync.replaceVisibleAgentIds("left-route", ["agent-a"]);
  world.sync.replaceVisibleAgentIds("right-route", ["agent-a", "agent-b"]);
  world.sync.setConnected(true);
  const combined = await world.nextMembership();
  combined.succeed();
  const [agentA, agentB] = await Promise.all([
    world.nextFetch("agent-a"),
    world.nextFetch("agent-b"),
  ]);
  agentA.respond({ hasNewer: false });
  agentB.respond({ hasNewer: false });

  world.sync.replaceVisibleAgentIds("left-route", []);
  world.expectNoPendingMembership();
  world.sync.replaceVisibleAgentIds("right-route", ["agent-b"]);

  expect(combined.agentIds).toEqual(["agent-a", "agent-b"]);
  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
});

test("a failed catch-up reports once and retries through the explicit retry policy", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();
  const failed = await world.nextFetch("agent-a");
  failed.fail("timeline unavailable");
  const [error, retryCatchUp] = await Promise.all([world.nextError(), world.nextRetry()]);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");

  retryCatchUp();
  const retry = await world.nextFetch("agent-a");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");
  retry.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  expect({ error, retryDirection: retry.request.direction }).toEqual({
    error: "timeline unavailable",
    retryDirection: "tail",
  });
  world.expectNoPendingMembership();
});

test("a failed catch-up retries with exponential backoff", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const first = await world.nextFetch("agent-a");
  first.fail("timeline unavailable");
  const [firstError, retryAfterFirstFailure] = await Promise.all([
    world.nextError(),
    world.nextRetry(),
  ]);
  expect(firstError).toBe("timeline unavailable");
  retryAfterFirstFailure();

  const second = await world.nextFetch("agent-a");
  second.fail("timeline unavailable");
  await world.nextError();

  const retryAfterSecondFailure = await world.nextRetry(2_000);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");

  retryAfterSecondFailure();
  const third = await world.nextFetch("agent-a");
  third.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("manual retries can immediately re-attempt a failed catch-up", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const failed = await world.nextFetch("agent-a");
  failed.fail("timeline unavailable");
  await world.nextRetry();
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");

  world.sync.retryVisibleAgentTimeline("agent-a");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("retrying");

  const retry = await world.nextFetch("agent-a");
  retry.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("redeclaring unchanged visibility does not bypass catch-up backoff", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const failed = await world.nextFetch("agent-a");
  failed.fail("timeline unavailable");
  await world.nextRetry();

  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");
});

test("a manual retry that fails returns to the error state", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();

  const failed = await world.nextFetch("agent-a");
  failed.fail("timeline unavailable");
  await world.nextRetry();

  world.sync.retryVisibleAgentTimeline("agent-a");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("retrying");

  const retry = await world.nextFetch("agent-a");
  retry.fail("timeline still unavailable");
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error"));
});

test("gap recovery supersedes completed catch-up and pages through the current tail", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();
  const initial = await world.nextFetch("agent-a");
  initial.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  world.sync.recoverGap("agent-a", { epoch: "epoch-agent-a", endSeq: 10 });
  const gapPage = await world.nextFetch("agent-a");
  gapPage.respond({ hasNewer: true, seq: 15 });
  const finalPage = await world.nextFetch("agent-a");
  finalPage.respond({ hasNewer: false });

  expect([gapPage.request, finalPage.request]).toEqual([
    {
      direction: "after",
      cursor: { epoch: "epoch-agent-a", seq: 10 },
      limit: 40,
      projection: "projected",
    },
    {
      direction: "after",
      cursor: { epoch: "epoch-agent-a", seq: 15 },
      limit: 40,
      projection: "projected",
    },
  ]);
});

test("repeated recovery for the same running gap reuses the in-flight fetch", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const membership = await world.nextMembership();
  membership.succeed();
  const initial = await world.nextFetch("agent-a");
  initial.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  const cursor = { epoch: "epoch-agent-a", endSeq: 10 };
  world.sync.recoverGap("agent-a", cursor);
  const gapPage = await world.nextFetch("agent-a");
  world.sync.recoverGap("agent-a", cursor);

  world.expectNoPendingFetch();
  gapPage.respond({ hasNewer: false });
});

test("membership failure autonomously retries without another visibility declaration", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const failed = await world.nextMembership();
  failed.fail("subscription unavailable");
  const [error, retryMembership] = await Promise.all([world.nextError(), world.nextRetry()]);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");

  retryMembership();
  const retry = await world.nextMembership();
  retry.succeed();
  // The page sent behind the failed subscription no longer counts.
  await world.nextFetch("agent-a");
  const catchUp = await world.nextFetch("agent-a");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");
  catchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  expect({ error, failed: failed.agentIds, retry: retry.agentIds }).toEqual({
    error: "subscription unavailable",
    failed: ["agent-a"],
    retry: ["agent-a"],
  });
});

test("membership failures retry with exponential backoff", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  const first = await world.nextMembership();
  first.fail("subscription unavailable");
  const [firstError, retryAfterFirstFailure] = await Promise.all([
    world.nextError(),
    world.nextRetry(),
  ]);
  expect(firstError).toBe("subscription unavailable");

  retryAfterFirstFailure();
  const second = await world.nextMembership();
  second.fail("subscription unavailable again");

  const retryAfterSecondFailure = await world.nextRetry(2_000);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");

  retryAfterSecondFailure();
  const retry = await world.nextMembership();
  retry.succeed();
  // Two pages went out behind the two failed subscriptions.
  await world.nextFetch("agent-a");
  await world.nextFetch("agent-a");
  const catchUp = await world.nextFetch("agent-a");
  catchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("redeclaring unchanged visibility does not bypass membership backoff", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  const failed = await world.nextMembership();
  await world.nextFetch("agent-a");
  failed.fail("subscription unavailable");
  await world.nextRetry();

  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("error");
});

test("backgrounding preserves the hot membership without catch-up on return", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const agentAMembership = await world.nextMembership();
  agentAMembership.succeed();
  const agentACatchUp = await world.nextFetch("agent-a");
  agentACatchUp.respond({ hasNewer: false });

  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);
  const agentBMembership = await world.nextMembership();
  agentBMembership.succeed();
  const agentBCatchUp = await world.nextFetch("agent-b");
  agentBCatchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-b")).toBe("ready"));

  world.sync.setActive(false);
  world.expectNoPendingMembership();
  world.elapse(60_000);
  world.sync.setActive(true);

  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
});

test("stale membership retry cannot overwrite a newer effective set", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const failed = await world.nextMembership();
  failed.fail("subscription unavailable");
  const staleRetry = await world.nextRetry();

  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);
  const current = await world.nextMembership();
  staleRetry();
  current.succeed();
  const [agentA, agentB] = await Promise.all([
    world.nextFetch("agent-a"),
    world.nextFetch("agent-b"),
  ]);
  agentA.respond({ hasNewer: false });
  agentB.respond({ hasNewer: false });

  expect(current.agentIds).toEqual(["agent-a", "agent-b"]);
  world.expectNoPendingMembership();
});

test("membership retry cannot run while disconnected", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const failed = await world.nextMembership();
  failed.fail("subscription unavailable");
  const disconnectedRetry = await world.nextRetry();

  world.sync.setConnected(false);
  disconnectedRetry();
  world.expectNoPendingMembership();
  world.sync.setConnected(true);
  const restored = await world.nextMembership();
  restored.succeed();
  const catchUp = await world.nextFetch("agent-a");
  catchUp.respond({ hasNewer: false });

  expect(restored.agentIds).toEqual(["agent-a"]);
});

test("returning to a hot hidden agent stays live after inactivity", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const initialMembership = await world.nextMembership();
  initialMembership.succeed();
  const agentACatchUp = await world.nextFetch("agent-a");
  agentACatchUp.respond({ hasNewer: false });

  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);
  const expandedMembership = await world.nextMembership();
  expandedMembership.succeed();
  const agentBCatchUp = await world.nextFetch("agent-b");
  agentBCatchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-b")).toBe("ready"));

  world.elapse(60_000);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
});

function hotSetAgentIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `agent-${String(index).padStart(2, "0")}`);
}

test("the hot set evicts the least-recent hidden agent and promotes revisited agents", async () => {
  const world = new TimelineWorld();
  const agents = hotSetAgentIds(VIEWED_TIMELINE_HOT_AGENT_LIMIT + 1);
  const filling = agents.slice(0, VIEWED_TIMELINE_HOT_AGENT_LIMIT);
  const [oldest, revisited, secondOldest] = filling;
  const newcomer = agents[VIEWED_TIMELINE_HOT_AGENT_LIMIT];
  world.sync.setConnected(true);
  for (const agentId of filling) {
    world.sync.replaceVisibleAgentIds("workspace", [agentId]);
    const membership = await world.nextMembership();
    membership.succeed();
    const catchUp = await world.nextFetch(agentId);
    catchUp.respond({ hasNewer: false });
    await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus(agentId)).toBe("ready"));
  }

  world.sync.replaceVisibleAgentIds("workspace", [revisited]);
  world.expectNoPendingMembership();
  world.expectNoPendingFetch();

  world.sync.replaceVisibleAgentIds("workspace", [newcomer]);
  const eviction = await world.nextMembership();
  eviction.succeed();
  const newcomerCatchUp = await world.nextFetch(newcomer);
  newcomerCatchUp.respond({ hasNewer: false });
  expect(eviction.agentIds).toEqual(agents.filter((agentId) => agentId !== oldest));

  world.sync.replaceVisibleAgentIds("workspace", [revisited]);
  world.expectNoPendingMembership();
  world.expectNoPendingFetch();

  world.sync.replaceVisibleAgentIds("workspace", [oldest]);
  const restoreEvicted = await world.nextMembership();
  restoreEvicted.succeed();
  const oldestCatchUp = await world.nextFetch(oldest);
  oldestCatchUp.respond({ hasNewer: false });
  expect(restoreEvicted.agentIds).toEqual(agents.filter((agentId) => agentId !== secondOldest));
});

test("visible agents are never evicted when they exceed the hot-set limit", async () => {
  const world = new TimelineWorld();
  const visible = hotSetAgentIds(VIEWED_TIMELINE_HOT_AGENT_LIMIT + 1);
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", visible);
  const membership = await world.nextMembership();
  membership.succeed();
  const catchUps = await Promise.all(visible.map((agentId) => world.nextFetch(agentId)));
  for (const catchUp of catchUps) catchUp.respond({ hasNewer: false });

  expect(membership.agentIds).toEqual(visible);

  const kept = visible.slice(0, VIEWED_TIMELINE_HOT_AGENT_LIMIT);
  world.sync.replaceVisibleAgentIds("workspace", kept);
  const hiddenEviction = await world.nextMembership();
  hiddenEviction.succeed();
  expect(hiddenEviction.agentIds).toEqual(kept);
});

test("disconnect clears hidden hot agents before reconnecting the visible set", async () => {
  const world = new TimelineWorld();
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const agentAMembership = await world.nextMembership();
  agentAMembership.succeed();
  const agentACatchUp = await world.nextFetch("agent-a");
  agentACatchUp.respond({ hasNewer: false });

  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);
  const agentBMembership = await world.nextMembership();
  agentBMembership.succeed();
  const agentBCatchUp = await world.nextFetch("agent-b");
  agentBCatchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-b")).toBe("ready"));

  world.sync.setConnected(false);
  world.expectNoPendingMembership();
  world.sync.setConnected(true);
  const restored = await world.nextMembership();
  restored.succeed();
  const restoredCatchUp = await world.nextFetch("agent-b");
  restoredCatchUp.respond({ hasNewer: false });

  expect(restored.agentIds).toEqual(["agent-b"]);

  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const reopened = await world.nextMembership();
  reopened.succeed();
  const reopenedCatchUp = await world.nextFetch("agent-a");
  reopenedCatchUp.respond({ hasNewer: false });
  expect(reopened.agentIds).toEqual(["agent-a", "agent-b"]);
});

test("legacy delivery skips subscription RPCs while retaining visibility catch-up and gap recovery", async () => {
  const world = new TimelineWorld();
  world.sync.setDeliveryMode("legacy");
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.sync.setConnected(true);

  world.expectNoPendingMembership();
  const initial = await world.nextFetch("agent-a");
  initial.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  world.sync.recoverGap("agent-a", { epoch: "epoch-agent-a", endSeq: 10 });
  const recovery = await world.nextFetch("agent-a");
  recovery.respond({ hasNewer: false });

  expect(recovery.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 10 },
    limit: 40,
    projection: "projected",
  });
});

test("legacy delivery catches up after returning to a view or foreground", async () => {
  const world = new TimelineWorld();
  world.sync.setDeliveryMode("legacy");
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const firstAgentA = await world.nextFetch("agent-a");
  firstAgentA.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  world.sync.replaceVisibleAgentIds("workspace", ["agent-b"]);
  const agentB = await world.nextFetch("agent-b");
  agentB.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-b")).toBe("ready"));

  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  const secondAgentA = await world.nextFetch("agent-a");
  secondAgentA.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  world.sync.setActive(false);
  world.sync.setActive(true);
  const foregroundAgentA = await world.nextFetch("agent-a");
  foregroundAgentA.respond({ hasNewer: false });

  world.expectNoPendingMembership();
});

test("switching from legacy to selective delivery publishes membership and catches up once", async () => {
  const world = new TimelineWorld();
  world.sync.setDeliveryMode("legacy");
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.sync.setConnected(true);
  const legacyCatchUp = await world.nextFetch("agent-a");
  legacyCatchUp.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  world.sync.setDeliveryMode("selective");
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
  const membership = await world.nextMembership();
  membership.succeed();
  const catchUp = await world.nextFetch("agent-a");
  catchUp.respond({ hasNewer: false });

  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  expect(membership.agentIds).toEqual(["agent-a"]);
  world.expectNoPendingMembership();
  world.expectNoPendingFetch();
});

test("a sync created for a replacement client while the host stays online resubscribes and catches up the open chat", async () => {
  const previous = new TimelineWorld();
  previous.sync.setConnected(true);
  previous.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  (await previous.nextMembership()).succeed();
  (await previous.nextFetch("agent-a")).respond({ hasNewer: false, seq: 69 });
  previous.sync.dispose();

  // A connection switch replaces the client without the host leaving "online", so the new sync
  // never sees a connectivity transition.
  const next = new TimelineWorld({ initialConnected: true });
  next.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 69 });
  next.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);

  const membership = next.takePendingMembership();
  expect(membership.agentIds).toEqual(["agent-a"]);
  membership.succeed();

  const catchUp = await next.nextFetch("agent-a");
  expect(catchUp.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 69 },
    limit: 40,
    projection: "projected",
    overflow: "tail",
  });
  catchUp.respond({ hasNewer: false, seq: 71 });
  await vi.waitFor(() => expect(next.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("a reconnect never observed as a disconnect resubscribes and catches up the open chat", async () => {
  const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 1 });
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.takePendingMembership().succeed();
  (await world.nextFetch("agent-a")).respond({ hasNewer: false, seq: 69 });
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 69 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  // The same transport reported again changes nothing.
  world.sync.setConnected(true, 1);
  world.expectNoPendingMembership();
  world.expectNoPendingFetch();

  // The host went offline and online again inside one React commit: only the epoch moved. The
  // daemon gave the new socket no timeline subscription.
  world.sync.setConnected(true, 2);
  expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
  const membership = await soon(world.nextMembership(), "a resubscription on the new transport");
  expect(membership.agentIds).toEqual(["agent-a"]);
  membership.succeed();

  const catchUp = await soon(world.nextFetch("agent-a"), "a catch-up on the new transport");
  expect(catchUp.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 69 },
    limit: 40,
    projection: "projected",
    overflow: "tail",
  });
  catchUp.respond({ hasNewer: false, seq: 75 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

// Daseo delta 140: the phone's resume path (logcat 2026-11-21): the socket drops a few seconds
// after the app leaves the screen, the suspend follows, and the app comes back to the same chat.
// Every step is traced for the return breadcrumbs.
test("a chat open across a hidden drop and a resume resubscribes, catches up, and traces each step", async () => {
  const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 1 });
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.takePendingMembership().succeed();
  (await world.nextFetch("agent-a")).respond({ hasNewer: false, seq: 69 });
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 69 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
  world.traces.length = 0;

  world.sync.setActive(false);
  world.sync.setConnected(false, 1);
  world.sync.setActive(true);
  world.sync.setConnected(true, 2);

  const membership = await soon(world.nextMembership(), "a resubscription after the resume");
  expect(membership.agentIds).toEqual(["agent-a"]);
  membership.succeed();
  const catchUp = await soon(world.nextFetch("agent-a"), "a catch-up after the resume");
  expect(catchUp.request).toMatchObject({ direction: "after", cursor: { seq: 69 } });
  catchUp.respond({ hasNewer: false, seq: 80 });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));

  expect(world.traces.map((event) => event.type)).toEqual([
    "connection",
    "connection",
    "subscription-sent",
    "catch-up-start",
    "subscription-acked",
    "catch-up-finish",
  ]);
  expect(world.traces[0]).toMatchObject({ change: "disconnected", connectionEpoch: 1 });
  expect(world.traces[1]).toMatchObject({ change: "connected", connectionEpoch: 2 });
  expect(world.traces[5]).toMatchObject({
    agentId: "agent-a",
    outcome: "complete",
    endCursor: { epoch: "epoch-agent-a", seq: 80 },
  });
});

test("a catch-up running on the replaced transport cannot complete for the new one", async () => {
  const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 4 });
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  world.takePendingMembership().succeed();
  const stale = await world.nextFetch("agent-a");

  world.sync.setConnected(true, 5);
  stale.respond({ hasNewer: true, seq: 8 });
  (await soon(world.nextMembership(), "a resubscription")).succeed();
  const fresh = await soon(world.nextFetch("agent-a"), "a fresh catch-up");
  expect(fresh.request).toEqual({ direction: "tail", limit: 40, projection: "projected" });
  world.expectNoPendingFetch();
  fresh.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("an overflow tail that finishes after a reconnect leaves the newer catch-up in charge", async () => {
  const world = new TimelineWorld();
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  (await world.nextMembership()).succeed();
  (await world.nextFetch("agent-a")).respond({ hasNewer: true, seq: 82 });
  const staleTail = await world.nextFetch("agent-a");
  expect(staleTail.request.direction).toBe("tail");

  world.sync.setConnected(false);
  world.sync.setConnected(true);
  (await world.nextMembership()).succeed();
  const resume = await world.nextFetch("agent-a");
  expect(resume.request.direction).toBe("after");

  staleTail.respond({ hasNewer: false });
  resume.respond({ hasNewer: true, seq: 90 });

  // The newer catch-up still owns the agent, so its own overflow falls back to the latest tail.
  const fallback = await soon(world.nextFetch("agent-a"), "the newer catch-up's tail fallback");
  expect(fallback.request).toEqual({ direction: "tail", limit: 40, projection: "projected" });
  fallback.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test("a gap reported during an overflow tail waits for it, then is recovered", async () => {
  const world = new TimelineWorld();
  world.cursors.set("agent-a", { epoch: "epoch-agent-a", endSeq: 42 });
  world.sync.setConnected(true);
  world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
  (await world.nextMembership()).succeed();
  (await world.nextFetch("agent-a")).respond({ hasNewer: true, seq: 82 });
  const tail = await world.nextFetch("agent-a");
  expect(tail.request.direction).toBe("tail");

  world.sync.recoverGap("agent-a", { epoch: "epoch-agent-a", endSeq: 90 });
  world.expectNoPendingFetch();
  tail.respond({ hasNewer: false });

  const recovery = await soon(world.nextFetch("agent-a"), "the parked gap recovery");
  expect(recovery.request).toEqual({
    direction: "after",
    cursor: { epoch: "epoch-agent-a", seq: 90 },
    limit: 40,
    projection: "projected",
  });
  recovery.respond({ hasNewer: false });
  await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
});

test.each(["succeed", "fail"] as const)(
  "a subscription answer from the previous transport (%s) does not count for the new one",
  async (answer) => {
    const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 1 });
    world.sync.replaceVisibleAgentIds("workspace", ["agent-a"]);
    const stale = world.takePendingMembership();
    const stalePage = await world.nextFetch("agent-a");

    world.sync.setConnected(true, 2);
    stale[answer]("socket closed");
    stalePage.respond({ hasNewer: false });

    const membership = await soon(world.nextMembership(), "a subscription on the new transport");
    expect(membership.agentIds).toEqual(["agent-a"]);
    expect(world.errors).toEqual([]);
    expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
    membership.succeed();
    (await soon(world.nextFetch("agent-a"), "a catch-up")).respond({ hasNewer: false });
    await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("agent-a")).toBe("ready"));
  },
);

describe("background fill", () => {
  function chat(agentId: string, freshness = "idle:1", running = false): BackgroundFillChat {
    return { agentId, freshness, running };
  }

  /** The chat on screen, current, on a daemon that can fill in background. */
  async function openWorld(chats: BackgroundFillChat[]): Promise<TimelineWorld> {
    const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 1 });
    world.fillableChats = [chat("visible"), ...chats];
    world.sync.replaceVisibleAgentIds("workspace", ["visible"]);
    world.takePendingMembership().succeed();
    (await world.nextFetch("visible")).respond({ hasNewer: false });
    await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("visible")).toBe("ready"));
    return world;
  }

  async function fillAll(world: TimelineWorld, limit = 50): Promise<TimelineFetch[]> {
    const fills: TimelineFetch[] = [];
    for (let index = 0; index < limit; index += 1) {
      await settle();
      world.elapse(BACKGROUND_FILL_DELAY_MS);
      await settle();
      const fill = world.takeAnyFetch();
      if (!fill) return fills;
      // One at a time: nothing else is in flight while this one is.
      world.expectNoPendingFetch();
      fills.push(fill);
      fill.respond({ hasNewer: false });
    }
    return fills;
  }

  test("fills ten open chats one at a time, in order, without a subscription", async () => {
    const hidden = hotSetAgentIds(12);
    const world = await openWorld(hidden.map((agentId) => chat(agentId)));
    world.cursors.set(hidden[0], { epoch: `epoch-${hidden[0]}`, endSeq: 7 });

    const fills = await fillAll(world);

    expect(fills.map((fill) => fill.agentId)).toEqual(hidden.slice(0, 10));
    expect(fills[0].request).toEqual({
      direction: "after",
      cursor: { epoch: `epoch-${hidden[0]}`, seq: 7 },
      limit: 40,
      projection: "projected",
      overflow: "tail",
      background: true,
    });
    expect(fills[1].request).toEqual({
      direction: "tail",
      limit: 40,
      projection: "projected",
      background: true,
    });
    world.expectNoPendingMembership();
    world.sync.notifyAgentsChanged();
    expect(await fillAll(world)).toEqual([]);
  });

  test("waits for the chat on screen, and runs only while the app is active and connected", async () => {
    const world = new TimelineWorld({ initialConnected: true, initialConnectionEpoch: 1 });
    world.fillableChats = [chat("visible"), chat("hidden")];
    world.sync.replaceVisibleAgentIds("workspace", ["visible"]);
    world.takePendingMembership().succeed();
    const visible = await world.nextFetch("visible");
    expect(await fillAll(world)).toEqual([]);

    world.sync.setActive(false);
    visible.respond({ hasNewer: false });
    expect(await fillAll(world)).toEqual([]);

    world.sync.setActive(true);
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["hidden"]);

    world.sync.setConnected(false);
    world.fillableChats = [chat("visible"), chat("hidden", "idle:2")];
    world.sync.notifyAgentsChanged();
    expect(await fillAll(world)).toEqual([]);
  });

  test("a hidden chat is filled again when it finishes, not while it runs", async () => {
    const world = await openWorld([chat("hidden", "running:1", true)]);
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["hidden"]);

    world.fillableChats = [chat("visible"), chat("hidden", "running:2", true)];
    world.sync.notifyAgentsChanged();
    expect(await fillAll(world)).toEqual([]);

    world.fillableChats = [chat("visible"), chat("hidden", "idle:3")];
    world.sync.notifyAgentsChanged();
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["hidden"]);
  });

  test("after a reconnect only chats whose agent changed are filled", async () => {
    const world = await openWorld([chat("same"), chat("changed")]);
    expect(await fillAll(world)).toHaveLength(2);

    world.fillableChats = [chat("visible"), chat("same"), chat("changed", "idle:2")];
    world.sync.setConnected(true, 2);
    world.takePendingMembership().succeed();
    (await world.nextFetch("visible")).respond({ hasNewer: false });
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["changed"]);
  });

  test("a press takes over a pending fill, whose late page may no longer be applied", async () => {
    const world = await openWorld([chat("hidden")]);
    world.elapse(BACKGROUND_FILL_DELAY_MS);
    const fill = await world.nextFetch("hidden");
    expect(fill.request).toMatchObject({ background: true });
    expect(fill.mayApply()).toBe(true);

    world.sync.replaceVisibleAgentIds("workspace", ["hidden"]);
    world.takePendingMembership().succeed();
    const pressed = await world.nextFetch("hidden");
    expect(pressed.request).not.toHaveProperty("background");
    // Still the newest answer there is, so it may draw first.
    expect(fill.mayApply()).toBe(true);
    pressed.respond({ hasNewer: false, seq: 90 });
    await vi.waitFor(() => expect(world.sync.getAgentTimelineStatus("hidden")).toBe("ready"));

    expect(fill.mayApply()).toBe(false);
    fill.respond({ hasNewer: false, seq: 80 });
    expect(await fillAll(world)).toEqual([]);
  });

  test("a reconnect drops the fill of the old transport", async () => {
    const world = await openWorld([chat("hidden")]);
    world.elapse(BACKGROUND_FILL_DELAY_MS);
    const stale = await world.nextFetch("hidden");
    world.sync.setConnected(true, 2);
    expect(stale.mayApply()).toBe(false);
  });

  test("a failed fill is silent and not repeated until the chat changes", async () => {
    const world = await openWorld([chat("hidden"), chat("next")]);
    world.elapse(BACKGROUND_FILL_DELAY_MS);
    (await world.nextFetch("hidden")).fail("not loaded");
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["next"]);
    expect(world.errors).toEqual([]);

    world.fillableChats = [chat("visible"), chat("hidden", "idle:2"), chat("next")];
    world.sync.notifyAgentsChanged();
    expect((await fillAll(world)).map((fill) => fill.agentId)).toEqual(["hidden"]);
  });
});
