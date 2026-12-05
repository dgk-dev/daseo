/**
 * Daseo delta 157: Escape interrupts a running agent only on the second press. The first press
 * arms the interrupt and the composer hint line shows `esc again to interrupt`; a second press
 * inside the window interrupts. The interrupt button stays one press.
 *
 * Pure: the caller passes the clock, so tests drive time directly.
 */
export const INTERRUPT_ARM_WINDOW_MS = 2_000;

export type InterruptArming =
  | { status: "idle" }
  | { status: "armed"; agentId: string; armedAt: number };

export const IDLE_INTERRUPT_ARMING: InterruptArming = { status: "idle" };

export interface InterruptEscapeInput {
  now: number;
  agentId: string;
  /**
   * Something else took this Escape: an open menu, lightbox, modal, autocomplete, dictation,
   * or IME composition. It never arms or counts, and it clears an armed interrupt.
   */
  consumed: boolean;
  windowMs?: number;
}

export interface InterruptEscapeResult {
  arming: InterruptArming;
  interrupt: boolean;
}

export function isInterruptArmed(
  arming: InterruptArming,
  input: { now: number; agentId: string; windowMs?: number },
): boolean {
  if (arming.status !== "armed" || arming.agentId !== input.agentId) return false;
  const elapsed = input.now - arming.armedAt;
  return elapsed >= 0 && elapsed <= (input.windowMs ?? INTERRUPT_ARM_WINDOW_MS);
}

/** One Escape while the agent runs: arm on the first press, interrupt on the second. */
export function pressInterruptEscape(
  arming: InterruptArming,
  input: InterruptEscapeInput,
): InterruptEscapeResult {
  if (input.consumed) return { arming: IDLE_INTERRUPT_ARMING, interrupt: false };
  if (isInterruptArmed(arming, input)) {
    return { arming: IDLE_INTERRUPT_ARMING, interrupt: true };
  }
  return {
    arming: { status: "armed", agentId: input.agentId, armedAt: input.now },
    interrupt: false,
  };
}
