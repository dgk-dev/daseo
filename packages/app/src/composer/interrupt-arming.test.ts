import { describe, expect, it } from "vitest";
import {
  IDLE_INTERRUPT_ARMING,
  INTERRUPT_ARM_WINDOW_MS,
  isInterruptArmed,
  pressInterruptEscape,
  type InterruptArming,
} from "./interrupt-arming";

function press(
  arming: InterruptArming,
  now: number,
  overrides?: { consumed?: boolean; agentId?: string },
) {
  return pressInterruptEscape(arming, {
    now,
    agentId: overrides?.agentId ?? "agent-1",
    consumed: overrides?.consumed ?? false,
  });
}

describe("pressInterruptEscape", () => {
  it("does not interrupt on one Escape, and arms", () => {
    const first = press(IDLE_INTERRUPT_ARMING, 1_000);
    expect(first.interrupt).toBe(false);
    expect(isInterruptArmed(first.arming, { now: 1_000, agentId: "agent-1" })).toBe(true);
  });

  it("interrupts on a second Escape inside the window, then disarms", () => {
    const first = press(IDLE_INTERRUPT_ARMING, 1_000);
    const second = press(first.arming, 1_000 + INTERRUPT_ARM_WINDOW_MS);
    expect(second.interrupt).toBe(true);
    expect(second.arming).toEqual(IDLE_INTERRUPT_ARMING);
  });

  it("does not interrupt on a second Escape outside the window; that press arms again", () => {
    const first = press(IDLE_INTERRUPT_ARMING, 1_000);
    const late = press(first.arming, 1_000 + INTERRUPT_ARM_WINDOW_MS + 1);
    expect(late.interrupt).toBe(false);
    expect(late.arming).toEqual({
      status: "armed",
      agentId: "agent-1",
      armedAt: 1_000 + INTERRUPT_ARM_WINDOW_MS + 1,
    });
  });

  it("never arms or counts an Escape something else consumed (overlay, autocomplete, composition)", () => {
    const consumed = press(IDLE_INTERRUPT_ARMING, 1_000, { consumed: true });
    expect(consumed.interrupt).toBe(false);
    expect(consumed.arming).toEqual(IDLE_INTERRUPT_ARMING);

    const armed = press(IDLE_INTERRUPT_ARMING, 1_000).arming;
    const closesMenu = press(armed, 1_200, { consumed: true });
    expect(closesMenu.interrupt).toBe(false);
    expect(closesMenu.arming).toEqual(IDLE_INTERRUPT_ARMING);
    expect(press(closesMenu.arming, 1_400).interrupt).toBe(false);
  });

  it("does not carry an armed Escape over to another agent", () => {
    const armed = press(IDLE_INTERRUPT_ARMING, 1_000).arming;
    const other = press(armed, 1_100, { agentId: "agent-2" });
    expect(other.interrupt).toBe(false);
    expect(isInterruptArmed(other.arming, { now: 1_100, agentId: "agent-2" })).toBe(true);
  });
});
