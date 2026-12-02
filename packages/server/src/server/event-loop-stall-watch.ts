// Local fork (DASEO.md delta 153): the desktop app kills a daemon whose event loop stops answering
// for 12 s, and the 30 s runtime-metrics flush never runs inside such a stall, so stalls left no
// trace in the daemon log (2026-12-02: 6 kills, all silent). A 1 s timer that fires late by more
// than the threshold logs one `event_loop_stall` line as soon as the loop runs again.

import { performance } from "node:perf_hooks";
import type { Logger } from "pino";

export const EVENT_LOOP_STALL_CHECK_INTERVAL_MS = 1_000;
export const EVENT_LOOP_STALL_THRESHOLD_MS = 5_000;

export interface EventLoopStallWatchOptions {
  logger: Logger;
  intervalMs?: number;
  thresholdMs?: number;
  now?: () => number;
}

/** Starts the watch; the returned function stops it. */
export function startEventLoopStallWatch(options: EventLoopStallWatchOptions): () => void {
  const intervalMs = options.intervalMs ?? EVENT_LOOP_STALL_CHECK_INTERVAL_MS;
  const thresholdMs = options.thresholdMs ?? EVENT_LOOP_STALL_THRESHOLD_MS;
  const now = options.now ?? (() => performance.now());
  let last = now();
  const timer = setInterval(() => {
    const current = now();
    const stalledMs = Math.round(current - last - intervalMs);
    last = current;
    if (stalledMs > thresholdMs) {
      options.logger.warn(
        { stalledMs, thresholdMs, memory: process.memoryUsage() },
        "event_loop_stall",
      );
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
