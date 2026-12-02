import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startEventLoopStallWatch } from "./event-loop-stall-watch.js";

function createLogger() {
  const warn = vi.fn();
  return { logger: { warn } as unknown as Logger, warn };
}

describe("event loop stall watch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("logs event_loop_stall once when a check runs more than 5 s late", () => {
    const { logger, warn } = createLogger();
    let clock = 0;
    const stop = startEventLoopStallWatch({ logger, now: () => clock });

    clock += 1_000;
    vi.advanceTimersByTime(1_000);
    expect(warn).not.toHaveBeenCalled();

    // The loop was blocked: the next 1 s check runs 7.5 s after the previous one.
    clock += 7_500;
    vi.advanceTimersByTime(1_000);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ stalledMs: 6_500, thresholdMs: 5_000 }),
      "event_loop_stall",
    );

    clock += 1_000;
    vi.advanceTimersByTime(1_000);
    expect(warn).toHaveBeenCalledTimes(1);
    stop();
  });

  test("a delay at or under the threshold is not logged", () => {
    const { logger, warn } = createLogger();
    let clock = 0;
    const stop = startEventLoopStallWatch({ logger, now: () => clock });

    clock += 6_000;
    vi.advanceTimersByTime(1_000);
    expect(warn).not.toHaveBeenCalled();
    stop();
  });
});
