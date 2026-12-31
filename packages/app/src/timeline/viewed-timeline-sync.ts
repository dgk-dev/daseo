import { createBackgroundTimelineFill, type BackgroundFillChat } from "./background-timeline-fill";
import {
  planTimelineBackgroundFill,
  planTimelineCatchUpAfter,
  planTimelineLatestFetch,
  planTimelineTailFetch,
  type ProjectedTimelineForwardFetchPlan,
} from "./timeline-sync-plan";

interface TimelinePageResult {
  hasNewer: boolean;
  endCursor: { epoch: string; seq: number } | null;
}

interface ViewedTimelineSyncPorts {
  initialDeliveryMode: TimelineDeliveryMode;
  initialConnected: boolean;
  /** The host runtime's connection epoch when the sync is created; see `setConnected`. */
  initialConnectionEpoch?: number;
  /**
   * Sends before it returns: the page requests issued right after it must follow it on the same
   * socket, because the daemon installs the subscription before it reads the next message.
   */
  setSubscription(agentIds: string[]): Promise<void>;
  readCursor(agentId: string): { epoch: string; endSeq: number } | undefined;
  fetchPage(
    agentId: string,
    request: ProjectedTimelineForwardFetchPlan,
    options?: { mayApply?: () => boolean },
  ): Promise<TimelinePageResult>;
  fetchLatestTail(agentId: string): Promise<TimelinePageResult>;
  /** Open chats most recently active first; empty when the daemon cannot fill in background. */
  listFillableChats?(): BackgroundFillChat[];
  reportError(error: unknown): void;
  schedule(task: () => void, delayMs: number): () => void;
  /** Daseo delta 140: each subscription and catch-up step, for the return breadcrumbs. */
  trace?(event: ViewedTimelineSyncTraceEvent): void;
}

export type ViewedTimelineSyncTraceEvent =
  | {
      type: "connection";
      change: "connected" | "disconnected" | "transport-replaced";
      connectionEpoch: number | undefined;
    }
  | { type: "subscription-sent"; agentIds: string[] }
  | { type: "subscription-acked"; agentIds: string[] }
  | { type: "subscription-failed"; agentIds: string[] }
  | { type: "catch-up-start"; agentId: string; request: ProjectedTimelineForwardFetchPlan }
  | { type: "background-fill-start"; agentId: string; request: ProjectedTimelineForwardFetchPlan }
  | {
      type: "background-fill-finish";
      agentId: string;
      endCursor: { epoch: string; seq: number } | null;
    }
  | {
      type: "catch-up-finish";
      agentId: string;
      outcome: "complete" | "error" | "superseded";
      endCursor: { epoch: string; seq: number } | null;
    };

export type TimelineDeliveryMode = "legacy" | "selective";
export type ViewedTimelineStatus = "ready" | "pending" | "error" | "retrying";

export interface ViewedTimelineUiBridge {
  replaceVisibleAgentIds(sourceId: string, agentIds: string[]): void;
  subscribe(listener: () => void): () => void;
  getAgentTimelineStatus(agentId: string): ViewedTimelineStatus;
  retryVisibleAgentTimeline(agentId: string): void;
}

export interface ViewedTimelineSync extends ViewedTimelineUiBridge {
  setActive(active: boolean): void;
  /**
   * `connectionEpoch` identifies the transport (the host runtime bumps it on every transition to
   * online). A new epoch while already connected is a reconnect whose disconnect was never
   * observed: the daemon gave the new socket no timeline subscription, so the sync resets as for
   * a disconnect followed by a connect.
   */
  setConnected(connected: boolean, connectionEpoch?: number): void;
  setDeliveryMode(mode: TimelineDeliveryMode): void;
  /** The host's agents changed: a hidden chat may have finished. */
  notifyAgentsChanged(): void;
  recoverGap(agentId: string, cursor: { epoch: string; endSeq: number }): void;
  dispose(): void;
}

const RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
export const VIEWED_TIMELINE_HOT_AGENT_LIMIT = 10;

type CatchUpStatus = "running" | "complete" | "error";

interface CatchUpState {
  generation: number;
  status: CatchUpStatus;
  request?: ProjectedTimelineForwardFetchPlan;
  cancelRetry?: () => void;
  retryDelayMs?: number;
}

const getNextRetryDelayMs = (previousDelayMs: number | undefined): number => {
  if (previousDelayMs == null) {
    return RETRY_DELAY_MS;
  }
  return Math.min(previousDelayMs * 2, MAX_RETRY_DELAY_MS);
};

function isSameCatchUpRequest(
  left: ProjectedTimelineForwardFetchPlan | undefined,
  right: ProjectedTimelineForwardFetchPlan | undefined,
): boolean {
  if (!left || !right || left.direction !== right.direction) return false;
  if (left.direction !== "after" || right.direction !== "after") return true;
  return left.cursor.epoch === right.cursor.epoch && left.cursor.seq === right.cursor.seq;
}

type CatchUpDecision = "keep" | "keep-and-park" | "replace";

function decideCatchUp(input: {
  current: CatchUpState | undefined;
  request: ProjectedTimelineForwardFetchPlan;
  supersede: boolean;
}): CatchUpDecision {
  if (!input.current) return "replace";
  if (input.supersede) {
    if (
      input.current.status === "running" &&
      isSameCatchUpRequest(input.current.request, input.request)
    ) {
      return "keep";
    }
    if (input.current.status === "running" && input.current.request?.direction === "tail") {
      return "keep-and-park";
    }
    return "replace";
  }
  return input.current.status === "running" || input.current.status === "complete"
    ? "keep"
    : "replace";
}

function normalizeAgentIds(agentIds: string[]): string[] {
  return [...new Set(agentIds)].filter(Boolean).sort();
}

function sameAgentIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((agentId, index) => agentId === right[index]);
}

export function createViewedTimelineSync(ports: ViewedTimelineSyncPorts): ViewedTimelineSync {
  const sources = new Map<string, string[]>();
  const catchUps = new Map<string, CatchUpState>();
  const catchUpGenerations = new Map<string, number>();
  // Authoritative fetch owed but not runnable yet: disconnected, not subscribed, or parked.
  // Sending the subscription and tail completion are the only drain points.
  const pendingCatchUps = new Map<string, ProjectedTimelineForwardFetchPlan>();
  const visibilityCatchUpPending = new Set<string>();
  const visibilityCatchUpErrors = new Set<string>();
  // User-initiated retries only. Background retries stay silent; a retry the user asked for
  // owes them a pending state until it settles.
  const manualRetries = new Set<string>();
  const listeners = new Set<() => void>();
  let active = true;
  let connected = ports.initialConnected;
  let connectionEpoch = ports.initialConnectionEpoch;
  let deliveryMode = ports.initialDeliveryMode;
  let disposed = false;
  let desired: string[] = [];
  let acknowledged: string[] = [];
  // What the daemon was last told on this transport. It installs a subscription before it reads
  // the next message, so a page requested behind the subscription misses nothing: any later row
  // arrives live. Waiting for the answer would cost a round trip before the first row.
  let subscribed: string[] = [];
  let membershipGeneration = 0;
  // Bumped when a transport ends. The daemon keeps subscriptions per socket, so an answer to a
  // request from before says nothing about the current one.
  let transportGeneration = 0;
  let reconciling = false;
  let reconcileRequested = false;
  let membershipNeedsRetry = false;
  let membershipRetryDelayMs: number | undefined;
  let cancelMembershipRetry: (() => void) | null = null;
  let recentlyViewedAgentIds: string[] = [];

  const visibleAgentIds = () => normalizeAgentIds([...sources.values()].flat());

  const selectHotAgentIds = (visible: string[]) => {
    const visibleSet = new Set(visible);
    recentlyViewedAgentIds = [
      ...visible,
      ...recentlyViewedAgentIds.filter((agentId) => !visibleSet.has(agentId)),
    ];
    const hiddenBudget = Math.max(0, VIEWED_TIMELINE_HOT_AGENT_LIMIT - visible.length);
    const desiredAgentIds = normalizeAgentIds([
      ...visible,
      ...recentlyViewedAgentIds
        .filter((agentId) => !visibleSet.has(agentId))
        .slice(0, hiddenBudget),
    ]);
    const desiredSet = new Set(desiredAgentIds);
    recentlyViewedAgentIds = recentlyViewedAgentIds.filter((agentId) => desiredSet.has(agentId));
    return desiredAgentIds;
  };

  const isSubscribed = (agentId: string) => subscribed.includes(agentId);
  const isDesired = (agentId: string) => desired.includes(agentId);
  const ownsCatchUp = (agentId: string, generation: number) =>
    !disposed &&
    connected &&
    isDesired(agentId) &&
    isSubscribed(agentId) &&
    catchUps.get(agentId)?.generation === generation;

  // The page goes through the same store path as a catch-up, so both only ever move a chat forward.
  const backgroundFill = createBackgroundTimelineFill({
    listChats: () => ports.listFillableChats?.() ?? [],
    canFill: () =>
      active &&
      connected &&
      deliveryMode === "selective" &&
      visibleAgentIds().every((agentId) => catchUps.get(agentId)?.status === "complete"),
    isSubscribed: isDesired,
    fill: async (agentId, mayApply) => {
      const request = planTimelineBackgroundFill(ports.readCursor(agentId));
      ports.trace?.({ type: "background-fill-start", agentId, request });
      const page = await ports.fetchPage(agentId, request, { mayApply });
      ports.trace?.({ type: "background-fill-finish", agentId, endCursor: page.endCursor });
    },
    schedule: (task, delayMs) => ports.schedule(task, delayMs),
  });

  const notifyListeners = () => {
    for (const listener of listeners) listener();
  };

  const setVisibilityCatchUpReady = (agentId: string) => {
    const wasPending = visibilityCatchUpPending.delete(agentId);
    const hadError = visibilityCatchUpErrors.delete(agentId);
    const wasRetrying = manualRetries.delete(agentId);
    if (wasPending || hadError || wasRetrying) notifyListeners();
  };

  const setVisibilityCatchUpError = (agentIds: string[]) => {
    let changed = false;
    for (const agentId of agentIds) {
      if (manualRetries.delete(agentId)) changed = true;
      if (!visibilityCatchUpPending.delete(agentId)) continue;
      visibilityCatchUpErrors.add(agentId);
      changed = true;
    }
    if (changed) notifyListeners();
  };

  const cancelCatchUp = (agentId: string) => {
    catchUpGenerations.set(agentId, (catchUpGenerations.get(agentId) ?? 0) + 1);
    catchUps.get(agentId)?.cancelRetry?.();
    catchUps.delete(agentId);
    pendingCatchUps.delete(agentId);
  };

  const completeCatchUp = (
    agentId: string,
    generation: number,
    endCursor: { epoch: string; seq: number } | null,
  ) => {
    catchUps.set(agentId, { generation, status: "complete" });
    backgroundFill.noteCurrent(agentId);
    ports.trace?.({ type: "catch-up-finish", agentId, outcome: "complete", endCursor });
    const pendingCatchUp = pendingCatchUps.get(agentId);
    if (pendingCatchUp) {
      startCatchUp(agentId, { request: pendingCatchUp, supersede: true });
      return;
    }
    setVisibilityCatchUpReady(agentId);
    backgroundFill.request();
  };

  const fetchUntilCurrent = async (
    agentId: string,
    generation: number,
    request: ProjectedTimelineForwardFetchPlan,
    fallbackToLatestTailOnOverflow: boolean,
  ): Promise<void> => {
    if (!ownsCatchUp(agentId, generation)) return;

    try {
      const page = await ports.fetchPage(agentId, request);
      if (!ownsCatchUp(agentId, generation)) {
        ports.trace?.({
          type: "catch-up-finish",
          agentId,
          outcome: "superseded",
          endCursor: page.endCursor,
        });
        return;
      }
      if (page.hasNewer && page.endCursor) {
        if (fallbackToLatestTailOnOverflow) {
          // From here this catch-up is a running tail: a gap reported meanwhile parks behind it.
          const running = catchUps.get(agentId);
          if (running) catchUps.set(agentId, { ...running, request: planTimelineTailFetch() });
          const tail = await ports.fetchLatestTail(agentId);
          // A disconnect or a newer catch-up during the tail owns the state now.
          if (!ownsCatchUp(agentId, generation)) return;
          completeCatchUp(agentId, generation, tail.endCursor);
          return;
        }
        await fetchUntilCurrent(
          agentId,
          generation,
          planTimelineCatchUpAfter(page.endCursor),
          false,
        );
        return;
      }
      if (page.hasNewer) {
        throw new Error(`Timeline page for ${agentId} hasNewer without an end cursor`);
      }
      completeCatchUp(agentId, generation, page.endCursor);
    } catch (error) {
      if (catchUps.get(agentId)?.generation === generation) {
        const nextRetryDelayMs = getNextRetryDelayMs(catchUps.get(agentId)?.retryDelayMs);
        const cancelRetry = ports.schedule(() => {
          const current = catchUps.get(agentId);
          if (current?.generation !== generation || current.status !== "error") return;
          startCatchUp(agentId);
        }, nextRetryDelayMs);
        catchUps.set(agentId, {
          generation,
          status: "error",
          request,
          cancelRetry,
          retryDelayMs: nextRetryDelayMs,
        });
        setVisibilityCatchUpError([agentId]);
        ports.trace?.({ type: "catch-up-finish", agentId, outcome: "error", endCursor: null });
        ports.reportError(error);
      }
    }
  };

  const startCatchUp = (
    agentId: string,
    options: {
      request?: ProjectedTimelineForwardFetchPlan;
      supersede?: boolean;
    } = {},
  ) => {
    const { request, supersede = false } = options;
    if (!connected || !isDesired(agentId) || !isSubscribed(agentId)) {
      if (request) pendingCatchUps.set(agentId, request);
      return;
    }
    const nextRequest = request ?? planTimelineLatestFetch(ports.readCursor(agentId));
    const current = catchUps.get(agentId);
    const decision = decideCatchUp({ current, request: nextRequest, supersede });
    if (decision === "keep-and-park") {
      pendingCatchUps.set(agentId, nextRequest);
      return;
    }
    if (decision === "keep") {
      return;
    }
    current?.cancelRetry?.();
    const generation = (catchUpGenerations.get(agentId) ?? 0) + 1;
    catchUpGenerations.set(agentId, generation);
    const retryDelayMs =
      supersede || current?.status !== "error" ? undefined : current.retryDelayMs;
    catchUps.set(agentId, {
      generation,
      status: "running",
      request: nextRequest,
      retryDelayMs,
    });
    pendingCatchUps.delete(agentId);
    ports.trace?.({ type: "catch-up-start", agentId, request: nextRequest });
    void fetchUntilCurrent(
      agentId,
      generation,
      nextRequest,
      request === undefined && nextRequest.direction === "after",
    );
  };

  const startSubscribedCatchUps = () => {
    for (const agentId of subscribed) {
      const pendingCatchUp = pendingCatchUps.get(agentId);
      startCatchUp(agentId, {
        request: pendingCatchUp,
        supersede: Boolean(pendingCatchUp),
      });
    }
  };

  const handleMembershipFailure = (requested: string[], generation: number, error: unknown) => {
    ports.trace?.({ type: "subscription-failed", agentIds: requested });
    membershipNeedsRetry = true;
    // Pages sent behind the failed subscription prove nothing about rows that came after them.
    subscribed = acknowledged;
    for (const agentId of requested) {
      if (acknowledged.includes(agentId)) continue;
      cancelCatchUp(agentId);
      if (isDesired(agentId)) visibilityCatchUpPending.add(agentId);
    }
    setVisibilityCatchUpError(requested);
    cancelMembershipRetry?.();
    const nextRetryDelayMs = getNextRetryDelayMs(membershipRetryDelayMs);
    cancelMembershipRetry = ports.schedule(() => {
      cancelMembershipRetry = null;
      if (
        disposed ||
        !connected ||
        membershipGeneration !== generation ||
        !sameAgentIds(desired, requested)
      ) {
        return;
      }
      void reconcileMembership();
    }, nextRetryDelayMs);
    membershipRetryDelayMs = nextRetryDelayMs;
    ports.reportError(error);
  };

  const reconcileLatestMembership = async (): Promise<void> => {
    if (disposed || !connected || deliveryMode !== "selective") return;
    const generation = membershipGeneration;
    const transport = transportGeneration;
    const requested = desired;
    if (!membershipNeedsRetry && sameAgentIds(requested, acknowledged)) return;
    membershipNeedsRetry = false;
    ports.trace?.({ type: "subscription-sent", agentIds: requested });
    try {
      const answer = ports.setSubscription(requested);
      subscribed = requested;
      startSubscribedCatchUps();
      await answer;
    } catch (error) {
      if (transport !== transportGeneration) return;
      handleMembershipFailure(requested, generation, error);
      return;
    }
    if (transport !== transportGeneration) return;
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    membershipRetryDelayMs = undefined;
    if (disposed || !connected || deliveryMode !== "selective") return;
    acknowledged = requested;
    ports.trace?.({ type: "subscription-acked", agentIds: requested });
    if (generation !== membershipGeneration) {
      await reconcileLatestMembership();
      return;
    }
    if (!sameAgentIds(desired, acknowledged)) await reconcileLatestMembership();
  };

  const reconcileMembership = async () => {
    if (reconciling) {
      reconcileRequested = true;
      return;
    }
    if (disposed || !connected) return;
    reconciling = true;
    try {
      await reconcileLatestMembership();
    } finally {
      reconciling = false;
      if (reconcileRequested && !disposed && connected && deliveryMode === "selective") {
        reconcileRequested = false;
        void reconcileMembership();
      } else if (
        !disposed &&
        connected &&
        deliveryMode === "selective" &&
        !membershipNeedsRetry &&
        !sameAgentIds(desired, acknowledged)
      ) {
        void reconcileMembership();
      }
    }
  };

  const retryVisibleAgentTimeline = (agentId: string) => {
    if (!isDesired(agentId) || manualRetries.has(agentId)) return;
    const catchUp = catchUps.get(agentId);
    const membershipRetryable = deliveryMode === "selective" && membershipNeedsRetry && connected;
    if (catchUp?.status !== "error" && !membershipRetryable) return;
    manualRetries.add(agentId);
    notifyListeners();
    if (catchUp?.status === "error") {
      catchUp.cancelRetry?.();
      startCatchUp(agentId, { request: catchUp.request, supersede: true });
      return;
    }
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    membershipRetryDelayMs = undefined;
    membershipNeedsRetry = false;
    void reconcileMembership();
  };

  const commitDesiredMembership = (
    nextDesired: string[],
    options: { resetCatchUpStatus?: boolean } = {},
  ) => {
    let statusChanged = false;
    if (options.resetCatchUpStatus) {
      for (const agentId of nextDesired) {
        if (!visibilityCatchUpPending.has(agentId)) {
          visibilityCatchUpPending.add(agentId);
          statusChanged = true;
        }
        if (visibilityCatchUpErrors.delete(agentId)) statusChanged = true;
        if (manualRetries.delete(agentId)) statusChanged = true;
      }
    }
    if (sameAgentIds(nextDesired, desired)) {
      if (statusChanged) notifyListeners();
      return;
    }

    for (const agentId of desired) {
      if (!nextDesired.includes(agentId)) {
        if (catchUps.get(agentId)?.status === "complete") backgroundFill.noteCurrent(agentId);
        cancelCatchUp(agentId);
        visibilityCatchUpPending.delete(agentId);
        visibilityCatchUpErrors.delete(agentId);
        manualRetries.delete(agentId);
      }
    }
    for (const agentId of nextDesired) {
      if (!desired.includes(agentId)) {
        visibilityCatchUpPending.add(agentId);
        visibilityCatchUpErrors.delete(agentId);
        manualRetries.delete(agentId);
      }
    }
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    desired = nextDesired;
    membershipGeneration += 1;
    notifyListeners();
    if (deliveryMode === "legacy") {
      acknowledged = connected ? desired : [];
      subscribed = acknowledged;
      if (connected) startSubscribedCatchUps();
      return;
    }
    void reconcileMembership();
  };

  const markDisconnected = () => {
    connected = false;
    transportGeneration += 1;
    const visible = active ? visibleAgentIds() : [];
    recentlyViewedAgentIds = visible;
    commitDesiredMembership(visible, { resetCatchUpStatus: true });
    cancelMembershipRetry?.();
    cancelMembershipRetry = null;
    membershipRetryDelayMs = undefined;
    acknowledged = [];
    subscribed = [];
    membershipGeneration += 1;
    for (const agentId of desired) cancelCatchUp(agentId);
    backgroundFill.reset();
  };

  const markConnected = () => {
    connected = true;
    membershipGeneration += 1;
    if (deliveryMode === "legacy") {
      acknowledged = desired;
      subscribed = desired;
      startSubscribedCatchUps();
    } else {
      void reconcileMembership();
    }
    backgroundFill.request();
  };

  const publishVisibleMembership = () => {
    const visible = visibleAgentIds();
    if (!connected || deliveryMode !== "selective") {
      const activeVisible = active ? visible : [];
      recentlyViewedAgentIds = activeVisible;
      commitDesiredMembership(activeVisible);
      return;
    }
    if (!active) return;
    commitDesiredMembership(selectHotAgentIds(visible));
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAgentTimelineStatus(agentId) {
      if (manualRetries.has(agentId)) return "retrying";
      if (visibilityCatchUpErrors.has(agentId)) return "error";
      if (!isDesired(agentId) || visibilityCatchUpPending.has(agentId)) return "pending";
      return "ready";
    },
    replaceVisibleAgentIds(sourceId, agentIds) {
      const normalized = normalizeAgentIds(agentIds);
      if (normalized.length === 0) sources.delete(sourceId);
      else sources.set(sourceId, normalized);
      publishVisibleMembership();
      backgroundFill.request();
    },
    setActive(nextActive) {
      if (active === nextActive) return;
      active = nextActive;
      publishVisibleMembership();
      backgroundFill.request();
    },
    setConnected(nextConnected, nextConnectionEpoch) {
      const transportReplaced =
        connected &&
        nextConnected &&
        nextConnectionEpoch !== undefined &&
        connectionEpoch !== undefined &&
        nextConnectionEpoch !== connectionEpoch;
      if (nextConnectionEpoch !== undefined) connectionEpoch = nextConnectionEpoch;
      if (transportReplaced) {
        ports.trace?.({ type: "connection", change: "transport-replaced", connectionEpoch });
        markDisconnected();
        markConnected();
        return;
      }
      if (connected === nextConnected) return;
      ports.trace?.({
        type: "connection",
        change: nextConnected ? "connected" : "disconnected",
        connectionEpoch,
      });
      if (nextConnected) markConnected();
      else markDisconnected();
    },
    setDeliveryMode(nextMode) {
      if (deliveryMode === nextMode) return;
      deliveryMode = nextMode;
      cancelMembershipRetry?.();
      cancelMembershipRetry = null;
      membershipRetryDelayMs = undefined;
      membershipNeedsRetry = false;
      membershipGeneration += 1;
      for (const agentId of desired) cancelCatchUp(agentId);
      const visible = active ? visibleAgentIds() : [];
      recentlyViewedAgentIds = visible;
      desired = visible;
      visibilityCatchUpPending.clear();
      visibilityCatchUpErrors.clear();
      manualRetries.clear();
      for (const agentId of desired) visibilityCatchUpPending.add(agentId);
      acknowledged = deliveryMode === "legacy" && connected ? desired : [];
      subscribed = acknowledged;
      notifyListeners();
      if (deliveryMode === "selective" && connected) void reconcileMembership();
      else if (connected) startSubscribedCatchUps();
      backgroundFill.request();
    },
    notifyAgentsChanged() {
      backgroundFill.request();
    },
    recoverGap(agentId, cursor) {
      if (!isDesired(agentId)) return;
      startCatchUp(agentId, {
        request: planTimelineCatchUpAfter({ epoch: cursor.epoch, seq: cursor.endSeq }),
        supersede: true,
      });
    },
    dispose() {
      disposed = true;
      backgroundFill.dispose();
      cancelMembershipRetry?.();
      cancelMembershipRetry = null;
      membershipNeedsRetry = false;
      membershipRetryDelayMs = undefined;
      sources.clear();
      membershipGeneration += 1;
      for (const agentId of desired) cancelCatchUp(agentId);
      desired = [];
      acknowledged = [];
      subscribed = [];
      recentlyViewedAgentIds = [];
      visibilityCatchUpPending.clear();
      visibilityCatchUpErrors.clear();
      manualRetries.clear();
      notifyListeners();
      listeners.clear();
    },
    retryVisibleAgentTimeline,
  };
}
