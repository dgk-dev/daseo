import type { DesktopBrowserAutoCloseLogEntry, DesktopHostBridge } from "@/desktop/host";
import { getBrowserRecord, useBrowserStore } from "@/desktop/browser/store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import {
  collectAllPanes,
  collectAllTabs,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-actions";
import { useBrowserProvenanceStore } from "./index";
import {
  decideBrowserAutoClose,
  isAutoCloseBlocked,
  type BrowserAutoCloseDecision,
  type CreatorAgentStatus,
} from "./auto-close";

/** How often the sweep runs, and how soon after the app connects to a daemon. */
export const BROWSER_AUTO_CLOSE_SWEEP_MS = 10 * 60_000;
export const BROWSER_AUTO_CLOSE_FIRST_SWEEP_MS = 2 * 60_000;
/** Delta 175: how soon after an agent's work ended its tabs are swept; several ends share one. */
export const BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS = 10_000;
/** A rehearsal `would close` line repeats at most this often per tab. */
export const BROWSER_AUTO_CLOSE_REHEARSAL_LOG_MS = 24 * 60 * 60_000;
const CREATOR_LOOKUP_TIMEOUT_MS = 10_000;

/** The agent fields the sweep reads from the daemon. */
export interface BrowserAutoCloseCreatorSnapshot {
  status: string;
  archivedAt?: string | null;
  backgroundWaits?: { pending: number };
  labels?: Record<string, string>;
  createdAt?: string;
  lastUserMessageAt?: string | null;
}

// The daemon labels the agent of a scheduled run with these (schedule/service.ts).
const SCHEDULE_RUN_LABEL = "paseo.schedule-run";
// The run's own prompt is recorded within moments of the agent's creation. A later message means
// somebody went on working with the agent, so it is no longer just a finished run.
const SCHEDULE_PROMPT_WINDOW_MS = 60_000;

export interface BrowserAutoCloseSweepPorts {
  serverId: string;
  /** Null when the daemon has no such agent; throws when it could not be asked. */
  fetchAgent(agentId: string): Promise<BrowserAutoCloseCreatorSnapshot | null>;
  /** Whether an agent this one started is still working; a lead waiting for it is not done. */
  hasWorkingSubagents?(agentId: string): Promise<boolean>;
  /** Delta 175: calls back when an agent was archived, deleted, or stopped working. */
  onAgentDone?(listener: (agentId: string) => void): () => void;
  getBrowserHost(): DesktopHostBridge["browser"] | undefined;
  /** Closes one tab the way browser_close_tab does. */
  closeTab(input: { workspaceKey: string; tabId: string; browserId: string }): Promise<void>;
  now?: () => number;
}

interface SweepCandidate {
  workspaceKey: string;
  workspaceId: string;
  tabId: string;
  browserId: string;
  creatorAgentId: string;
  decision: Extract<BrowserAutoCloseDecision, { close: true }>;
}

export interface BrowserAutoCloseSweepResult {
  mode: "off" | "rehearse" | "on" | "skipped";
  wouldClose: string[];
  closed: string[];
}

export function isWorkingSnapshot(snapshot: BrowserAutoCloseCreatorSnapshot): boolean {
  return (
    snapshot.status === "running" ||
    snapshot.status === "initializing" ||
    (snapshot.backgroundWaits?.pending ?? 0) > 0
  );
}

/** Whether an agent update says its work is over: archived, or a scheduled run that ended. */
export function isFinishedCreatorUpdate(snapshot: BrowserAutoCloseCreatorSnapshot): boolean {
  const { kind } = creatorStatusFromSnapshot(snapshot);
  return kind === "archived" || kind === "finished";
}

export function creatorStatusFromSnapshot(
  snapshot: BrowserAutoCloseCreatorSnapshot | null,
): CreatorAgentStatus {
  if (!snapshot) return { kind: "missing" };
  if (snapshot.archivedAt) return { kind: "archived" };
  const running = isWorkingSnapshot(snapshot);
  if (!running && isUntouchedScheduleRun(snapshot)) return { kind: "finished" };
  return { kind: "active", running };
}

function isUntouchedScheduleRun(snapshot: BrowserAutoCloseCreatorSnapshot): boolean {
  if (!snapshot.labels?.[SCHEDULE_RUN_LABEL]) return false;
  const createdAt = Date.parse(snapshot.createdAt ?? "");
  const lastMessageAt = Date.parse(snapshot.lastUserMessageAt ?? "");
  return lastMessageAt - createdAt < SCHEDULE_PROMPT_WINDOW_MS;
}

/**
 * Daseo delta 98: one pass of the agent-tab auto-close over this daemon's workspaces. Reads
 * provenance and layouts here, asks the daemon about each creator agent and main about live
 * state, then logs (`rehearse`) or closes (`on`) what is due. Anything that cannot be read keeps
 * its tab. Every tab it closes is re-checked right before closing and goes to the workspace's
 * recently closed list.
 */
export class BrowserAutoCloseSweeper {
  private readonly now: () => number;
  private readonly rehearsalLoggedAt = new Map<string, number>();
  private running = false;
  /** E2E seam from main; undefined in production. */
  private archivedGraceMs: number | undefined;

  public constructor(private readonly ports: BrowserAutoCloseSweepPorts) {
    this.now = ports.now ?? Date.now;
  }

  public async sweep(): Promise<BrowserAutoCloseSweepResult> {
    const skipped: BrowserAutoCloseSweepResult = { mode: "skipped", wouldClose: [], closed: [] };
    const browserHost = this.ports.getBrowserHost();
    if (
      this.running ||
      !browserHost?.autoCloseCheck ||
      !useWorkspaceLayoutStore.persist.hasHydrated() ||
      !useBrowserStore.persist.hasHydrated() ||
      !useBrowserProvenanceStore.persist.hasHydrated()
    ) {
      return skipped;
    }
    this.running = true;
    try {
      useBrowserProvenanceStore.getState().prune();
      const policy = await browserHost.autoCloseCheck([]);
      if (!policy || policy.mode === "off") {
        return { ...skipped, mode: policy ? "off" : "skipped" };
      }
      const afterMs = policy.afterHours * 3_600_000;
      this.archivedGraceMs = policy.archivedGraceMs;
      const candidates = await this.findCandidates(afterMs);
      if (candidates.length === 0) {
        return { mode: policy.mode, wouldClose: [], closed: [] };
      }
      const check = await browserHost.autoCloseCheck(candidates.map((c) => c.browserId));
      if (!check || check.mode === "off") {
        return { ...skipped, mode: check ? "off" : "skipped" };
      }
      const due = candidates.filter((candidate) => !isBlocked(candidate, check.blockers));
      if (check.mode === "rehearse") {
        return { mode: "rehearse", wouldClose: await this.logRehearsal(due), closed: [] };
      }
      return { mode: "on", wouldClose: [], closed: await this.closeDue(due, afterMs) };
    } catch (error) {
      console.warn("[browser-auto-close] sweep failed; nothing closed", error);
      return skipped;
    } finally {
      this.running = false;
    }
  }

  private async findCandidates(afterMs: number): Promise<SweepCandidate[]> {
    const pending: Array<Omit<SweepCandidate, "decision">> = [];
    const provenance = useBrowserProvenanceStore.getState();
    const layouts = useWorkspaceLayoutStore.getState().layoutByWorkspace;
    const prefix = `${this.ports.serverId}:`;
    for (const [workspaceKey, layout] of Object.entries(layouts)) {
      if (!workspaceKey.startsWith(prefix)) continue;
      const workspaceId = workspaceKey.slice(prefix.length);
      const selected = selectedTabIds(layout);
      for (const tab of collectAllTabs(layout.root)) {
        if (tab.target.kind !== "browser" || selected.has(tab.tabId)) continue;
        const record = provenance.provenanceByBrowserId[tab.target.browserId];
        if (record?.openedBy !== "agent" || !record.creatorAgentId || record.humanTouched) {
          continue;
        }
        pending.push({
          workspaceKey,
          workspaceId,
          tabId: tab.tabId,
          browserId: tab.target.browserId,
          creatorAgentId: record.creatorAgentId,
        });
      }
    }
    const creators = await this.lookUpCreators(new Set(pending.map((c) => c.creatorAgentId)));
    const now = this.now();
    return pending.flatMap((candidate): SweepCandidate[] => {
      const decision = decideBrowserAutoClose({
        state: useBrowserProvenanceStore.getState(),
        tab: { browserId: candidate.browserId, focusedInPane: false },
        creator: creators.get(candidate.creatorAgentId) ?? { kind: "unknown" },
        now,
        afterMs,
        ...(this.archivedGraceMs !== undefined ? { archivedGraceMs: this.archivedGraceMs } : {}),
      });
      return decision.close ? [{ ...candidate, decision }] : [];
    });
  }

  private async lookUpCreators(agentIds: Set<string>): Promise<Map<string, CreatorAgentStatus>> {
    const statuses = new Map<string, CreatorAgentStatus>();
    for (const agentId of agentIds) {
      try {
        statuses.set(
          agentId,
          await withTimeout(this.lookUpCreator(agentId), CREATOR_LOOKUP_TIMEOUT_MS),
        );
      } catch {
        statuses.set(agentId, { kind: "unknown" });
      }
    }
    return statuses;
  }

  private async lookUpCreator(agentId: string): Promise<CreatorAgentStatus> {
    const status = creatorStatusFromSnapshot(await this.ports.fetchAgent(agentId));
    if (status.kind !== "finished") return status;
    const working = (await this.ports.hasWorkingSubagents?.(agentId)) ?? true;
    return working ? { kind: "active", running: true } : status;
  }

  private async logRehearsal(due: SweepCandidate[]): Promise<string[]> {
    const now = this.now();
    const fresh = due.filter(
      (candidate) =>
        now - (this.rehearsalLoggedAt.get(candidate.browserId) ?? -Infinity) >=
        BROWSER_AUTO_CLOSE_REHEARSAL_LOG_MS,
    );
    for (const candidate of fresh) this.rehearsalLoggedAt.set(candidate.browserId, now);
    if (fresh.length > 0) {
      await this.ports
        .getBrowserHost()
        ?.recordAutoClose?.(fresh.map((candidate) => logEntry("would-close", candidate)));
    }
    return due.map((candidate) => candidate.browserId);
  }

  private async closeDue(due: SweepCandidate[], afterMs: number): Promise<string[]> {
    const closed: string[] = [];
    const browserHost = this.ports.getBrowserHost();
    for (const found of due) {
      // Re-checked one at a time right before closing: a person may have shown or used the tab, an
      // agent may have commanded it, or its creator may be at work again, since the sweep started.
      // The creator is asked first, so nothing is awaited between the last check and the close.
      const creators = await this.lookUpCreators(new Set([found.creatorAgentId]));
      const creator = creators.get(found.creatorAgentId) ?? { kind: "unknown" };
      const decision = this.decideNow(found, creator, afterMs);
      if (!decision.close) continue;
      const candidate = { ...found, decision };
      const live = await browserHost?.autoCloseCheck?.([candidate.browserId]);
      if (!live || live.mode !== "on" || isBlocked(candidate, live.blockers)) continue;
      if (!this.decideNow(candidate, creator, afterMs).close) continue;
      const record = getBrowserRecord(candidate.browserId);
      await this.ports.closeTab(candidate);
      useBrowserProvenanceStore.getState().recordClosed({
        workspaceKey: candidate.workspaceKey,
        entry: {
          browserId: candidate.browserId,
          url: record?.url ?? "",
          title: record?.title ?? "",
          closedAt: this.now(),
          reason: candidate.decision.reason,
        },
      });
      await browserHost?.recordAutoClose?.([logEntry("closed", candidate, record?.url)]);
      closed.push(candidate.browserId);
    }
    return closed;
  }

  private decideNow(
    candidate: SweepCandidate,
    creator: CreatorAgentStatus,
    afterMs: number,
  ): BrowserAutoCloseDecision {
    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[candidate.workspaceKey];
    const stillOpen =
      layout !== undefined &&
      collectAllTabs(layout.root).some(
        (tab) =>
          tab.tabId === candidate.tabId &&
          tab.target.kind === "browser" &&
          tab.target.browserId === candidate.browserId,
      );
    if (!layout || !stillOpen) return { close: false, keep: "unknown-origin" };
    return decideBrowserAutoClose({
      state: useBrowserProvenanceStore.getState(),
      tab: {
        browserId: candidate.browserId,
        focusedInPane: selectedTabIds(layout).has(candidate.tabId),
      },
      creator,
      now: this.now(),
      afterMs,
      ...(this.archivedGraceMs !== undefined ? { archivedGraceMs: this.archivedGraceMs } : {}),
    });
  }
}

function isBlocked(candidate: SweepCandidate, blockers: Record<string, string | null>): boolean {
  const provenance = useBrowserProvenanceStore.getState().provenanceByBrowserId;
  return isAutoCloseBlocked({
    blocker: blockers[candidate.browserId],
    reason: candidate.decision.reason,
    keepOpen: provenance[candidate.browserId]?.keepOpen !== undefined,
  });
}

/** Whether the agent opened a tab that no person has seen and that is still recorded. */
function hasUnseenTabs(agentId: string): boolean {
  return Object.values(useBrowserProvenanceStore.getState().provenanceByBrowserId).some(
    (tab) => tab.openedBy === "agent" && tab.creatorAgentId === agentId && !tab.humanTouched,
  );
}

/** The selected tab of every pane: any of them may be on screen. */
function selectedTabIds(layout: WorkspaceLayout): Set<string> {
  return new Set(
    collectAllPanes(layout.root).flatMap((pane) => (pane.focusedTabId ? [pane.focusedTabId] : [])),
  );
}

function logEntry(
  action: DesktopBrowserAutoCloseLogEntry["action"],
  candidate: SweepCandidate,
  url = getBrowserRecord(candidate.browserId)?.url,
): DesktopBrowserAutoCloseLogEntry {
  return {
    action,
    browserId: candidate.browserId,
    workspaceId: candidate.workspaceId,
    reason: candidate.decision.reason,
    creatorAgentId: candidate.creatorAgentId,
    idleHours: candidate.decision.idleHours,
    host: hostOf(url),
  };
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Runs the sweep two minutes after mount and then every ten minutes until unmounted, and soon
 * after an agent with open unseen tabs is done (delta 175). Main may shorten the first two for an
 * E2E run (`sweepIntervalMs`).
 */
export function mountBrowserAutoCloseSweeper(ports: BrowserAutoCloseSweepPorts): () => void {
  const sweeper = new BrowserAutoCloseSweeper(ports);
  let stopped = false;
  let first: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let afterAgentDone: ReturnType<typeof setTimeout> | undefined;
  let sweeps: Promise<unknown> = Promise.resolve();
  // One after another: a sweep asked for while one runs would otherwise be skipped.
  const run = () => {
    sweeps = sweeps.then(() => (stopped ? undefined : sweeper.sweep()));
  };
  const stopWatching = ports.onAgentDone?.((agentId) => {
    if (stopped || afterAgentDone || !hasUnseenTabs(agentId)) return;
    afterAgentDone = setTimeout(() => {
      afterAgentDone = undefined;
      run();
    }, BROWSER_AUTO_CLOSE_AGENT_DONE_SWEEP_MS);
  });
  const schedule = (overrideMs: number | undefined) => {
    if (stopped) return;
    first = setTimeout(run, overrideMs ?? BROWSER_AUTO_CLOSE_FIRST_SWEEP_MS);
    interval = setInterval(run, overrideMs ?? BROWSER_AUTO_CLOSE_SWEEP_MS);
  };
  void Promise.resolve(ports.getBrowserHost()?.autoCloseCheck?.([]))
    .then((policy) => schedule(policy?.sweepIntervalMs))
    .catch(() => schedule(undefined));
  return () => {
    stopped = true;
    stopWatching?.();
    if (afterAgentDone) clearTimeout(afterAgentDone);
    if (first) clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}
