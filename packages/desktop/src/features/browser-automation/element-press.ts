import type { ActionabilityResult, ActionableTarget, ActionScroll } from "./actionability.js";
import { waitForActionableRefTarget } from "./actionability.js";
import { dispatchFocusIsolatedClick } from "./focus-isolated-input.js";
import type { InputEffect } from "./input-effect.js";
import type { PressOutcome, PressRefusal } from "./press-guard.js";
import type { TabContents } from "./service.js";
import type { BrowserRefTarget } from "./snapshot-engine.js";
import { planClick, planDrag, type CdpInputStep, type ClickInputOptions } from "./trusted-input.js";

// Daseo delta 187. A click is real mouse input in every tab, pressed only where the hit test says
// the element is, and only in a moment the person leaves free (press-guard.ts). Everything else
// keeps the page-made events of before, and the result says so when it can matter.

/** Real mouse input for one tab. Absent when the setting `browser.realClicks` is off. */
export interface RealPress {
  waitForQuiet(timeoutMs: number): Promise<boolean>;
  /** `frameId` sends the steps into that frame of another process, in its own coordinates. */
  run(steps: CdpInputStep[], frameId?: number): Promise<PressOutcome>;
}

/** Why a click was page-made: the person was busy, or the element cannot take a real press. */
export type PageMadeReason = PressRefusal | "clipped" | "select" | "moving";

export const PRESS_WAIT_MS = 1_500;

const PERSON_REASONS: ReadonlySet<PageMadeReason> = new Set([
  "typing",
  "composing",
  "pointer",
  "other-page",
  "unavailable",
]);

const REASON_TEXT: Record<Exclude<PageMadeReason, "moving">, string> = {
  typing: "the owner was typing in the app",
  composing: "the owner was typing in the app",
  pointer: "the owner was using the mouse in the app",
  "other-page": "the owner is in another browser tab",
  unavailable: "the app window did not answer",
  clipped: "a real click there would not reach the element itself",
  select: "a real click would open the list on the owner's screen; use browser_select",
};

/**
 * What the result adds about a page-made click: always when the person was the reason (a retry can
 * be real), else only when nothing came of it.
 */
export function describePageMadeClick(
  reason: PageMadeReason | null,
  effect: InputEffect | null,
): string | null {
  if (!reason) return null;
  const nothingHappened = effect?.kind === "none" || effect?.kind === "focus";
  if (!PERSON_REASONS.has(reason) && !nothingHappened) return null;
  // The actionability note names this reason itself (VIA_NOTES).
  if (reason === "moving") return "a control that takes only real input ignores a page-made click";
  const hint = nothingHappened
    ? "; a control that takes only real input ignores it" +
      (PERSON_REASONS.has(reason) ? ", so click again in a moment" : "")
    : "";
  return `page-made click because ${REASON_TEXT[reason]}${hint}`;
}

/** The actionable element, looked for again when the wait for a free moment took time. */
export async function readyForPress(input: {
  contents: TabContents;
  refTarget: BrowserRefTarget;
}): Promise<ActionabilityResult> {
  const { contents, refTarget } = input;
  const look = () => waitForActionableRefTarget({ tab: contents, refTarget });
  const first = await look();
  if (!first.ok || first.target.pressMiss || !contents.realPress) return first;
  const askedAt = Date.now();
  await contents.realPress.waitForQuiet(PRESS_WAIT_MS);
  return Date.now() - askedAt < 50 ? first : look();
}

/** Clicks the element; `pageMade` tells why when it was not a real press. */
export async function clickElement(input: {
  contents: TabContents;
  refTarget: BrowserRefTarget;
  target: ActionableTarget;
  options: ClickInputOptions;
}): Promise<{ dispatched: boolean; pageMade: PageMadeReason | null }> {
  const { contents, refTarget, target, options } = input;
  let pageMade: PageMadeReason | null = target.pressMiss ?? null;
  if (contents.realPress && !pageMade) {
    const { pressFrame } = target;
    const outcome = await contents.realPress.run(
      planClick(pressFrame?.point ?? target.point, options),
      pressFrame?.frameId,
    );
    if (outcome.pressed) return { dispatched: true, pageMade: null };
    pageMade = outcome.reason;
  }
  // On the label when that is where the point is: a press on both would toggle twice.
  const { labelIndex } = target;
  const pressed =
    labelIndex === undefined
      ? refTarget.elementExpression
      : `((${refTarget.elementExpression})?.labels?.[${labelIndex}] ?? null)`;
  const dispatched = await dispatchFocusIsolatedClick(
    refTarget.page,
    pressed,
    target.framePoint,
    options,
  );
  return { dispatched, pageMade };
}

/**
 * Drags with the real mouse. Null when that cannot be done and the page-made drag has to: the
 * browser's own drag and drop (a native drag on the owner's screen), an element a press would
 * miss, both ends not on screen at once, or a person who leaves no room.
 */
export async function dragWithRealMouse(input: {
  contents: TabContents;
  source: BrowserRefTarget;
  target: BrowserRefTarget;
}): Promise<{ source: ActionableTarget; target: ActionableTarget } | null> {
  const { contents } = input;
  const { realPress } = contents;
  if (!realPress) return null;
  const look = async (refTarget: BrowserRefTarget, scroll: ActionScroll, timeoutMs: number) => {
    const found = await waitForActionableRefTarget({
      tab: contents,
      refTarget,
      pointerDelivered: true,
      scroll,
      timeoutMs,
    });
    return found.ok && !found.target.pressMiss ? found.target : null;
  };
  if (!(await realPress.waitForQuiet(PRESS_WAIT_MS))) return null;
  if (!(await look(input.source, "nearest", 2_000))) return null;
  // Bringing the drop target in may have moved the source; both are read where they are now.
  const target = await look(input.target, "nearest", 2_000);
  const source = target && (await look(input.source, "none", 200));
  if (!source || !target || source.dragsNatively) return null;
  if (source.pressFrame?.frameId !== target.pressFrame?.frameId) return null;
  const outcome = await realPress.run(
    planDrag(source.pressFrame?.point ?? source.point, target.pressFrame?.point ?? target.point),
    source.pressFrame?.frameId,
  );
  return outcome.pressed ? { source, target } : null;
}
