/**
 * Web only: the pointer press behind a drag, from the drag's start until the button is let go. A
 * drag can end earlier (Escape, lost window focus), and the rest of that press still belongs to
 * it: releasing is not a click on what lies below, and Escape, a held one included, is not a
 * shortcut.
 */
const CLICK_AFTER_RELEASE_MS = 50;

let escapeOwner: symbol | null = null;

export function hasActiveDragPress(): boolean {
  return escapeOwner !== null;
}

/** Call when a drag starts. Ends by itself; the result ends it early (the surface unmounted). */
export function beginDragPress(): () => void {
  const press = Symbol("drag-press");
  escapeOwner = press;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;

  const releaseEscape = () => {
    if (escapeOwner === press) escapeOwner = null;
  };
  const end = () => {
    releaseEscape();
    if (releaseTimer !== null) clearTimeout(releaseTimer);
    window.removeEventListener("click", swallowClick, true);
    window.removeEventListener("blur", releaseEscape);
    for (const type of RELEASE_EVENTS) window.removeEventListener(type, handleRelease, true);
    for (const type of PRESS_EVENTS) window.removeEventListener(type, end, true);
  };
  const swallowClick = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    end();
  };
  // The click comes right after the release.
  const handleRelease = () => {
    releaseEscape();
    releaseTimer ??= setTimeout(end, CLICK_AFTER_RELEASE_MS);
  };

  window.addEventListener("click", swallowClick, true);
  // The release may happen in another window, unseen here.
  window.addEventListener("blur", releaseEscape);
  for (const type of RELEASE_EVENTS) window.addEventListener(type, handleRelease, true);
  for (const type of PRESS_EVENTS) window.addEventListener(type, end, true);
  return end;
}

const RELEASE_EVENTS = ["mouseup", "touchend", "touchcancel"] as const;
const PRESS_EVENTS = ["mousedown", "touchstart"] as const;
