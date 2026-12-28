import { getResidentBrowserWebview } from "@/desktop/browser/resident-webviews";
import { isPointerHeld } from "./press-guard";

// Daseo delta 190. Chromium draws an embedded page only as far as the app window reaches, plus 30%:
// a 1280x1500 tab in a 1050 px high window had no pixels below 1365, so its picture was cut. The
// reach is the window's rectangle carried through the element's CSS transform, so a transform that
// squeezes the tab makes Chromium draw all of it. The page itself notices nothing: its size, its
// layout, and its device pixel ratio stay (measured with Electron 45.8.2, up to 3840x2160).
//
// A parked tab is behind a 1x1 surface, where no transform shows. A tab the person has open would be
// seen squeezed, so its surface is held as a still by a view transition of that one element, which
// left every pixel of the app window as it was.

/** Chromium's overdraw on each side of the window's reach (RemoteFrameView). */
const DRAWN_MARGIN = 0.15;

// Both columns are nearly parallel, so the window's rectangle covers over ten times its own size of
// the page, and the longer one has length 1, which keeps the page drawn at its full resolution
// (a plain scale(0.1) blurs the text).
const SQUEEZE = "matrix(0.6, 0.8, 0.6, 0.7, 0, 0)";
const STILL_NAME = "paseo-browser-still";
const MAX_STILL_MS = 60_000;
/** A still tab takes no mouse: a selection the person is dragging in it is let go first. */
const POINTER_WAIT_MS = 1_500;

interface Reach {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Whether Chromium draws all of a tab at this place in the app window. */
export function isTabDrawnWhole(tab: Reach, appWindow: { width: number; height: number }): boolean {
  const covers = (start: number, length: number, reach: number) =>
    length <= reach * (1 + 2 * DRAWN_MARGIN) && start >= -reach * DRAWN_MARGIN;
  return (
    covers(tab.left, tab.width, appWindow.width) && covers(tab.top, tab.height, appWindow.height)
  );
}

interface Drawing {
  users: number;
  ready: Promise<void>;
  restore: () => Promise<void>;
}

const drawings = new WeakMap<HTMLElement, Drawing>();

/** Runs `capture` with every part of the tab drawn. */
export async function withWholeTabDrawn<T>(
  browserId: string,
  capture: () => Promise<T>,
): Promise<T> {
  const webview = getResidentBrowserWebview(browserId);
  if (!webview) return capture();
  let drawing = drawings.get(webview);
  if (!drawing) {
    const appWindow = { width: window.innerWidth, height: window.innerHeight };
    if (isTabDrawnWhole(webview.getBoundingClientRect(), appWindow)) return capture();
    drawing = startDrawing(webview);
    drawings.set(webview, drawing);
  }
  drawing.users += 1;
  try {
    await drawing.ready;
    return await capture();
  } finally {
    drawing.users -= 1;
    if (drawing.users === 0) {
      drawings.delete(webview);
      await drawing.restore();
    }
  }
}

function startDrawing(webview: HTMLElement): Drawing {
  const surface = webview.parentElement;
  const squeeze = () => {
    // From the surface's own corner: a tab scrolled in its pane starts outside of it, and squeezed
    // from there none of it would be left on the surface, which ends its drawing altogether.
    const from = webview.getBoundingClientRect();
    const corner = surface?.getBoundingClientRect() ?? from;
    webview.style.transformOrigin = "0 0";
    webview.style.transform = `translate(${corner.left - from.left}px, ${corner.top - from.top}px) ${SQUEEZE}`;
  };
  const release = () => {
    webview.style.transformOrigin = "";
    webview.style.transform = "";
  };
  const presented = surface?.getAttribute("aria-hidden") === "false";
  if (!surface || !presented) {
    squeeze();
    return { users: 0, ready: Promise.resolve(), restore: async () => release() };
  }
  let still: Still | null = null;
  const start = async () => {
    const deadline = performance.now() + POINTER_WAIT_MS;
    while (isPointerHeld() && performance.now() < deadline) await delay(50);
    still = holdStill(surface, squeeze);
    await still.ready;
  };
  const ready = start();
  return {
    users: 0,
    ready,
    restore: async () => {
      release();
      // The tab is back in its place on screen before the still goes away.
      await nextFrames();
      still?.end();
    },
  };
}

type ScopedViewTransitionElement = HTMLElement & {
  startViewTransition?: (update: () => void) => ViewTransition;
};

interface Still {
  ready: Promise<void>;
  end: () => void;
}

/** Shows the surface as it is now while `change` alters what is below. */
function holdStill(surface: ScopedViewTransitionElement, change: () => void): Still {
  // Without it the tab would be seen squeezed; the picture then says it is cut.
  if (!surface.startViewTransition) return { ready: Promise.resolve(), end: () => {} };
  const id = surface.dataset.paseoBrowserSurface ?? "";
  const scope = `[data-paseo-browser-surface=${JSON.stringify(id)}]`;
  const part = (name: string) => `${scope}::view-transition-${name}(${STILL_NAME})`;
  const style = document.createElement("style");
  style.textContent = [
    `${scope}{view-transition-name:${STILL_NAME}}`,
    `${scope}::view-transition{pointer-events:none}`,
    // An animation that changes nothing keeps the transition, and with it the still, alive.
    `${part("group")}{animation:${STILL_NAME} ${MAX_STILL_MS}ms}`,
    `${part("old")},${part("new")}{animation:none;mix-blend-mode:normal}`,
    // The live tab stays drawn behind the still: the compositor passes over what is fully transparent.
    `${part("old")}{opacity:1;z-index:1}`,
    `${part("new")}{opacity:1;z-index:0}`,
    `@keyframes ${STILL_NAME}{from,to{outline-color:transparent}}`,
  ].join("\n");
  document.head.appendChild(style);
  const transition = surface.startViewTransition(change);
  void transition.finished.catch(() => undefined).finally(() => style.remove());
  return {
    ready: transition.ready.then(
      () => undefined,
      () => undefined,
    ),
    end: () => transition.skipTransition(),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Two frames, or a moment for a window that draws none. */
function nextFrames(): Promise<void> {
  const drawn = new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
  return Promise.race([drawn, delay(100)]);
}
