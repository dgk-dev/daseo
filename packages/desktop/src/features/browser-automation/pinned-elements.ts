// Daseo delta 190. A full page is put together from pictures of one window after another, so what is
// fixed to the window would be in every one of them and cover the page there. Pages also fix a header
// only once they are scrolled, or insert a bar later (hdex.co.kr repeated its header at the top of
// every tile). What is pinned is therefore judged for each tile, after its scroll and paint.
//
// The page must look as it did before: only inline styles are touched, each is put back unless the
// page has changed it meanwhile, and a style attribute that was not there goes away again.

/** Which tile a picture is taken for. Of one window, everything belongs in the picture. */
export interface TilePlace {
  first: boolean;
  last: boolean;
}

export interface PinnedJudgement {
  /** Elements shown or hidden just now: the tab needs a new paint. */
  changed: number;
  /** Where the highest element fixed to the window's bottom begins, when it is shown. */
  bottomTop: number | null;
}

/** Distance between two looks at what covers the window; a chat button is about 50 px wide. */
const PROBE_STEP = 40;
const PROBE_STEP_INSIDE = 160;
const MAX_ANCHORS = 200;

const stateOf = (token: string) => `globalThis[${JSON.stringify(token)}]`;

export function installPinnedScript(token: string): string {
  return String.raw`(() => {
    const style = document.createElement('style');
    style.textContent = [
      ':root { overflow: auto !important; overflow-anchor: none !important; scroll-behavior: auto !important; scroll-snap-type: none !important; }',
      'body { overflow: visible !important; overflow-anchor: none !important; scroll-behavior: auto !important; scroll-snap-type: none !important; }',
      '::-webkit-scrollbar { display: none !important; }',
      // A bar that lets clicks through is found by its place on the window all the same.
      '* { pointer-events: auto !important; }'
    ].join(' ');
    document.documentElement.appendChild(style);

    const HIDDEN = { opacity: '0', 'transition-property': 'none' };
    // In the flow a sticky element takes the same place as a relative one: nothing jumps.
    const UNSTUCK = { position: 'relative', top: 'auto', right: 'auto', bottom: 'auto', left: 'auto' };
    const known = new Set();
    const held = new Map();
    const read = (element, name) => ({
      name,
      value: element.style.getPropertyValue(name),
      priority: element.style.getPropertyPriority(name),
    });
    const same = (left, right) => left.value === right.value && left.priority === right.priority;
    const put = (element, { name, value, priority }) => {
      if (value) element.style.setProperty(name, value, priority);
      else element.style.removeProperty(name);
    };

    const release = (element) => {
      const entry = held.get(element);
      if (!entry) return false;
      held.delete(element);
      const untouched = element.getAttribute('style') === entry.written;
      entry.before.forEach((before, index) => {
        if (!same(read(element, before.name), entry.ours[index])) return;
        // Shown again while nothing may fade: only then do its transitions come back.
        if (before.name === 'transition-property') getComputedStyle(element).opacity;
        put(element, before);
      });
      if (entry.attribute === null) {
        if (element.getAttribute('style') === '') element.removeAttribute('style');
      } else if (untouched && element.getAttribute('style') !== entry.attribute) {
        // The same style in the page's own spelling, which a selector may look at. A page can forbid
        // style attributes; then the spelling stays the browser's.
        const css = element.style.cssText;
        element.setAttribute('style', entry.attribute);
        if (element.style.cssText !== css) element.style.cssText = css;
      }
      return true;
    };
    const hold = (element, kind, wanted) => {
      const names = Object.keys(wanted);
      const entry = held.get(element);
      if (entry && entry.kind === kind && names.every((name, index) => same(read(element, name), entry.ours[index]))) return false;
      release(element);
      const attribute = element.getAttribute('style');
      const before = names.map((name) => read(element, name));
      for (const name of names) element.style.setProperty(name, wanted[name], 'important');
      held.set(element, {
        kind,
        attribute,
        before,
        ours: names.map((name) => read(element, name)),
        written: element.getAttribute('style'),
      });
      return true;
    };

    const above = (element) => element.assignedSlot || element.parentElement || element.getRootNode().host || null;
    const look = (element) => {
      const position = getComputedStyle(element).position;
      if (position === 'fixed' || position === 'sticky' || position === '-webkit-sticky') known.add(element);
    };
    const scan = (root) => {
      for (const element of root.querySelectorAll('*')) {
        look(element);
        if (element.shadowRoot) scan(element.shadowRoot);
      }
    };
    scan(document);

    /** What covers the window, by a look along its edges and a wider one over its middle. */
    const probe = () => {
      const seen = new Set();
      const at = (root, x, y, roots) => {
        roots.add(root);
        for (let element of root.elementsFromPoint(x, y)) {
          if (element.shadowRoot && !roots.has(element.shadowRoot)) at(element.shadowRoot, x, y, roots);
          for (; element && !seen.has(element); element = above(element)) {
            seen.add(element);
            look(element);
          }
        }
      };
      const width = innerWidth;
      const height = innerHeight;
      const line = (length, step) => Array.from({ length: Math.ceil(length / step) }, (_, index) => Math.min(length - 1, (index + 0.5) * step));
      const edges = (length) => [4, 44, length - 44, length - 4].filter((at) => at > 0 && at < length);
      for (const x of line(width, ${PROBE_STEP})) for (const y of edges(height)) at(document, x, y, new Set());
      for (const y of line(height, ${PROBE_STEP})) for (const x of edges(width)) at(document, x, y, new Set());
      for (const y of line(height, ${PROBE_STEP_INSIDE})) for (const x of line(width, ${PROBE_STEP_INSIDE})) at(document, x, y, new Set());
    };

    // Below a transformed parent a fixed element moves with the page and is part of it.
    const fixedToWindow = (element, css) => css.position === 'fixed' && !element.offsetParent;
    const sticksToWindow = (element) => {
      for (let parent = above(element); parent && parent !== document.body && parent !== document.documentElement; parent = above(parent)) {
        const css = getComputedStyle(parent);
        if (![css.overflowX, css.overflowY].every((value) => value === 'visible' || value === 'clip')) return false;
      }
      return true;
    };
    /** Where it begins; a holder without a size of its own is where its content is. */
    const topOf = (element) => {
      const own = element.getBoundingClientRect();
      if (own.width > 0 && own.height > 0) return own.top;
      const inside = Array.from(element.querySelectorAll('*')).slice(0, 50)
        .map((child) => child.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      return inside.length > 0 ? Math.min(...inside.map((rect) => rect.top)) : own.top;
    };

    const state = { anchors: [] };
    state.judge = ({ first, last }) => {
      probe();
      let changed = 0;
      let bottomTop = null;
      for (const element of known) {
        if (!element.isConnected) {
          release(element);
          known.delete(element);
          continue;
        }
        const css = getComputedStyle(element);
        const kind = held.get(element)?.kind;
        if (kind === 'sticky' || css.position.endsWith('sticky')) {
          if ((kind === 'sticky' || sticksToWindow(element)) && hold(element, 'sticky', UNSTUCK)) changed += 1;
          continue;
        }
        const pinned = fixedToWindow(element, css);
        const top = pinned ? topOf(element) : 0;
        const atBottom = pinned && top >= innerHeight / 2;
        // What is fixed to the bottom belongs at the end of the page, all else at its start.
        const shown = !pinned || (atBottom ? last : first);
        if (shown ? release(element) : hold(element, 'hidden', HIDDEN)) changed += 1;
        if (shown && atBottom && top < innerHeight) bottomTop = Math.min(bottomTop ?? top, top);
      }
      return { changed, bottomTop };
    };

    const scrollTop = () => (document.scrollingElement ?? document.documentElement).scrollTop;
    /** Notes where elements spread over the page stand; taken with the page at its top. */
    state.remember = () => {
      const pinned = Array.from(known).filter((element) => element.isConnected && getComputedStyle(element).position === 'fixed');
      const all = Array.from(document.querySelectorAll('body *'));
      const step = Math.max(1, Math.ceil(all.length / ${MAX_ANCHORS}));
      const top = scrollTop();
      state.anchors = all
        .filter((element, index) => index % step === 0 && !pinned.some((parent) => parent.contains(element)))
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
        .filter((anchor) => anchor.rect.height > 0)
        .map((anchor) => ({ element: anchor.element, y: anchor.rect.top + top }));
    };
    const shiftOf = (anchor) => anchor.element.getBoundingClientRect().top + scrollTop() - anchor.y;
    /**
     * How far the page has moved at a place. A header that turns fixed leaves the flow, and all below
     * it moves up by its height: at the same scroll position that strip would be missing.
     */
    state.shiftAt = (from, to) => {
      const connected = state.anchors.filter((anchor) => anchor.element.isConnected);
      const near = connected.filter((anchor) => anchor.y >= from && anchor.y < to);
      const shifts = (near.length >= 3 ? near : connected.filter((anchor) => anchor.y > 0)).map(shiftOf).sort((a, b) => a - b);
      const middle = shifts[shifts.length >> 1] ?? 0;
      const agreed = shifts.filter((shift) => Math.abs(shift - middle) <= 1).length;
      return Math.abs(middle) < innerHeight && agreed * 2 > shifts.length ? Math.round(middle) : 0;
    };
    state.moved = (shownHeight) => {
      const shown = state.anchors.filter((anchor) => anchor.y < shownHeight);
      const moved = shown.filter((anchor) => !anchor.element.isConnected || Math.abs(shiftOf(anchor)) > 1);
      // A ticker moves by itself; a shifted page moves everything behind the place it grew at.
      return moved.length > shown.length / 10;
    };
    state.restore = () => {
      for (const element of Array.from(held.keys())) release(element);
      style.remove();
    };
    ${stateOf(token)} = state;
  })()`;
}

export function judgePinnedScript(token: string, place: TilePlace): string {
  return `${stateOf(token)}?.judge(${JSON.stringify(place)})`;
}

export function rememberLayoutScript(token: string): string {
  return `${stateOf(token)}?.remember()`;
}

export function layoutShiftScript(token: string, from: number, to: number): string {
  return `${stateOf(token)}?.shiftAt(${from}, ${to})`;
}

/** Whether the first part of the page stands elsewhere than when it was remembered. */
export function layoutMovedScript(token: string, shownHeight: number): string {
  return `${stateOf(token)}?.moved(${shownHeight})`;
}

export function restorePinnedScript(token: string, scroll: { x: number; y: number }): string {
  return `(() => {
    const state = ${stateOf(token)};
    if (!state) return false;
    delete ${stateOf(token)};
    state.restore();
    // Last, in the layout the page had: with its scrollbars back the same place is elsewhere. At
    // once, also on a page that scrolls smoothly.
    (document.scrollingElement ?? document.documentElement).scrollTo({
      left: ${scroll.x}, top: ${scroll.y}, behavior: 'instant',
    });
    return true;
  })()`;
}
