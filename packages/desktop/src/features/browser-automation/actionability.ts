import { ARIA_SHARED_SOURCE } from "./aria-snapshot-script.js";
import { WINDOW_PATH_SOURCE, FrameLocator, runFrameScript, type TabFrame } from "./frames.js";
import type { BrowserRefTarget, ScriptPage } from "./snapshot-engine.js";

export interface ActionablePoint {
  x: number;
  y: number;
}

export interface ActionableTarget {
  /** Center of the element in the tab's viewport, where trusted CDP input lands. */
  point: ActionablePoint;
  /**
   * The same point in the element's own document: equal to `point` on the top
   * document, relative to the iframe's viewport for a ref inside a frame.
   * Focus-isolated events are dispatched to the element with these coordinates.
   */
  framePoint: ActionablePoint;
  /** The element's rect in its own document. */
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /**
   * Daseo delta 110: where the script ran inside a frame, that frame window's position in its
   * parent's `window.frames`, which the parent uses to find the iframe element.
   */
  windowIndex?: number;
  /**
   * Daseo delta 187: why a real press at the point would not do what an event sent to the element
   * does. `clipped`: it lands on a container of the element, or passes through it. `select`: it
   * opens the browser's own list on the owner's screen. `moving`: the element never stood still, so
   * nothing may be there any more when the press arrives. Absent when the press lands on the element.
   */
  pressMiss?: "clipped" | "select" | "moving";
  /** Daseo delta 190: the point is on this label of the element (its index in `labels`). */
  labelIndex?: number;
  /** The element is dragged by the browser's own drag and drop (draggable, a link, an image). */
  dragsNatively?: boolean;
  /** For an element in another renderer process: where its press goes, in that frame's viewport. */
  pressFrame?: { frameId: number; point: ActionablePoint };
}

/** `center` as every action does; the others keep two elements of one drag on screen together. */
export type ActionScroll = "center" | "nearest" | "none";

/**
 * Daseo delta 190: how the press differs from one on the middle of the element. `label`: on its
 * label, because the control itself is not drawn or is covered by its own styling. `point`: on
 * another part of it. `page-made`: by page events, because it never stopped moving.
 */
export type ActionVia = "label" | "point" | "page-made";

export type ActionabilityResult =
  | { ok: true; target: ActionableTarget; via?: ActionVia; note?: string }
  | { ok: false; reason: "stale_ref" | "timeout"; detail?: string };

const DEFAULT_ACTIONABILITY_TIMEOUT_MS = 5_000;
/** An element that moved at least this long up to the deadline counts as never standing still. */
const ALWAYS_MOVING_MS = 1_000;

const VIA_NOTES: Partial<Record<ActionVia, string>> = {
  label: "pressed its label",
  "page-made": "page-made click because the element never stops moving",
};

function readVia(value: unknown): Pick<Extract<ActionabilityResult, { ok: true }>, "via" | "note"> {
  if (value !== "label" && value !== "point" && value !== "page-made") return {};
  const note = VIA_NOTES[value];
  return { via: value, ...(note ? { note } : {}) };
}

export async function waitForActionableTarget(input: {
  page: ScriptPage;
  elementExpression: string;
  editable?: boolean;
  /**
   * The input will be dispatched at the point and land on whatever is hit
   * there (trusted CDP input), not on the element itself (focus-isolated
   * events). Only then does an ancestor hit mean the element is unreachable.
   */
  pointerDelivered?: boolean;
  scroll?: ActionScroll;
  timeoutMs?: number;
}): Promise<ActionabilityResult> {
  const result = await input.page.executeJavaScript(
    buildActionabilityScript({
      elementExpression: input.elementExpression,
      editable: input.editable === true,
      pointerDelivered: input.pointerDelivered === true,
      scroll: input.scroll ?? "center",
      timeoutMs: input.timeoutMs ?? DEFAULT_ACTIONABILITY_TIMEOUT_MS,
    }),
  );
  return readActionabilityResult(result);
}

function readActionabilityResult(value: unknown): ActionabilityResult {
  if (!value || typeof value !== "object") {
    return { ok: false, reason: "timeout" };
  }
  const record = value as Record<string, unknown>;
  if (record.ok === true && isActionableTarget(record.target)) {
    const { windowIndex, ...target } = record.target as ActionableTarget;
    return {
      ok: true,
      target: {
        ...target,
        ...(typeof windowIndex === "number" && windowIndex >= 0 ? { windowIndex } : {}),
      },
      ...readVia(record.via),
    };
  }
  if (record.ok === false) {
    const reason = record.reason;
    if (reason === "stale_ref" || reason === "timeout") {
      return {
        ok: false,
        reason,
        ...(typeof record.detail === "string" ? { detail: record.detail } : {}),
      };
    }
  }
  return { ok: false, reason: "timeout" };
}

function isActionableTarget(value: unknown): value is ActionableTarget {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return isPoint(record.point) && isPoint(record.framePoint) && isRect(record.rect);
}

function isPoint(value: unknown): value is ActionablePoint {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return isFiniteNumber(record.x) && isFiniteNumber(record.y);
}

function isRect(value: unknown): value is ActionableTarget["rect"] {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    isFiniteNumber(record.x) &&
    isFiniteNumber(record.y) &&
    isFiniteNumber(record.width) &&
    isFiniteNumber(record.height)
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Layout, hit-test, and point helpers shared by the element check and the frame carry. Expects
// `pointerDelivered` in scope.
const POINT_HELPERS_SOURCE = String.raw`
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // Electron can suspend requestAnimationFrame while a guest is parked after
    // workspace LRU eviction even though the guest remains CDP-controllable.
    // Timed layout samples keep background browser automation live.
    const waitForLayout = () => sleep(16);
    const nearlyEqual = (a, b) => Math.abs(a - b) < 0.25;
    const sameRect = (a, b) =>
      nearlyEqual(a.x, b.x) &&
      nearlyEqual(a.y, b.y) &&
      nearlyEqual(a.width, b.width) &&
      nearlyEqual(a.height, b.height);
    const rectPayload = (rect) => ({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
    // A ref inside a same-origin iframe belongs to the frame's document: its
    // layout, styles, and hit tests are in that frame's viewport.
    const viewOf = (element) => element.ownerDocument.defaultView || window;
    const centerPoint = (element, rect) => {
      const view = viewOf(element);
      return {
        x: Math.min(Math.max(rect.left + rect.width / 2, 0), Math.max(view.innerWidth - 1, 0)),
        y: Math.min(Math.max(rect.top + rect.height / 2, 0), Math.max(view.innerHeight - 1, 0)),
      };
    };
    const outside = (point, rect) =>
      point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom;
    // Adapted from vercel-labs/agent-browser's click blocker check (Apache-2.0).
    // A hit on the element's own subtree, or on a label that activates it, is
    // not a blocker. Anything else is described so the agent can dismiss it
    // (usually a dialog, cookie banner, or sticky header).
    const composedParent = (node) =>
      node.parentNode || node.host || (node.getRootNode && node.getRootNode().host) || null;
    const describeBlocker = (hit) => {
      let desc = hit.tagName.toLowerCase();
      if (hit.id) desc += '#' + hit.id;
      else if (typeof hit.className === 'string' && hit.className.trim())
        desc += '.' + hit.className.trim().split(/\s+/).slice(0, 2).join('.');
      if (!hit.id && hit.closest) {
        const anchored = hit.closest('[id]');
        if (anchored && anchored !== hit)
          desc += ' inside ' + anchored.tagName.toLowerCase() + '#' + anchored.id;
      }
      const text = String(hit.innerText || hit.textContent || '').replace(/\s+/g, ' ').trim();
      // Short text names a banner or button; a container's text is just noise.
      if (text && text.length <= 80) desc += ' "' + text + '"';
      return desc;
    };
    const blockerAt = (element, point) => {
      let hit = element.ownerDocument.elementFromPoint(point.x, point.y);
      // Document hit tests retarget to the outermost shadow host; descend so a
      // blocker inside the same component is still reported.
      while (hit && hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      if (!hit) return 'not hit-testable at its click point';
      for (let node = hit; node; node = composedParent(node)) if (node === element) return null;
      // An ancestor at the point is harmless when events are sent to the
      // element itself, or when the element lets pointer events through. For
      // input dispatched at the point it means the element is clipped out of
      // its container, and the click would land on the container while
      // reporting success.
      let hitIsAncestor = false;
      for (let node = composedParent(element); node; node = composedParent(node)) {
        if (node === hit) { hitIsAncestor = true; break; }
      }
      if (hitIsAncestor) {
        return !pointerDelivered || viewOf(element).getComputedStyle(element).pointerEvents === 'none'
          ? null
          : 'clipped or hidden inside <' + describeBlocker(hit) + '>';
      }
      const hitLabel = hit.closest ? hit.closest('label') : null;
      if (hitLabel && (hitLabel.control === element || hitLabel.contains(element))) return null;
      const elementLabel = element.closest ? element.closest('label') : null;
      if (elementLabel && elementLabel.contains(hit)) return null;
      return 'covered by <' + describeBlocker(hit) + '>';
    };
    // Daseo delta 187: whether a real press at the point reaches the element. Stricter than
    // blockerAt, which lets events sent to the element itself pass through a container.
    const pressMissAt = (element, point) => {
      let hit = element.ownerDocument.elementFromPoint(point.x, point.y);
      while (hit && hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      if (!hit) return 'clipped';
      const list = hit.closest ? hit.closest('select') : null;
      if (list && !list.multiple && !(list.size > 1)) return 'select';
      for (let node = hit; node; node = composedParent(node)) if (node === element) return undefined;
      const label = hit.closest ? hit.closest('label') : null;
      const other = hit.closest ? hit.closest('a,button,input,select,textarea') : null;
      const sameLabel = label && (label.control === element || label.contains(element));
      return sameLabel && (!other || other === element) ? undefined : 'clipped';
    };
    // A frame's viewport starts at its content box. The scale covers CSS
    // transforms that resize the frame: offsetWidth ignores them, the
    // bounding rect does not.
    const toParentPoint = (frame, point) => {
      const rect = frame.getBoundingClientRect();
      const style = viewOf(frame).getComputedStyle(frame);
      const scaleX = frame.offsetWidth ? rect.width / frame.offsetWidth : 1;
      const scaleY = frame.offsetHeight ? rect.height / frame.offsetHeight : 1;
      return {
        x: rect.left + (frame.clientLeft + (parseFloat(style.paddingLeft) || 0) + point.x) * scaleX,
        y: rect.top + (frame.clientTop + (parseFloat(style.paddingTop) || 0) + point.y) * scaleY,
      };
    };
`;

function buildActionabilityScript(input: {
  elementExpression: string;
  editable: boolean;
  pointerDelivered: boolean;
  scroll?: ActionScroll;
  timeoutMs: number;
}): string {
  return String.raw`(async () => {
    const deadline = performance.now() + ${JSON.stringify(input.timeoutMs)};
    const requiresEditable = ${JSON.stringify(input.editable)};
    const pointerDelivered = ${JSON.stringify(input.pointerDelivered)};
    const alwaysMovingMs = ${JSON.stringify(Math.min(ALWAYS_MOVING_MS, input.timeoutMs / 2))};
    const scroll = ${JSON.stringify(input.scroll ?? "center")};

    ${ARIA_SHARED_SOURCE}
    ${POINT_HELPERS_SOURCE}
    const isEditable = (element) => {
      if (element.isContentEditable) return true;
      const tag = element.tagName?.toLowerCase();
      if (tag === 'textarea' || tag === 'select') return !element.readOnly && !inheritedDisabled(element);
      if (tag !== 'input') return false;
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(type)) return false;
      return !element.readOnly && !inheritedDisabled(element);
    };
    // Daseo delta 190. Where a press on the element goes: its own box, the shape of an <area>, the
    // label that stands for a control not drawn itself, or the first thing with a box inside it.
    // Null while a person sees none of them.
    const boxPlace = (box) => {
      const holder = box.nodeType === 1 ? box : box.startContainer.parentElement;
      return {
        rect: () => box.getBoundingClientRect(),
        pieces: () => Array.from(box.getClientRects()),
        scrollTo: holder,
        clippedBy: box.nodeType === 1 ? renderedParent(box) : holder,
      };
    };
    const labelPlace = (element) => {
      const labelIndex = isPressedByLabel(element) ? shownLabelIndex(element) : -1;
      return labelIndex < 0 ? null : { ...boxPlace(element.labels[labelIndex]), labelIndex };
    };
    const placeOf = (element) => {
      if (element.nodeName === 'AREA') {
        const shape = areaShape(element);
        if (!shape) return null;
        return {
          rect: () => (areaShape(element) || shape).rect,
          points: () => (areaShape(element) || shape).points,
          scrollTo: shape.picture,
        };
      }
      const style = styleOf(element);
      if (style.display !== 'none' && !hiddenByVisibility(style)) {
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return opacityOf(style) !== 0 || isStyledControl(element) ? boxPlace(element) : null;
        }
      }
      const label = labelPlace(element);
      if (label) return label;
      const inside = visibilityFor(element) === 'boxless' ? boxInside(element) : null;
      return inside && opacityOf(style) !== 0 ? boxPlace(inside) : null;
    };
    // The points to try when the middle cannot be pressed: the middle of each line of a wrapped
    // link, then points spread over the part that its scroll boxes and the window leave visible.
    const otherPoints = (element, place) => {
      if (place.points) return place.points().slice(1);
      const view = viewOf(element);
      const rect = place.rect();
      let seen = { left: Math.max(rect.left, 0), top: Math.max(rect.top, 0), right: Math.min(rect.right, view.innerWidth), bottom: Math.min(rect.bottom, view.innerHeight) };
      for (let node = place.clippedBy; node; node = renderedParent(node)) {
        const style = styleOf(node);
        if (!/(auto|scroll|hidden|clip)/.test(style.overflowX + ' ' + style.overflowY)) continue;
        const box = node.getBoundingClientRect();
        if (node.nodeName === 'HTML' || node.nodeName === 'BODY') continue;
        seen = { left: Math.max(seen.left, box.left), top: Math.max(seen.top, box.top), right: Math.min(seen.right, box.right), bottom: Math.min(seen.bottom, box.bottom) };
      }
      const pieces = place.pieces().filter((piece) => piece.width > 0 && piece.height > 0).slice(0, 10);
      const points = pieces.length > 1
        ? pieces.map((piece) => ({ x: piece.left + piece.width / 2, y: piece.top + piece.height / 2 }))
        : [];
      if (seen.right > seen.left && seen.bottom > seen.top) {
        for (const [fx, fy] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75], [.08, .5], [.92, .5], [.5, .1], [.5, .9], [.08, .1], [.92, .1], [.08, .9], [.92, .9]]) {
          points.push({ x: seen.left + (seen.right - seen.left) * fx, y: seen.top + (seen.bottom - seen.top) * fy });
        }
      }
      return points.filter((point) => point.x >= 0 && point.y >= 0 && point.x <= view.innerWidth - 1 && point.y <= view.innerHeight - 1);
    };
    // The iframe elements between the element's document and this one,
    // innermost first; null once a frame on the way has been removed or
    // navigated, which leaves the element's document without a window.
    const frameChain = (element) => {
      const chain = [];
      let view = element.ownerDocument.defaultView;
      while (view && view !== window) {
        const frame = view.frameElement;
        if (!frame) return null;
        chain.push(frame);
        view = frame.ownerDocument.defaultView;
      }
      return view === window ? chain : null;
    };
    const frameRects = (chain) => chain.map((frame) => frame.getBoundingClientRect());
    // Carries a frame-local point out to this document's viewport, where
    // trusted CDP input is delivered, checking at every level that the frame
    // is on screen and not covered there, by the same rules as the element.
    const carryToTop = (chain, framePoint) => {
      let point = framePoint;
      let pressMiss;
      for (const frame of chain) {
        point = toParentPoint(frame, point);
        const view = viewOf(frame);
        if (
          outside(point, frame.getBoundingClientRect()) ||
          point.x < 0 || point.y < 0 || point.x > view.innerWidth - 1 || point.y > view.innerHeight - 1
        ) {
          return { blocker: 'outside the visible area' };
        }
        const blocker = blockerAt(frame, point);
        if (blocker) return { blocker: blocker + ' (over its iframe)' };
        pressMiss = pressMiss || pressMissAt(frame, point);
      }
      return { point, pressMiss };
    };
    const pressAt = (element, chain, framePoint) => {
      const blocker = blockerAt(element, framePoint);
      if (blocker) return { blocker };
      const carried = carryToTop(chain, framePoint);
      if (carried.blocker) return carried;
      const pressMiss = pressMissAt(element, framePoint) || carried.pressMiss;
      return { framePoint, point: carried.point, ...(pressMiss ? { pressMiss } : {}) };
    };
    // The middle of the place, else the first other point the press reaches. A point that only page
    // events reach (the middle hits a container of the element) is the last choice.
    const choosePress = (element, chain, place) => {
      const rect = place.rect();
      const middle = place.points ? place.points()[0] : centerPoint(element, rect);
      const label = place.labelIndex === undefined ? {} : { labelIndex: place.labelIndex };
      // centerPoint clamps to the viewport; a clamped point outside the element
      // would otherwise pass the ancestor rule and click the page background.
      const first = outside(middle, rect) ? { blocker: 'outside the visible area' } : pressAt(element, chain, middle);
      if (!first.blocker && first.pressMiss !== 'clipped') return { ...first, ...label, rect };
      for (const point of otherPoints(element, place)) {
        const other = pressAt(element, chain, point);
        if (!other.blocker && !other.pressMiss) return { ...other, ...label, rect, elsewhere: true };
      }
      return first.blocker ? first : { ...first, ...label, rect };
    };
    // A checkbox or radio under its own styling is pressed through its label, as a person does.
    const choosePressOrLabel = (element, chain, place) => {
      const press = choosePress(element, chain, place);
      if (!press.blocker || place.labelIndex !== undefined || !/^(checkbox|radio)$/i.test(element.type)) return press;
      const label = labelPlace(element);
      const byLabel = label && choosePress(element, chain, label);
      return byLabel && !byLabel.blocker ? byLabel : press;
    };
    const answer = (element, press, moving) => {
      const windowIndex = windowIndexInParent(window);
      const pressMiss = moving ? 'moving' : press.pressMiss;
      const dragged = element.closest?.('[draggable="true"],a[href],img');
      const via = moving ? 'page-made' : press.labelIndex !== undefined ? 'label' : press.elsewhere ? 'point' : null;
      return {
        ok: true,
        target: {
          point: press.point,
          framePoint: press.framePoint,
          rect: rectPayload(press.rect),
          ...(windowIndex === null ? {} : { windowIndex }),
          ...(press.labelIndex === undefined ? {} : { labelIndex: press.labelIndex }),
          ...(pressMiss ? { pressMiss } : {}),
          ...(dragged && dragged.draggable !== false ? { dragsNatively: true } : {}),
        },
        ...(via ? { via } : {}),
      };
    };
    const resolveElement = () => (${input.elementExpression});

    let detail = 'not actionable';
    let movingSince = null;
    const notYet = async (why) => {
      detail = why;
      movingSince = null;
      await sleep(25);
    };
    while (performance.now() <= deadline) {
      forgetInert();
      const element = resolveElement();
      const chain = element && element.isConnected ? frameChain(element) : null;
      if (!chain) {
        return { ok: false, reason: 'stale_ref', detail: 'ref no longer resolves' };
      }

      const place = placeOf(element);
      if (!place) {
        await notYet('not visible');
        continue;
      }
      if (inheritedDisabled(element)) {
        await notYet('disabled');
        continue;
      }
      if (isBehindInert(element)) {
        await notYet('inert: a dialog or the page blocks it, so nobody can press it');
        continue;
      }
      if (requiresEditable && !isEditable(element)) {
        await notYet('not editable');
        continue;
      }

      // At once: a page's smooth scrolling starts slowly enough for two samples to look still.
      if (scroll !== 'none') place.scrollTo?.scrollIntoView?.({ block: scroll, inline: scroll, behavior: 'instant' });
      await waitForLayout();
      const firstRect = place.rect();
      const firstFrames = frameRects(chain);
      await waitForLayout();
      const secondRect = place.rect();
      const secondFrames = frameRects(chain);
      // A frame sliding in (a cart drawer) moves the element on screen while
      // its rect inside the frame stays put.
      if (
        !sameRect(firstRect, secondRect) ||
        firstFrames.some((rect, index) => !sameRect(rect, secondFrames[index]))
      ) {
        detail = 'moving';
        movingSince ??= performance.now();
        // Daseo delta 190. A real press may land beside an element that never stands still; page
        // events are sent to the element itself, once nothing else is wrong with it.
        if (!pointerDelivered && performance.now() > deadline && performance.now() - movingSince >= alwaysMovingMs) {
          const press = choosePressOrLabel(element, chain, place);
          if (!press.blocker) return answer(element, press, true);
          detail = 'moving, and ' + press.blocker;
        }
        continue;
      }

      const press = choosePressOrLabel(element, chain, place);
      if (press.blocker) {
        await notYet(press.blocker);
        continue;
      }
      return answer(element, press, false);
    }

    return { ok: false, reason: 'timeout', detail };
  })()`;
}

// Daseo delta 110. A ref inside a cross-origin frame is checked by the frame's own script, which
// knows nothing above its window: the point it returns is in the frame's viewport. Each frame
// boundary above it is crossed by the parent's script, which finds the iframe element, checks it
// the way the element was checked (visible, still, on screen, not covered), and moves the point
// into its own viewport, until the point is in the tab's viewport, where trusted input lands.

type FrameCarryResult =
  | ({ ok: true; point: ActionablePoint } & Pick<ActionableTarget, "pressMiss" | "pressFrame">)
  | { ok: false; reason: "stale_ref" | "retry"; detail: string };

const FRAME_CARRY_RETRY_MS = 25;

/**
 * Waits until the element behind a ref is actionable, then reports its point in the tab's
 * viewport. A ref in the main frame's document is one page check, as before; a ref inside a
 * cross-origin frame adds the walk up through each frame boundary, retried until the deadline.
 */
export async function waitForActionableRefTarget(input: {
  tab: ScriptPage & { listFrames?(): TabFrame[] };
  refTarget: BrowserRefTarget;
  editable?: boolean;
  pointerDelivered?: boolean;
  scroll?: ActionScroll;
  timeoutMs?: number;
}): Promise<ActionabilityResult> {
  const { refTarget } = input;
  const frame = refTarget.frame;
  if (!frame) {
    return waitForActionableTarget({
      page: input.tab,
      elementExpression: refTarget.elementExpression,
      ...(input.editable ? { editable: true } : {}),
      ...(input.pointerDelivered ? { pointerDelivered: true } : {}),
      ...(input.scroll ? { scroll: input.scroll } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });
  }
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_ACTIONABILITY_TIMEOUT_MS);
  let detail = "not actionable";
  for (;;) {
    const remaining = Math.max(0, deadline - Date.now());
    const inFrame = readActionabilityResult(
      await runFrameScript(
        refTarget.page,
        buildActionabilityScript({
          elementExpression: refTarget.elementExpression,
          editable: input.editable === true,
          pointerDelivered: input.pointerDelivered === true,
          scroll: input.scroll ?? "center",
          timeoutMs: remaining,
        }),
        false,
        remaining + 2_000,
      ),
    );
    if (!inFrame.ok) {
      return inFrame.reason === "timeout" && detail !== "not actionable"
        ? { ok: false, reason: "timeout", detail }
        : inFrame;
    }
    const carried = await carryPointToTab({
      tab: input.tab,
      frame,
      point: inFrame.target.point,
      windowIndex: inFrame.target.windowIndex,
      pointerDelivered: input.pointerDelivered === true,
    });
    if (carried.ok) {
      const { windowIndex: _windowIndex, ...target } = inFrame.target;
      const pressMiss = target.pressMiss ?? carried.pressMiss;
      return {
        ok: true,
        target: {
          ...target,
          point: carried.point,
          ...(pressMiss ? { pressMiss } : {}),
          ...(carried.pressFrame ? { pressFrame: carried.pressFrame } : {}),
        },
        ...(inFrame.via ? { via: inFrame.via } : {}),
        ...(inFrame.note ? { note: inFrame.note } : {}),
      };
    }
    if (carried.reason === "stale_ref") {
      return { ok: false, reason: "stale_ref", detail: carried.detail };
    }
    detail = carried.detail;
    if (Date.now() >= deadline) {
      return { ok: false, reason: "timeout", detail };
    }
    await new Promise((resolve) => setTimeout(resolve, FRAME_CARRY_RETRY_MS));
  }
}

async function carryPointToTab(input: {
  tab: ScriptPage & { listFrames?(): TabFrame[] };
  frame: TabFrame;
  point: ActionablePoint;
  windowIndex: number | undefined;
  pointerDelivered: boolean;
}): Promise<FrameCarryResult> {
  const locator = new FrameLocator(input.tab.listFrames?.() ?? []);
  let child: TabFrame | null = input.frame;
  let point = input.point;
  let windowIndex = input.windowIndex;
  let pressMiss: ActionableTarget["pressMiss"];
  let pressFrame: ActionableTarget["pressFrame"];
  for (let depth = 0; child && depth < 16; depth += 1) {
    if (windowIndex === undefined) {
      return { ok: false, reason: "stale_ref", detail: "its frame is gone" };
    }
    // A mouse event for the tab reaches a frame of another process by the compositor's hit test,
    // which a parked 1x1 tab cannot answer; the frame's own DevTools target takes it directly.
    if (!pressFrame && child.outOfProcess) pressFrame = { frameId: child.id, point };
    const parent = locator.parentOf(child);
    if (child.parentId !== null && !parent) {
      return { ok: false, reason: "stale_ref", detail: "its frame is gone" };
    }
    const script = buildFrameCarryScript({
      windowIndex,
      point,
      pointerDelivered: input.pointerDelivered,
    });
    const result = readFrameCarryResult(
      parent ? await runFrameScript(parent, script) : await input.tab.executeJavaScript(script),
    );
    if (!result.ok) {
      return result.result;
    }
    point = result.point;
    pressMiss ??= result.pressMiss;
    windowIndex = result.windowIndex;
    child = parent;
  }
  return {
    ok: true,
    point,
    ...(pressMiss ? { pressMiss } : {}),
    ...(pressFrame ? { pressFrame } : {}),
  };
}

function readFrameCarryResult(value: unknown):
  | {
      ok: true;
      point: ActionablePoint;
      windowIndex: number | undefined;
      pressMiss?: "clipped" | "select";
    }
  | { ok: false; result: Extract<FrameCarryResult, { ok: false }> } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (record.ok === true && isPoint(record.point)) {
    const windowIndex = record.windowIndex;
    return {
      ok: true,
      point: record.point,
      ...(record.pressMiss === "clipped" ? { pressMiss: "clipped" as const } : {}),
      windowIndex:
        typeof windowIndex === "number" && Number.isInteger(windowIndex) && windowIndex >= 0
          ? windowIndex
          : undefined,
    };
  }
  const detail = typeof record.detail === "string" ? record.detail : "its frame did not answer";
  return {
    ok: false,
    result: { ok: false, reason: record.reason === "stale_ref" ? "stale_ref" : "retry", detail },
  };
}

// Runs in the frame (or the main frame) that holds the iframe element of the child window at
// `windowIndex` in its `window.frames`.
function buildFrameCarryScript(input: {
  windowIndex: number;
  point: ActionablePoint;
  pointerDelivered: boolean;
}): string {
  return String.raw`(async () => {
    const pointerDelivered = ${JSON.stringify(input.pointerDelivered)};
    ${POINT_HELPERS_SOURCE}
    ${WINDOW_PATH_SOURCE}
    const child = window.frames[${JSON.stringify(input.windowIndex)}];
    if (!child) return { ok: false, reason: 'stale_ref', detail: 'its frame is gone' };
    // The iframe element showing that window, in this document or its open shadow roots.
    const findFrameElement = (root) => {
      for (const element of root.querySelectorAll('*')) {
        const tag = element.tagName.toLowerCase();
        if ((tag === 'iframe' || tag === 'frame') && element.contentWindow === child) return element;
        if (element.shadowRoot) {
          const inner = findFrameElement(element.shadowRoot);
          if (inner) return inner;
        }
      }
      return null;
    };
    const frame = findFrameElement(document);
    if (!frame) return { ok: false, reason: 'stale_ref', detail: 'its iframe is gone' };
    const style = viewOf(frame).getComputedStyle(frame);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') === 0) {
      return { ok: false, detail: 'its iframe is not visible' };
    }
    const inner = ${JSON.stringify(input.point)};
    let point = toParentPoint(frame, inner);
    const offscreen = (candidate) =>
      outside(candidate, frame.getBoundingClientRect()) ||
      candidate.x < 0 || candidate.y < 0 ||
      candidate.x > window.innerWidth - 1 || candidate.y > window.innerHeight - 1;
    if (offscreen(point)) {
      // The frame's own scroll does not move this document; bring the frame into view and look again.
      frame.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      await waitForLayout();
      point = toParentPoint(frame, inner);
      if (offscreen(point)) return { ok: false, detail: 'outside the visible area' };
    }
    const first = frame.getBoundingClientRect();
    await waitForLayout();
    if (!sameRect(first, frame.getBoundingClientRect())) return { ok: false, detail: 'moving' };
    point = toParentPoint(frame, inner);
    const blocker = blockerAt(frame, point);
    if (blocker) return { ok: false, detail: blocker + ' (over its iframe)' };
    const windowIndex = windowIndexInParent(window);
    const pressMiss = pressMissAt(frame, point);
    return {
      ok: true,
      point,
      ...(windowIndex === null ? {} : { windowIndex }),
      ...(pressMiss ? { pressMiss: 'clipped' } : {}),
    };
  })()`;
}
