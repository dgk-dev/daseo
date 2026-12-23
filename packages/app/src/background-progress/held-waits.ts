import { useState } from "react";
import type { AgentBackgroundWaitsPayload } from "@getpaseo/protocol/messages";

/**
 * Between a wait's end and the turn it wakes, the host can count a wait as pending and list
 * nothing. For this long the last facts stand, so the line does not jump to the words of an older
 * extension and away again.
 */
export const HELD_WAITS_MS = 5_000;

interface HeldWaits {
  waits: AgentBackgroundWaitsPayload;
  /** When the facts went missing; null while they are current. */
  missingSince: number | null;
}

function hasFacts(waits: AgentBackgroundWaitsPayload): boolean {
  return Boolean(waits.items?.length || waits.lost?.length);
}

function nextHeldWaits(
  held: HeldWaits | null,
  waits: AgentBackgroundWaitsPayload | undefined,
  now: number,
): HeldWaits | null {
  if (!waits) return null;
  if (hasFacts(waits)) {
    return held?.waits === waits && held.missingSince === null
      ? held
      : { waits, missingSince: null };
  }
  // Nothing pending is an answer, not a gap; a later wait must not inherit these facts.
  if (waits.pending === 0 || !held) return null;
  return held.missingSince === null ? { ...held, missingSince: now } : held;
}

/** The waits to describe at `now`: the reported ones, or the last facts across a short gap. */
export function useHeldWaits<T extends AgentBackgroundWaitsPayload | undefined>(
  waits: T,
  now: number,
): T | AgentBackgroundWaitsPayload {
  const [held, setHeld] = useState<HeldWaits | null>(null);
  const next = nextHeldWaits(held, waits, now);
  // Adjusted while rendering, so no frame shows the gap.
  if (next !== held) setHeld(next);
  if (!next || next.missingSince === null) return waits;
  return now - next.missingSince < HELD_WAITS_MS ? next.waits : waits;
}
