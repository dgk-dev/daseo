import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type TimelineClient = Pick<DaemonClient, "fetchAgentTimeline">;
type TimelineRequest = NonNullable<Parameters<TimelineClient["fetchAgentTimeline"]>[1]>;
type TimelinePage = Awaited<ReturnType<TimelineClient["fetchAgentTimeline"]>>;

export interface TimelineFetchOptions {
  /** Asked when the page arrives, before it reaches the store; false drops the page. */
  mayApply?: () => boolean;
}

const inFlightByClient = new WeakMap<object, Map<string, Promise<TimelinePage>>>();
/** By request id, the pages in flight that may have to be dropped on arrival. */
const applyRulesByClient = new WeakMap<object, Map<string, (page: TimelinePage) => boolean>>();
let nextRequestToken = 0;

function getOrCreate<Value>(
  byClient: WeakMap<object, Map<string, Value>>,
  client: object,
): Map<string, Value> {
  const existing = byClient.get(client);
  if (existing) return existing;
  const created = new Map<string, Value>();
  byClient.set(client, created);
  return created;
}

/**
 * COMPAT(timelineOverflowTail): added in v0.5.211, remove after 2027-07-01. An older daemon ignores
 * `overflow` and answers the oldest missing page. The sync replaces it with the latest tail at once,
 * so drawing it first would move the chat twice.
 */
function isOldestMissingPage(page: TimelinePage): boolean {
  return page.direction === "after" && page.hasNewer && !page.reset && !page.error;
}

export function fetchAgentTimelineOnce(
  client: TimelineClient,
  agentId: string,
  request: TimelineRequest,
  options: TimelineFetchOptions = {},
): Promise<TimelinePage> {
  const inFlight = getOrCreate(inFlightByClient, client);
  const key = `${agentId}:${JSON.stringify(request)}`;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const { mayApply } = options;
  const wantsLatest = request.overflow === "tail";
  const rules = getOrCreate(applyRulesByClient, client);
  let requestId: string | undefined;
  if (mayApply || wantsLatest) {
    nextRequestToken += 1;
    requestId = `timeline-${Date.now().toString(36)}-${nextRequestToken}`;
    rules.set(
      requestId,
      (page) => (mayApply?.() ?? true) && !(wantsLatest && isOldestMissingPage(page)),
    );
  }

  const fetch = client.fetchAgentTimeline(agentId, requestId ? { ...request, requestId } : request);
  inFlight.set(key, fetch);
  const clear = () => {
    if (inFlight.get(key) === fetch) inFlight.delete(key);
    if (requestId) rules.delete(requestId);
  };
  void fetch.then(clear, clear);
  return fetch;
}

/** Whether an arriving page may change the chat. Pages requested elsewhere always may. */
export function mayApplyTimelinePage(client: object, page: TimelinePage): boolean {
  return applyRulesByClient.get(client)?.get(page.requestId)?.(page) ?? true;
}
