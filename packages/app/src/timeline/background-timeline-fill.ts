/**
 * Brings open chats that are not on screen up to date before somebody presses them: one bounded
 * page at a time, most recently active first, at most `BACKGROUND_FILL_CHAT_LIMIT` chats. It holds
 * no subscription and never starts an agent, so opening a chat still catches up on its own; the
 * fill only decides what the first frame shows.
 */
export interface BackgroundFillChat {
  agentId: string;
  /**
   * Changes when the agent's status or update time does. Neither moves on every new row, so an
   * equal value lets a fill be skipped but never proves that the chat is current.
   */
  freshness: string;
  running: boolean;
}

export interface BackgroundTimelineFillPorts {
  /** Every open chat, most recently active first. */
  listChats(): BackgroundFillChat[];
  /** The host is reachable, the app is on screen, and the chat on screen is current. */
  canFill(): boolean;
  /** The chat has a live subscription, which keeps it current without a fill. */
  isSubscribed(agentId: string): boolean;
  /** `mayApply` is asked when the page arrives; false drops the page unread. */
  fill(agentId: string, mayApply: () => boolean): Promise<void>;
  schedule(task: () => void, delayMs: number): () => void;
}

export interface BackgroundTimelineFill {
  /** Something a fill depends on changed; looks for the next chat shortly. */
  request(): void;
  /** The chat caught up through its own subscription: a fill still in flight is older. */
  noteCurrent(agentId: string): void;
  /** The transport ended: every hidden chat may have missed rows since. */
  reset(): void;
  dispose(): void;
}

export const BACKGROUND_FILL_CHAT_LIMIT = 10;
/** Coalesces bursts of directory updates and leaves the UI thread free between two pages. */
export const BACKGROUND_FILL_DELAY_MS = 50;

export function createBackgroundTimelineFill(
  ports: BackgroundTimelineFillPorts,
): BackgroundTimelineFill {
  /** Freshness at each chat's last sync. */
  const synced = new Map<string, string>();
  /** Freshness at a failed fill: not tried again until it moves or the transport changes. */
  const failed = new Map<string, string>();
  /** A running chat is filled once per connection, and once more when it finishes. */
  const filledWhileRunning = new Set<string>();
  const syncGenerations = new Map<string, number>();
  let connection = 0;
  let filling = false;
  let disposed = false;
  let cancelScheduled: (() => void) | null = null;

  const needsFill = (chat: BackgroundFillChat): boolean => {
    if (synced.get(chat.agentId) === chat.freshness) return false;
    if (failed.get(chat.agentId) === chat.freshness) return false;
    return !chat.running || !filledWhileRunning.has(chat.agentId);
  };

  const fillNext = async (): Promise<void> => {
    if (disposed || filling || !ports.canFill()) return;
    const chat = ports
      .listChats()
      .filter((candidate) => !ports.isSubscribed(candidate.agentId))
      .slice(0, BACKGROUND_FILL_CHAT_LIMIT)
      .find(needsFill);
    if (!chat) return;

    const { agentId, freshness } = chat;
    const startedOn = connection;
    const generation = syncGenerations.get(agentId) ?? 0;
    const isLatest = () =>
      !disposed && connection === startedOn && (syncGenerations.get(agentId) ?? 0) === generation;
    filling = true;
    try {
      await ports.fill(agentId, isLatest);
      if (isLatest()) {
        synced.set(agentId, freshness);
        failed.delete(agentId);
        if (chat.running) filledWhileRunning.add(agentId);
      }
    } catch {
      // Nobody waits for a fill; pressing the chat reports its own error.
      if (isLatest()) failed.set(agentId, freshness);
    } finally {
      filling = false;
      request();
    }
  };

  const request = () => {
    if (disposed || filling || cancelScheduled) return;
    cancelScheduled = ports.schedule(() => {
      cancelScheduled = null;
      void fillNext();
    }, BACKGROUND_FILL_DELAY_MS);
  };

  return {
    request,
    noteCurrent(agentId) {
      syncGenerations.set(agentId, (syncGenerations.get(agentId) ?? 0) + 1);
      const chat = ports.listChats().find((candidate) => candidate.agentId === agentId);
      if (chat) synced.set(agentId, chat.freshness);
    },
    reset() {
      connection += 1;
      failed.clear();
      filledWhileRunning.clear();
    },
    dispose() {
      disposed = true;
      cancelScheduled?.();
      cancelScheduled = null;
    },
  };
}
