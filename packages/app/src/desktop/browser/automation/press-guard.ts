import { getDesktopHost } from "@/desktop/host";
import { getResidentBrowserWebview } from "@/desktop/browser/resident-webviews";

// Daseo delta 187. An agent's real click moves the keyboard into the clicked tab: Chromium focuses
// the page a mouse press lands in, whoever sent it. Main brackets every press with this guard,
// which gives the keyboard back about a millisecond later and keeps the app from noticing: a
// composer that saw its blur would close its popover. It is refused outright while the person
// types, composes a syllable, or holds a mouse button, because what they do in that millisecond
// would be lost (measured: a Hangul syllable in composition falls apart into its letters).
//
// `document.hasFocus()` is the only truthful signal of where the keyboard is; Electron's own
// `isFocused()` stays true for a tab under focus emulation. Focus given back before the page has
// taken it does nothing, so it is given back in a task after the window's blur, not inside it.

export type PressRefusal = "typing" | "composing" | "pointer" | "other-page";
export type PressGuardAnswer = { ok: true; ownPage: boolean } | { ok: false; reason: PressRefusal };

/** No key may have gone into the app for this long before a press. */
export const TYPING_QUIET_MS = 1_000;
/** Chromium can report the page's focus late; the guard looks once more after this long. */
const LATE_FOCUS_MS = 50;
const ABANDONED_MS = 3_000;
const FOCUS_EVENTS = ["blur", "focus", "focusin", "focusout"] as const;

interface ActiveGuard {
  token: string;
  previous: Element | null;
  webview: HTMLElement | null;
  hadFocus: boolean;
  leftAt: number | null;
  awayMs: number;
  timer: ReturnType<typeof setTimeout>;
}

let guard: ActiveGuard | null = null;
let lastKeyAt = Number.NEGATIVE_INFINITY;
let composingIn: EventTarget | null = null;
const heldPointers = new Set<number>();

function isWebview(element: Element | null): boolean {
  return element?.tagName === "WEBVIEW";
}

function refusal(browserId: string, windowFocused: boolean): PressRefusal | null {
  // A composition whose end was never reported (its field went away) does not count forever.
  if (composingIn !== null && composingIn === document.activeElement) return "composing";
  if (performance.now() - lastKeyAt < TYPING_QUIET_MS) return "typing";
  if (heldPointers.size > 0) return "pointer";
  const active = document.activeElement;
  // The person is in another tab's page. Its blur cannot be hidden from it, nor a composition seen.
  if (windowFocused && guard === null && isWebview(active) && active !== webviewOf(browserId)) {
    return "other-page";
  }
  return null;
}

function webviewOf(browserId: string): HTMLElement | null {
  return getResidentBrowserWebview(browserId);
}

function hasLeft(current: ActiveGuard): boolean {
  if (document.activeElement !== current.previous) return true;
  return current.hadFocus && !document.hasFocus();
}

function giveBack(): void {
  const current = guard;
  if (!current || !hasLeft(current)) return;
  const { previous } = current;
  if (previous instanceof HTMLElement && previous !== document.body && previous.isConnected) {
    previous.focus({ preventScroll: true });
    return;
  }
  // Nothing was focused (text selected in the transcript): the keyboard goes back to the app page.
  const active = document.activeElement;
  if (active instanceof HTMLElement && isWebview(active)) active.blur();
}

function closeGuard(): void {
  const current = guard;
  if (!current) return;
  giveBack();
  clearTimeout(current.timer);
  guard = null;
  // The app window itself lost focus meanwhile (Cmd+Tab): that blur was hidden with the others.
  // Read in a later task, once focus given back a moment ago has arrived.
  if (!current.hadFocus) return;
  setTimeout(() => {
    if (guard === null && !document.hasFocus() && !isWebview(document.activeElement)) {
      window.dispatchEvent(new FocusEvent("blur"));
    }
  }, 0);
}

/** Whether the person holds a mouse button down in the app. */
export function isPointerHeld(): boolean {
  return heldPointers.size > 0;
}

export function checkPress(browserId: string, windowFocused: boolean): PressGuardAnswer {
  const reason = refusal(browserId, windowFocused);
  return reason
    ? { ok: false, reason }
    : { ok: true, ownPage: guard === null && document.activeElement === webviewOf(browserId) };
}

export function beginPress(input: {
  browserId: string;
  token: string;
  windowFocused: boolean;
}): PressGuardAnswer {
  const answer = checkPress(input.browserId, input.windowFocused);
  if (!answer.ok || answer.ownPage) return answer;
  if (guard) {
    // Another press right behind the last one: the person's place is still the one to go back to.
    giveBack();
    clearTimeout(guard.timer);
  }
  guard = {
    token: input.token,
    previous: guard ? guard.previous : document.activeElement,
    hadFocus: guard ? guard.hadFocus : document.hasFocus(),
    webview: webviewOf(input.browserId),
    leftAt: null,
    awayMs: 0,
    timer: setTimeout(closeGuard, ABANDONED_MS),
  };
  return answer;
}

/** Resolves with how long the keyboard was away, once the late look is done. */
export async function endPress(token: string): Promise<{ awayMs: number; restored: boolean }> {
  const current = guard;
  if (!current || current.token !== token) return { awayMs: 0, restored: true };
  giveBack();
  await new Promise((resolve) => setTimeout(resolve, LATE_FOCUS_MS));
  // A press right behind this one, or the person, may have taken over meanwhile.
  if (guard !== current) return { awayMs: current.awayMs, restored: true };
  giveBack();
  const restored = !hasLeft(current);
  closeGuard();
  return { awayMs: current.awayMs, restored };
}

/** Whether the focus events of an element belong to a press that is being hidden. */
function belongsToPress(target: EventTarget | null, current: ActiveGuard): boolean {
  return (
    target === window ||
    target === document ||
    target === current.previous ||
    target === current.webview
  );
}

function watch(): () => void {
  const tasks = new MessageChannel();
  tasks.port1.addEventListener("message", giveBack);
  tasks.port1.start();

  const onFocusEvent = (event: Event): void => {
    const current = guard;
    if (!current || !belongsToPress(event.target, current)) return;
    event.stopImmediatePropagation();
    if (event.target !== window) return;
    if (event.type === "blur") {
      current.leftAt ??= performance.now();
      tasks.port2.postMessage(null);
    } else if (event.type === "focus" && current.leftAt !== null) {
      current.awayMs = Math.max(current.awayMs, performance.now() - current.leftAt);
      current.leftAt = null;
    }
  };
  // What the person does ends the hiding at once: the focus changes that follow are theirs.
  const onKey = (event: Event): void => {
    if (!event.isTrusted) return;
    lastKeyAt = performance.now();
    closeGuard();
  };
  const onPointerDown = (event: Event): void => {
    if (!event.isTrusted) return;
    heldPointers.add((event as PointerEvent).pointerId);
    closeGuard();
  };
  const onPointerUp = (event: Event): void => {
    heldPointers.delete((event as PointerEvent).pointerId);
  };
  const onCompositionStart = (event: Event): void => {
    composingIn = event.target;
  };
  const onCompositionUpdate = (event: Event): void => {
    // Some input methods start without compositionstart; an empty update does not end one.
    if ((event as CompositionEvent).data) composingIn = event.target;
  };
  const onCompositionEnd = (): void => {
    composingIn = null;
  };
  const listeners: Array<[string, (event: Event) => void]> = [
    ...FOCUS_EVENTS.map((type): [string, (event: Event) => void] => [type, onFocusEvent]),
    ["keydown", onKey],
    ["pointerdown", onPointerDown],
    ["pointerup", onPointerUp],
    ["pointercancel", onPointerUp],
    ["compositionstart", onCompositionStart],
    ["compositionupdate", onCompositionUpdate],
    ["compositionend", onCompositionEnd],
  ];
  // On the window and in the capture phase: ahead of React's root and every handler in the app.
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
    tasks.port1.close();
    if (guard) clearTimeout(guard.timer);
    guard = null;
    composingIn = null;
    lastKeyAt = Number.NEGATIVE_INFINITY;
    heldPointers.clear();
  };
}

interface PressGuardRequest {
  kind: "check" | "begin" | "end";
  browserId: string;
  token: string;
  windowFocused: boolean;
}

function readRequest(value: unknown): PressGuardRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, browserId, token, windowFocused } = value as Record<string, unknown>;
  if (kind !== "check" && kind !== "begin" && kind !== "end") return null;
  if (typeof browserId !== "string" || typeof token !== "string") return null;
  return { kind, browserId, token, windowFocused: windowFocused === true };
}

let uninstall: (() => void) | null = null;

/** Answers main's press requests for this window; installed once, for the window's life. */
export function installPressGuard(): void {
  const host = getDesktopHost();
  const answer = host?.browser?.answerPressGuard;
  if (uninstall || !answer || !host?.events?.on || typeof window === "undefined") return;
  uninstall = watch();
  void host.events.on("browser-press-guard", (payload) => {
    const request = readRequest(payload);
    if (!request) return;
    const { token, browserId, windowFocused } = request;
    if (request.kind === "end") {
      void endPress(token).then((ended) => answer({ token, ended }));
      return;
    }
    answer({
      token,
      answer: request.kind === "begin" ? beginPress(request) : checkPress(browserId, windowFocused),
    });
  });
}

/** Tests only. */
export function watchPressGuardForTest(): () => void {
  return watch();
}
