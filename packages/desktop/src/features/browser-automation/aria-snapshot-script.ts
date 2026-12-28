import { WINDOW_PATH_SOURCE } from "./frames.js";

export const ARIA_SNAPSHOT_SCRIPT_MARKER = "__PASEO_ARIA_SNAPSHOT__";
export const ARIA_FIND_SCRIPT_MARKER = "__PASEO_ARIA_FIND__";
// The ref registry is keyed by a registered symbol, so later scripts reach it while a page listing
// its global names (Object.keys, Object.getOwnPropertyNames) finds no automation property.
export const BROWSER_AUTOMATION_RUNTIME = "window[Symbol.for('paseo.browser-automation')]";

// Daseo delta 100. When each element subtree was inserted, for the page's lifetime from the first
// snapshot, find, or observed click on: a modal mounted at opacity 0 is "appearing" only while it is
// new. One childList observer that records added elements in a WeakMap; nothing is kept alive.
export const INSERTION_LOG_SOURCE = String.raw`
  function ensureInsertionLog() {
    const key = Symbol.for('paseo.browser-automation.insertions');
    const existing = window[key];
    if (existing && existing.times instanceof WeakMap) return existing;
    const log = { times: new WeakMap() };
    try {
      const observer = new MutationObserver((records) => {
        const now = performance.now();
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1) log.times.set(node, now);
          }
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    } catch {}
    Object.defineProperty(window, key, { configurable: true, enumerable: false, value: log });
    return log;
  }

  function insertedAt(element) {
    const log = window[Symbol.for('paseo.browser-automation.insertions')];
    if (!log || !(log.times instanceof WeakMap)) return null;
    for (let node = element, depth = 0; node && depth < 25; node = node.parentElement, depth += 1) {
      const at = log.times.get(node);
      if (at !== undefined) return at;
    }
    return null;
  }
`;

// Daseo delta 175. What the browser tools wrote into this document's fields: `written` maps a field
// to the text the agent itself put there, `hidden` holds fields a credential tool wrote. The writes
// (snapshot-engine.ts) and the snapshot share it; it ends with the document.
export const FIELD_WRITES_SOURCE = String.raw`
  function fieldWrites() {
    const key = Symbol.for('paseo.browser-automation.field-writes');
    const existing = window[key];
    if (existing && existing.written instanceof WeakMap && existing.hidden instanceof WeakSet) return existing;
    const writes = { written: new WeakMap(), hidden: new WeakSet(), anyHidden: false };
    Object.defineProperty(window, key, { configurable: true, enumerable: false, value: writes });
    return writes;
  }

  function recordFieldWrite(element, text, visible) {
    const writes = fieldWrites();
    if (visible) {
      writes.hidden.delete(element);
      writes.written.set(element, text);
    } else {
      writes.written.delete(element);
      writes.hidden.add(element);
      writes.anyHidden = true;
    }
  }

  function holdsSensitiveValue(element) {
    if (String(element.type || '').toLowerCase() === 'password') return true;
    const tokens = String(element.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    return tokens.some((token) => token === 'one-time-code' || token === 'current-password' ||
      token === 'new-password' || token.startsWith('cc-'));
  }

  // Daseo delta 176. Whether the field still holds what the agent wrote, or that text as the page
  // formats it (01012345678 as 010-1234-5678): the same letters and digits in the same order.
  function holdsOwnText(element) {
    const written = fieldWrites().written.get(element);
    if (written === undefined) return false;
    if (written === element.value) return true;
    const reduced = (text) => String(text).replace(/[^\p{L}\p{N}]/gu, '');
    return reduced(written) !== '' && reduced(written) === reduced(element.value);
  }
`;

// Adapted from Playwright's injected ARIA snapshot model.
// Copyright (c) Microsoft Corporation. Licensed under the Apache License, Version 2.0.
//
// Role, name, visibility, state, and ref numbering shared by the snapshot and
// browser_find, so a find match and a snapshot line agree on the same element.
export const ARIA_SHARED_SOURCE = String.raw`
  const ACTIONABLE_ROLES = new Set([
    'button',
    'checkbox',
    'combobox',
    'link',
    'menuitem',
    'option',
    'radio',
    'searchbox',
    'slider',
    'spinbutton',
    'switch',
    'tab',
    'textbox',
    'treeitem'
  ]);

  // Daseo delta 182. Roles that take a press only when the page says so: the rows of a React Aria
  // menu (HYM Office's side menu is a treegrid) are pressed like links but have no such role. A
  // row or cell of a plain table carries none of the marks below and stays without a ref.
  const PRESSABLE_ROLES = new Set(['row', 'gridcell', 'listitem', 'generic']);

  function hasPressHandler(element) {
    if (element.onclick || element.onpointerdown || element.onmousedown) return true;
    const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'));
    const props = key ? element[key] : null;
    return Boolean(props && (props.onClick || props.onPointerDown || props.onMouseDown));
  }

  function isPressable(element) {
    // React Aria writes data-react-aria-pressable only on what its press handling is attached to,
    // and a row carries data-href when pressing it opens a link.
    if (element.hasAttribute('data-react-aria-pressable') || element.hasAttribute('data-href')) return true;
    const focusable = element.hasAttribute('tabindex');
    if (element.hasAttribute('aria-expanded')) return focusable || hasPressHandler(element);
    if (!focusable) return false;
    return element.hasAttribute('aria-selected') || (element.tabIndex >= 0 && hasPressHandler(element));
  }

  // Whether a ref on this element gives a click somewhere to go.
  function takesPress(element, role) {
    if (ACTIONABLE_ROLES.has(role)) return true;
    if (!PRESSABLE_ROLES.has(role) || !isPressable(element)) return false;
    // The icon or label inside a button or link is pressed through it.
    return role !== 'generic' ||
      !(element.parentElement && element.parentElement.closest('button, a[href], [role="button"], [role="link"], [data-react-aria-pressable]'));
  }

  ${FIELD_WRITES_SOURCE}

  // An input whose value is text somebody entered, as opposed to a button's caption or a state.
  // Its value may be a prefilled secret, so it never serves as a name.
  const VALUE_IS_NOT_TEXT = new Set([
    'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'
  ]);

  function isTextField(element) {
    const tag = element.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    return tag === 'input' && !VALUE_IS_NOT_TEXT.has(String(element.type || 'text').toLowerCase());
  }

  function isHiddenField(element) {
    return fieldWrites().hidden.has(element);
  }

  // Whether the element's own text is what a credential tool put there. A select's text is its
  // options, the same before and after the choice, so only its value is hidden.
  function hidesItsText(element) {
    return isHiddenField(element) && element.nodeName !== 'SELECT';
  }

  // textContent without what a text field holds: a textarea's prefilled text is its child text.
  function textOf(element) {
    if (!element) return '';
    const writes = fieldWrites();
    const tag = element.tagName ? element.tagName.toLowerCase() : '';
    if (tag === 'textarea' || hidesItsText(element)) return '';
    if (!writes.anyHidden && !(element.querySelector && element.querySelector('textarea'))) {
      return element.textContent || '';
    }
    let text = '';
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) text += child.data;
      else if (child.nodeType === 1) text += textOf(child);
    }
    return text;
  }

  // Daseo delta 190. The text that names an element: a picture's alt counts where it stands, unless
  // the text says the same already (a product card's picture and title).
  function namingText(element) {
    const text = textOf(element);
    if (!element || !element.querySelector || !element.querySelector('img[alt]')) return text;
    let said = normalizeText(text).toLowerCase();
    const collect = (node) => {
      if (node.nodeType === 3) return node.data;
      if (node.nodeType !== 1 || node.nodeName === 'TEXTAREA' || hidesItsText(node)) return '';
      if (node.nodeName !== 'IMG') return Array.from(node.childNodes).map(collect).join('');
      const alt = normalizeText(node.getAttribute('alt'));
      if (!alt || said.includes(alt.toLowerCase())) return '';
      said += ' ' + alt.toLowerCase();
      return ' ' + alt + ' ';
    };
    return collect(element);
  }

  const MAX_SHOWN_VALUE = 100;

  function shownValue(value) {
    const text = normalizeText(value);
    return 'value=' + JSON.stringify(text.length > MAX_SHOWN_VALUE ? text.slice(0, MAX_SHOWN_VALUE) + '…' : text);
  }

  // Daseo delta 175. What a field holds: the value only when it is text the agent itself wrote (a
  // prefilled one can be an API key), else that it is filled. A select shows its choice.
  function valueAttribute(element) {
    if (element.tagName.toLowerCase() === 'select') {
      if (isHiddenField(element) || holdsSensitiveValue(element)) {
        return element.value ? 'filled=true' : null;
      }
      const labels = Array.from(element.options || [])
        .filter((option) => option.selected)
        .map((option) => normalizeText(option.label || option.text))
        .filter(Boolean);
      return labels.length > 0 ? shownValue(labels.join(', ')) : null;
    }
    if (isTextField(element)) {
      if (!element.value) return null;
      const own = !holdsSensitiveValue(element) && holdsOwnText(element);
      return own ? shownValue(element.value) : 'filled=true';
    }
    return isHiddenField(element) && element.textContent ? 'filled=true' : null;
  }

  function normalizeText(value) {
    return String(value || '').replace(/[\u200b\u00ad]/g, '').replace(/[\r\n\s\t]+/g, ' ').trim();
  }

  // Same-origin iframe content is walked from this document, so its nodes come
  // from another realm: instanceof checks against this window's Element fail
  // for them, and styles and layout belong to the frame's own window.
  function isElement(node) {
    return Boolean(node) && node.nodeType === 1;
  }

  function isHtmlElement(node) {
    return isElement(node) && node.namespaceURI === 'http://www.w3.org/1999/xhtml';
  }

  // The walk asks several questions of one element in a row; its style object is live, so the last
  // one is kept.
  let styledElement = null;
  let lastStyle = null;

  function styleOf(element) {
    if (element !== styledElement) {
      const view = element.ownerDocument && element.ownerDocument.defaultView;
      lastStyle = (view || window).getComputedStyle(element);
      styledElement = element;
    }
    return lastStyle;
  }

  // jsdom leaves an unset opacity empty.
  function opacityOf(style) {
    const opacity = style.opacity;
    return opacity === '1' || opacity === '' ? 1 : Number(opacity);
  }

  // The element this one is drawn in: its slot, its parent, or the host of its shadow root.
  function renderedParent(node) {
    if (node.assignedSlot) return node.assignedSlot;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  }

  // The frame's document when this script may reach into it: contentDocument is
  // null for cross-origin and sandboxed frames, exactly the frames the page's own
  // script cannot touch either. A document that is still parsing is skipped.
  function frameDocument(element) {
    let doc = null;
    try {
      doc = element.contentDocument;
    } catch {
      return null;
    }
    if (!doc || !doc.defaultView || doc.readyState === 'loading') return null;
    return doc;
  }

  function isFrameElement(element) {
    const tag = element.tagName.toLowerCase();
    return tag === 'iframe' || tag === 'frame';
  }

  ${WINDOW_PATH_SOURCE}

  // Daseo delta 110. A cross-origin frame whose content the host walks with the frame's own
  // script: its window path, matched to the Electron frame. A frame under 2 px on a side (Stripe's
  // controller, metrics beacons) or placed above or left of the page, where no scroll reaches it
  // (invisible captchas), stays the one line it was.
  function crossOriginFrameTarget(element) {
    let win = null;
    try {
      win = element.contentWindow;
    } catch {
      return null;
    }
    if (!win) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const view = element.ownerDocument.defaultView || window;
    if (rect.right + (view.scrollX || 0) <= 0 || rect.bottom + (view.scrollY || 0) <= 0) return null;
    const path = windowPath(win);
    return path ? { path } : null;
  }

  ${INSERTION_LOG_SOURCE}

  // Daseo delta 100. A modal that mounts at opacity 0 and fades in (Vercel's waits about 100 ms,
  // then runs a 300 ms transition) used to drop out of find and snapshot, with its whole subtree,
  // until the fade passed opacity 0, so a find right after the click that opened it said "no
  // match". Such an element counts as visible and is marked appearing=true: it is running an
  // animation that ends visible, or it sits at opacity 0 with a transition or animation declared
  // and was inserted within the last second. An element held at opacity 0 on purpose stays hidden.
  const APPEARING_WINDOW_MS = 1000;

  function animationEndsVisible(animation) {
    if (animation.playState !== 'running' && !animation.pending) return false;
    try {
      const frames = animation.effect && typeof animation.effect.getKeyframes === 'function'
        ? animation.effect.getKeyframes()
        : [];
      const last = frames[frames.length - 1];
      return Boolean(last) && last.opacity !== undefined && Number(last.opacity) > 0;
    } catch {
      return false;
    }
  }

  function declaresMotion(style) {
    const durations = String(style.transitionDuration || '').split(',').concat(String(style.animationDuration || '').split(','));
    return durations.some((value) => parseFloat(value) > 0);
  }

  function appearingFor(element, style) {
    const opacity = opacityOf(style);
    if (!(opacity < 1)) return false;
    const animations = typeof element.getAnimations === 'function' ? element.getAnimations() : [];
    if (animations.some(animationEndsVisible)) return true;
    if (opacity !== 0 || !declaresMotion(style)) return false;
    const at = insertedAt(element);
    return at !== null && performance.now() - at < APPEARING_WINDOW_MS;
  }

  // false ends the subtree. 'hidden' is visibility:hidden on this element alone: a descendant may
  // set itself visible again (Fluent UI's dialogs do), so the walk goes on through its elements.
  function visibilityFor(element) {
    if (!isElement(element)) return false;
    if (element.nodeName === 'AREA') return areaShape(element) ? 'box' : false;
    const style = styleOf(element);
    if (style.display === 'none') return false;
    if (opacityOf(style) === 0 && !appearingFor(element, style) && !isStyledControl(element)) return false;
    // What an iframe shows does not inherit from this document.
    if (hiddenByVisibility(style)) return isFrameElement(element) ? false : 'hidden';
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? 'box' : 'boxless';
  }

  function hiddenByVisibility(style) {
    const visibility = style.visibility;
    return visibility === 'hidden' || visibility === 'collapse';
  }

  // Daseo delta 190. The closed part of <details> is a content-visibility:hidden slot; a page can
  // keep it on screen through ::details-content.
  function isClosedDetails(element) {
    if (element.nodeName !== 'DETAILS' || element.open) return false;
    if (!('contentVisibility' in styleOf(element))) return true;
    const view = element.ownerDocument.defaultView || window;
    return view.getComputedStyle(element, '::details-content').contentVisibility !== 'visible';
  }

  function detailsSummary(element) {
    return Array.from(element.children).find((child) => child.nodeName === 'SUMMARY') || null;
  }

  function skipsItsContents(element) {
    return styleOf(element).contentVisibility === 'hidden';
  }

  // Whether the walk gets to this element, for a script that starts at one. Ancestors that also hold
  // the stop element are taken as reached; so is the body, which the walk never asks about.
  function isReached(element, stop) {
    for (let child = element; child; ) {
      const parent = renderedParent(child);
      if (!parent) {
        let frame = null;
        try {
          frame = child.ownerDocument.defaultView.frameElement;
        } catch {}
        if (!frame) return true;
        if (visibilityFor(frame) === false || frame.getAttribute('aria-hidden') === 'true') return false;
        child = frame;
        continue;
      }
      if (stop && parent.contains(stop)) return true;
      if (parent.nodeName !== 'BODY' && parent.nodeName !== 'HTML') {
        if (!visibilityFor(parent) || parent.getAttribute('aria-hidden') === 'true') return false;
      }
      if (skipsItsContents(parent)) return false;
      if (isClosedDetails(parent) && child !== detailsSummary(parent)) return false;
      child = parent;
    }
    return true;
  }

  // Daseo delta 190. What a person has in front of them when the control itself draws nothing. A
  // styled checkbox, radio, file button or select is an opacity-0 (or unrendered) control with
  // something else drawn for it: its label, its wrapper, or a sibling at the same place.
  const PICTURE_TAGS = new Set(['IMG', 'SVG', 'CANVAS', 'VIDEO', 'OBJECT', 'EMBED', 'IFRAME']);
  const STYLED_CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
  const LABEL_PRESSED_TYPES = new Set(['checkbox', 'radio', 'file']);
  const MAX_DRAWN_PROBES = 60;

  function isTransparentColor(color) {
    return !color || color === 'transparent' || /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(color);
  }

  // A background in the colour of what lies behind it shows nobody anything.
  function hasOwnBackground(element, style) {
    if (style.backgroundImage && style.backgroundImage !== 'none') return true;
    if (isTransparentColor(style.backgroundColor)) return false;
    for (let node = renderedParent(element); node; node = renderedParent(node)) {
      const behind = styleOf(node);
      if (behind.backgroundImage && behind.backgroundImage !== 'none') return true;
      if (!isTransparentColor(behind.backgroundColor)) return behind.backgroundColor !== style.backgroundColor;
    }
    return style.backgroundColor !== 'rgb(255, 255, 255)';
  }

  function drawsSomething(element) {
    if (PICTURE_TAGS.has(element.nodeName.toUpperCase())) return true;
    if (Array.from(element.childNodes).some((child) => child.nodeType === 3 && child.data.trim())) return true;
    const style = styleOf(element);
    if (hasOwnBackground(element, style)) return true;
    if (style.boxShadow && style.boxShadow !== 'none') return true;
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const line = style['border' + side + 'Style'];
      if (line && line !== 'none' && line !== 'hidden' && parseFloat(style['border' + side + 'Width']) > 0 &&
        !isTransparentColor(style['border' + side + 'Color'])) return true;
    }
    const view = element.ownerDocument.defaultView || window;
    return ['::before', '::after'].some((part) => {
      const content = view.getComputedStyle(element, part).content;
      return Boolean(content) && content !== 'none' && content !== 'normal';
    });
  }

  // On the page with a box a person can see: not 1px screen-reader text, not off the page's top or
  // left edge, not transparent through an ancestor.
  function isOnShow(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    const view = element.ownerDocument.defaultView || window;
    if (rect.right + (view.scrollX || 0) <= 0 || rect.bottom + (view.scrollY || 0) <= 0) return false;
    if (hiddenByVisibility(styleOf(element))) return false;
    for (let node = element; node; node = renderedParent(node)) {
      const style = styleOf(node);
      if (style.display === 'none' || opacityOf(style) === 0) return false;
    }
    return true;
  }

  function containsPoint(rect, point) {
    return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  }

  // Whether root or something in it, apart from the control, is drawn (at the point, when given).
  function isDrawn(root, control, point) {
    const stack = [root];
    for (let probes = 0; stack.length > 0 && probes < MAX_DRAWN_PROBES; probes += 1) {
      const element = stack.pop();
      if (element === control) continue;
      if ((!point || containsPoint(element.getBoundingClientRect(), point)) && isOnShow(element) &&
        drawsSomething(element)) return true;
      stack.push(...Array.from(element.children).reverse());
    }
    return false;
  }

  // The label a person presses for the control: its index in control.labels, or -1.
  function shownLabelIndex(control) {
    return Array.from(control.labels || []).findIndex((label) => isDrawn(label, control, null));
  }

  function coversMostOf(rect, wrapper) {
    const width = Math.min(rect.right, wrapper.right) - Math.max(rect.left, wrapper.left);
    const height = Math.min(rect.bottom, wrapper.bottom) - Math.max(rect.top, wrapper.top);
    return width > 0 && height > 0 && width * height * 4 >= wrapper.width * wrapper.height;
  }

  function isStyledControl(element) {
    if (!STYLED_CONTROL_TAGS.has(element.nodeName) || String(element.type).toLowerCase() === 'hidden') return false;
    const rect = element.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    if (shownLabelIndex(element) >= 0) return true;
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    let inner = element;
    for (let depth = 0; depth < 3; depth += 1) {
      const wrapper = renderedParent(inner);
      if (!wrapper || wrapper.nodeName === 'BODY') return false;
      const own = coversMostOf(rect, wrapper.getBoundingClientRect());
      if (depth > 0 && !own) return false;
      for (const sibling of Array.from(wrapper.children)) {
        if (sibling !== inner && isDrawn(sibling, element, center)) return true;
      }
      if (own && isOnShow(wrapper) && drawsSomething(wrapper)) return true;
      inner = wrapper;
    }
    return false;
  }

  function isPressedByLabel(element) {
    return element.nodeName === 'INPUT' && LABEL_PRESSED_TYPES.has(String(element.type).toLowerCase());
  }

  // The checkbox, radio or file input that is not on the page itself and is pressed through this
  // label, which then stands for it. The first label that shows something carries it.
  function carriedControl(label) {
    if (label.nodeName !== 'LABEL') return null;
    const control = label.control;
    if (!control || !isPressedByLabel(control) || ACTIONABLE_ROLES.has(explicitRole(label))) return null;
    if (visibilityFor(control) === 'box' && control.getAttribute('aria-hidden') !== 'true' && isReached(control, label)) return null;
    return control.labels[shownLabelIndex(control)] === label ? control : null;
  }

  // The first thing with a box inside an element that has none of its own (display:contents, or a
  // 0x0 link around an absolutely placed child): an element, or a range over its text.
  function boxInside(element) {
    const stack = renderedChildren(element).slice().reverse();
    for (let probes = 0; stack.length > 0 && probes < MAX_DRAWN_PROBES; probes += 1) {
      const node = stack.pop();
      let box = null;
      if (node.nodeType === 3 && node.data.trim()) {
        box = node.ownerDocument.createRange();
        box.selectNodeContents(node);
        if (typeof box.getBoundingClientRect !== 'function') box = null;
      } else if (isElement(node)) {
        const visibility = visibilityFor(node);
        if (!visibility) continue;
        if (visibility === 'box') box = node;
        else stack.push(...renderedChildren(node).filter((child) => visibility !== 'hidden' || isElement(child)).reverse());
      }
      if (!box) continue;
      const rect = box.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return box;
    }
    return null;
  }

  // An <area> has no box: its place is its shape on the picture that uses its map.
  function mapOf(picture) {
    const name = String(picture.getAttribute('usemap') || '').replace(/^[^#]*#/, '');
    if (!name) return null;
    return Array.from(treeRootOf(picture).querySelectorAll('map')).find((map) => map.name === name || map.id === name) || null;
  }

  function areaShape(area) {
    const map = area.closest('map');
    if (!map) return null;
    const picture = Array.from(treeRootOf(area).querySelectorAll('img[usemap]')).find((candidate) =>
      mapOf(candidate) === map && visibilityFor(candidate) === 'box');
    if (!picture) return null;
    const box = picture.getBoundingClientRect();
    const style = styleOf(picture);
    const scaleX = picture.offsetWidth ? box.width / picture.offsetWidth : 1;
    const scaleY = picture.offsetHeight ? box.height / picture.offsetHeight : 1;
    const left = (picture.clientLeft || 0) + (parseFloat(style.paddingLeft) || 0);
    const top = (picture.clientTop || 0) + (parseFloat(style.paddingTop) || 0);
    const width = box.width / scaleX - 2 * (picture.clientLeft || 0) - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    const height = box.height / scaleY - 2 * (picture.clientTop || 0) - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
    const coords = String(area.getAttribute('coords') || '').split(/[\s,;]+/).map(Number).filter(Number.isFinite);
    const shape = String(area.getAttribute('shape') || 'rect').toLowerCase();
    let bounds = [0, 0, width, height];
    let inside = () => true;
    if (shape.startsWith('circ')) {
      if (coords.length < 3) return null;
      const [x, y, radius] = coords;
      bounds = [x - radius, y - radius, x + radius, y + radius];
      inside = (px, py) => (px - x) ** 2 + (py - y) ** 2 < radius ** 2;
    } else if (shape.startsWith('poly')) {
      const corners = [];
      for (let index = 0; index + 1 < coords.length; index += 2) corners.push([coords[index], coords[index + 1]]);
      if (corners.length < 3) return null;
      const xs = corners.map((corner) => corner[0]);
      const ys = corners.map((corner) => corner[1]);
      bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      inside = (px, py) => {
        let odd = false;
        for (let index = 0, last = corners.length - 1; index < corners.length; last = index, index += 1) {
          const [ax, ay] = corners[index];
          const [bx, by] = corners[last];
          if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) odd = !odd;
        }
        return odd;
      };
    } else if (shape !== 'default') {
      if (coords.length < 4) return null;
      bounds = [Math.min(coords[0], coords[2]), Math.min(coords[1], coords[3]), Math.max(coords[0], coords[2]), Math.max(coords[1], coords[3])];
    }
    const [x1, y1, x2, y2] = [Math.max(0, bounds[0]), Math.max(0, bounds[1]), Math.min(width, bounds[2]), Math.min(height, bounds[3])];
    if (!(x2 > x1 && y2 > y1)) return null;
    // Points on the very edge of a shape come last.
    const points = [];
    const onEdge = [];
    const steps = [0.5, 0.3, 0.7, 0.1, 0.9, 0.04, 0.96];
    for (const fy of steps) {
      for (const fx of steps) {
        const px = x1 + (x2 - x1) * fx;
        const py = y1 + (y2 - y1) * fy;
        if (!inside(px, py)) continue;
        const isClear = [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([dx, dy]) => inside(px + dx, py + dy));
        (isClear ? points : onEdge).push({ x: box.left + (left + px) * scaleX, y: box.top + (top + py) * scaleY });
      }
    }
    points.push(...onEdge);
    if (points.length === 0) return null;
    const rect = { x: box.left + (left + x1) * scaleX, y: box.top + (top + y1) * scaleY, width: (x2 - x1) * scaleX, height: (y2 - y1) * scaleY };
    return { picture, points, rect: { ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height } };
  }

  // Daseo delta 190. Behind an inert attribute, or outside the modal dialog on top: a person can
  // press nothing there. The top dialog's backdrop covers the whole window, so a corner names it.
  const blockingModals = new Map();

  function modalsOver(doc) {
    let modals = blockingModals.get(doc);
    if (modals) return modals;
    modals = [];
    try {
      modals = Array.from(doc.querySelectorAll('dialog:modal'));
      let hit = doc.elementFromPoint(1, 1);
      while (hit && hit.shadowRoot && hit.nodeName !== 'DIALOG') {
        const inner = hit.shadowRoot.elementFromPoint(1, 1);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      const top = hit && hit.closest('dialog');
      if (top && top.matches(':modal')) modals = [top];
    } catch {}
    blockingModals.set(doc, modals);
    return modals;
  }

  // Answers per element, since most of them share their ancestors.
  let inertAnswers = new Map();

  function forgetInert() {
    blockingModals.clear();
    inertAnswers = new Map();
  }

  function isBehindInert(element) {
    const path = [];
    let answer = false;
    for (let node = element; node; ) {
      const known = inertAnswers.get(node);
      if (known !== undefined) {
        answer = known;
        break;
      }
      path.push(node);
      const inModal = modalsOver(node.ownerDocument).includes(node);
      if (!inModal && node.hasAttribute('inert')) {
        answer = true;
        break;
      }
      let parent = inModal ? null : renderedParent(node);
      if (!parent) {
        if (!inModal && modalsOver(node.ownerDocument).length > 0) {
          answer = true;
          break;
        }
        try {
          parent = node.ownerDocument.defaultView.frameElement;
        } catch {}
      }
      node = parent;
    }
    for (const node of path) inertAnswers.set(node, answer);
    return answer;
  }

  function explicitRole(element) {
    const role = element.getAttribute('role');
    if (!role || role === 'presentation' || role === 'none') return null;
    return role.split(/\s+/)[0].toLowerCase();
  }

  function isLayoutTable(table) {
    return table !== null && table.hasAttribute('role') && /^\s*(presentation|none)(\s|$)/i.test(table.getAttribute('role') || '');
  }

  function implicitRole(element) {
    const tag = element.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if ((tag === 'a' || tag === 'area') && element.hasAttribute('href')) return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (element.isContentEditable === true) return 'textbox';
    if (tag === 'summary') return 'button';
    if (tag === 'main') return 'main';
    if (tag === 'nav') return 'navigation';
    if (tag === 'header') return 'banner';
    if (tag === 'footer') return 'contentinfo';
    if (tag === 'section') return element.getAttribute('aria-label') ? 'region' : null;
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'table' || tag === 'tr' || tag === 'th' || tag === 'td') {
      if (isLayoutTable(element.closest('table'))) return null;
      if (tag === 'td') return 'cell';
      if (tag === 'th') return 'columnheader';
      return tag === 'tr' ? 'row' : 'table';
    }
    if (tag === 'iframe' || tag === 'frame') return 'iframe';
    if (tag === 'input') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return 'button';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'hidden') return null;
      return 'textbox';
    }
    return null;
  }

  function roleFor(element) {
    const role = explicitRole(element) || implicitRole(element);
    if (role) return role;
    // An element without a role is listed only when it takes a press.
    return takesPress(element, 'generic') ? 'generic' : null;
  }

  // Label and aria-labelledby targets live in the element's own tree, which
  // is a shadow root for web components.
  function treeRootOf(element) {
    const root = element.getRootNode ? element.getRootNode() : element.ownerDocument;
    return root && typeof root.querySelector === 'function' ? root : element.ownerDocument;
  }

  function labelText(element) {
    // A link inside a label is not what the label names ("I agree to <a>the terms</a>").
    if (!isHtmlElement(element) || element.nodeName === 'A') return '';
    if (element.id) {
      const escapedId = window.CSS && typeof window.CSS.escape === 'function'
        ? window.CSS.escape(element.id)
        : String(element.id).replace(/"/g, '\\"');
      const label = treeRootOf(element).querySelector('label[for="' + escapedId + '"]');
      if (label) return normalizeText(namingText(label));
    }
    const closestLabel = element.closest('label');
    return closestLabel ? normalizeText(namingText(closestLabel)) : '';
  }

  function nameFor(element, role) {
    const tag = element.tagName.toLowerCase();
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const root = treeRootOf(element);
      const text = labelledBy.split(/\s+/).map((id) => namingText(root.getElementById ? root.getElementById(id) : element.ownerDocument.getElementById(id))).join(' ');
      const normalized = normalizeText(text);
      if (normalized) return normalized;
    }
    const pieces = [
      element.getAttribute('aria-label'),
      labelText(element),
      element.getAttribute('alt'),
      element.getAttribute('title'),
      tag === 'input' || tag === 'textarea' ? element.getAttribute('placeholder') : null,
      tag === 'input' && !isTextField(element) ? element.value : null,
      role === 'button' || role === 'link' || role === 'heading' || ACTIONABLE_ROLES.has(role)
        ? namingText(element)
        : pressableText(element, role)
    ];
    return normalizeText(pieces.find((piece) => normalizeText(piece).length > 0) || '');
  }

  const MAX_PRESSABLE_NAME = 80;

  // A pressable row, cell, or box is named by its text when that reads as one label. A data row
  // the page lets you select keeps its cells' text below it only, not a second time as its name.
  function pressableText(element, role) {
    if (!PRESSABLE_ROLES.has(role) || !takesPress(element, role)) return null;
    if (role === 'row' && element.querySelectorAll('[role="gridcell"], [role="cell"], [role="rowheader"], td, th').length > 1) return null;
    // Its own text first: a card's picture description would push it over the limit.
    const text = normalizeText(textOf(element)) || normalizeText(namingText(element));
    return text.length <= MAX_PRESSABLE_NAME ? text : null;
  }

  function fingerprintNameFor(element, role, name) {
    if (element.tagName.toLowerCase() !== 'input' || isTextField(element)) return name;
    const mutableValue = normalizeText(element.value);
    if (!mutableValue || name !== mutableValue) return name;
    return '';
  }

  function inheritedDisabled(element) {
    if (!isElement(element)) return false;
    // :disabled knows the rules for form controls (a control in the first legend of a disabled
    // fieldset stays enabled); a custom element only says it with the attribute.
    if (element.matches(':disabled')) return true;
    if (element.localName.includes('-') && element.hasAttribute('disabled')) return true;
    return element.closest('[aria-disabled="true"]') !== null;
  }

  function isActionable(element, role) {
    if (!role || !takesPress(element, role)) return false;
    return hasPressPlace(element) && !inheritedDisabled(element) && !isBehindInert(element);
  }

  // Where a press on the element goes: its own box, its label's, or that of something inside it.
  function hasPressPlace(element) {
    const visibility = visibilityFor(element);
    if (visibility === 'box') return true;
    if (isPressedByLabel(element) && shownLabelIndex(element) >= 0) return true;
    return visibility === 'boxless' && boxInside(element) !== null;
  }

  // Whether the element gets a line of its own: it has a box, or it takes a press through one inside.
  function isListed(element, role, visibility) {
    if (visibility === 'box') return true;
    return visibility === 'boxless' && Boolean(role) && takesPress(element, role) && boxInside(element) !== null;
  }

  function fingerprintFor(element, role, name) {
    return {
      role,
      name: fingerprintNameFor(element, role, name),
      tagName: element.tagName.toLowerCase(),
      type: element.getAttribute('type') || '',
      ariaLabel: element.getAttribute('aria-label') || ''
    };
  }

  function fingerprintMatches(element, fingerprint) {
    const role = roleFor(element) || 'generic';
    const name = nameFor(element, role);
    const current = fingerprintFor(element, role, name);
    return current.role === fingerprint.role &&
      current.name === fingerprint.name &&
      current.tagName === fingerprint.tagName &&
      current.type === fingerprint.type &&
      current.ariaLabel === fingerprint.ariaLabel;
  }

  // Ref numbers stay attached to their element for the life of the document
  // (Playwright MCP and agent-browser do the same). Renumbering from @e1 on
  // every snapshot let a ref read from an older snapshot land on a different
  // element that happened to share the old number and fingerprint, such as the
  // next row's "Delete" button. The resolver itself is rebuilt each snapshot.
  // Elements inside same-origin iframes share this registry; a frame that
  // navigated or was removed leaves its old document without a window.
  // Daseo delta 190: firstRef is the first number the host has not given out in this tab (or this
  // cross-origin frame), whatever document was there, so a new document never says "@e1" again and
  // an old ref can only be stale.
  function ensureRuntime(firstRef) {
    ensureInsertionLog();
    const previous = ${BROWSER_AUTOMATION_RUNTIME};
    if (previous && previous.refs instanceof Map && previous.numbering &&
      previous.numbering.refByElement instanceof WeakMap) {
      previous.numbering.nextRef = Math.max(previous.numbering.nextRef, firstRef);
      return previous;
    }
    const numbering = { refByElement: new WeakMap(), nextRef: firstRef };
    const runtime = {
      refs: new Map(),
      numbering,
      resolve(ref, fingerprint) {
        const element = this.refs.get(ref);
        if (!element || !element.isConnected || !element.ownerDocument.defaultView || !fingerprintMatches(element, fingerprint)) {
          return { ok: false, reason: 'stale_ref' };
        }
        return { ok: true, element };
      }
    };
    Object.defineProperty(window, Symbol.for('paseo.browser-automation'), {
      configurable: true,
      enumerable: false,
      value: runtime
    });
    return runtime;
  }

  function stateAttributes(element, role) {
    const attrs = [];
    if (role === 'heading') {
      const tag = element.tagName.toLowerCase();
      const level = /^h[1-6]$/.test(tag) ? Number(tag.slice(1)) : Number(element.getAttribute('aria-level') || 0);
      if (level) attrs.push('level=' + level);
    }
    if (element.matches?.('input[type="checkbox"], input[type="radio"]')) {
      attrs.push('checked=' + (element.checked ? 'true' : 'false'));
    }
    if (element.getAttribute('aria-checked')) attrs.push('checked=' + element.getAttribute('aria-checked'));
    if (element.getAttribute('aria-expanded')) attrs.push('expanded=' + element.getAttribute('aria-expanded'));
    if (element.getAttribute('aria-pressed')) attrs.push('pressed=' + element.getAttribute('aria-pressed'));
    if (element.getAttribute('aria-selected')) attrs.push('selected=' + element.getAttribute('aria-selected'));
    // Disabled and inert controls get no ref (isActionable); the attribute says why.
    if (ACTIONABLE_ROLES.has(role) && inheritedDisabled(element)) attrs.push('disabled=true');
    if (takesPress(element, role) && isBehindInert(element)) attrs.push('inert=true');
    const value = valueAttribute(element);
    if (value) attrs.push(value);
    if (element === focusedElement) attrs.push('focused=true');
    if (appearingFor(element, styleOf(element))) attrs.push('appearing=true');
    return attrs;
  }

  // The element keyboard input goes to: document.activeElement, followed into
  // open shadow roots and same-origin iframes, whose host element is what the
  // outer document reports as active.
  function deepActiveElement() {
    let active = document.activeElement;
    while (active) {
      if (active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
        continue;
      }
      const inner = isFrameElement(active) ? frameDocument(active) : null;
      const innerActive = inner && inner.activeElement;
      if (innerActive && innerActive !== inner.body && innerActive !== inner.documentElement) {
        active = innerActive;
        continue;
      }
      break;
    }
    if (!active) return null;
    const owner = active.ownerDocument;
    return active === owner.body || active === owner.documentElement ? null : active;
  }

  // Rendered children, following Playwright's ariaSnapshot traversal: a slot
  // renders its assigned light-DOM nodes, and a shadow host renders its
  // unslotted light children followed by its open shadow tree.
  // A same-origin iframe renders its document's body in place of its own
  // (fallback) children; a cross-origin one renders nothing.
  function renderedChildren(element) {
    // What a text field holds is on its own line (valueAttribute), never as child text.
    if (!element || element.nodeName === 'TEXTAREA' || hidesItsText(element)) return [];
    if (isFrameElement(element)) {
      const doc = frameDocument(element);
      const body = doc && (doc.body || doc.documentElement);
      return body ? renderedChildren(body) : [];
    }
    if (element.nodeName === 'IMG') {
      const map = element.hasAttribute('usemap') ? mapOf(element) : null;
      if (!map) return [];
      return Array.from(map.querySelectorAll('area')).filter((area) => areaShape(area)?.picture === element);
    }
    if (skipsItsContents(element)) return [];
    if (isClosedDetails(element)) {
      const summary = detailsSummary(element);
      return summary ? [summary] : [];
    }
    if (element.nodeName === 'SLOT' && typeof element.assignedNodes === 'function') {
      const assigned = element.assignedNodes();
      if (assigned.length) return assigned;
    }
    const children = [];
    for (const child of Array.from(element.childNodes)) {
      // An area is listed with the picture that uses its map.
      if (!child.assignedSlot && child.nodeName !== 'AREA') children.push(child);
    }
    if (element.shadowRoot) {
      for (const child of Array.from(element.shadowRoot.childNodes)) children.push(child);
    }
    return children;
  }

  // Assigns the element's document-lifetime ref and registers it in refs for resolving.
  function refFor(runtime, refs, element) {
    let ref = runtime.numbering.refByElement.get(element);
    if (!ref) {
      ref = '@e' + runtime.numbering.nextRef;
      runtime.numbering.nextRef += 1;
      runtime.numbering.refByElement.set(element, ref);
    }
    refs.set(ref, element);
    return ref;
  }
`;

// Daseo delta 175. A tab that just opened has a document with no body, or no document element at all,
// for a moment. The scripts say so (`pending`) and the host asks again for a while; a document that
// has no body on purpose (XML, a frameset) is not pending once it is loaded.
const DOCUMENT_PENDING_SOURCE = String.raw`
  const pageRoot = document.body || document.documentElement;
  const pending = !document.documentElement || (!document.body && document.readyState === 'loading');
`;

/** What one snapshot may hold in total; a frame's snapshot gets what the page above it left. */
export interface AriaSnapshotLimits {
  nodes: number;
  refs: number;
  text: number;
}

export const ARIA_SNAPSHOT_LIMITS: AriaSnapshotLimits = { nodes: 1500, refs: 500, text: 80_000 };

export interface AriaSnapshotScriptOptions {
  /** The first ref number a new document may use (delta 190). */
  firstRef?: number;
  /** Walk only this element's subtree and keep every other ref. */
  scope?: { ref: string; fingerprint: unknown };
}

export function buildAriaSnapshotScript(
  limits: AriaSnapshotLimits = ARIA_SNAPSHOT_LIMITS,
  options: AriaSnapshotScriptOptions = {},
): string {
  return String.raw`(() => {
  const MARKER = ${JSON.stringify(ARIA_SNAPSHOT_SCRIPT_MARKER)};
  const MAX_NODES = ${Math.max(0, Math.floor(limits.nodes))};
  const MAX_REFS = ${Math.max(0, Math.floor(limits.refs))};
  const MAX_TEXT_LENGTH = ${Math.max(0, Math.floor(limits.text))};
  const SCOPE = ${JSON.stringify(options.scope ?? null)};
${ARIA_SHARED_SOURCE}${DOCUMENT_PENDING_SOURCE}
  // leadingSpace/trailingSpace record whitespace the page had at the edges of the
  // run before normalizeText trimmed it, so the renderer joins inline runs with a
  // space only where the page has one ("<span>T</span><span>h</span>" is "Th").
  function textNode(text, leadingSpace, trailingSpace) {
    const node = { kind: 'text', text };
    if (leadingSpace) node.leadingSpace = true;
    if (trailingSpace) node.trailingSpace = true;
    return node;
  }

  function elementNode(element, role, name) {
    return {
      kind: 'role',
      role: role || 'generic',
      name,
      tagName: element.tagName.toLowerCase(),
      attributes: stateAttributes(element, role),
      children: []
    };
  }

  let nodeCount = 0;
  let refCount = 0;
  let iframeCount = 0;
  let maxDepth = 0;
  let truncated = false;
  let textBudget = MAX_TEXT_LENGTH;
  const runtime = ensureRuntime(${options.firstRef ?? 1});
  // Taken over by the runtime once the walk is done, so a walk that fails costs no ref.
  const refs = SCOPE ? new Map(runtime.refs) : new Map();
  const listedRefs = [];
  const visitedFrames = new Set();
  const focusedElement = deepActiveElement();

  function countNode(depth) {
    if (nodeCount >= MAX_NODES) {
      truncated = true;
      return false;
    }
    nodeCount += 1;
    maxDepth = Math.max(maxDepth, depth);
    return true;
  }

  function cappedText(text) {
    if (text.length <= textBudget) {
      textBudget -= text.length;
      return text;
    }
    truncated = true;
    const capped = text.slice(0, Math.max(0, textBudget));
    textBudget = 0;
    return capped;
  }

  function visitNode(domNode, depth) {
    if (!countNode(depth)) return null;
    if (domNode.nodeType === 3) {
      const raw = String(domNode.textContent || '').replace(/[\u200b\u00ad]/g, '');
      const text = cappedText(normalizeText(raw));
      // A whitespace-only run renders nothing but still separates its neighbours.
      if (!text) return /\s/.test(raw) ? textNode('', true, true) : null;
      return textNode(text, /^\s/.test(raw), /\s$/.test(raw));
    }
    if (!isElement(domNode)) return null;
    const visibility = visibilityFor(domNode);
    if (!visibility) return null;
    if (domNode.getAttribute('aria-hidden') === 'true') return null;

    const children = [];
    const isFrame = isFrameElement(domNode);
    if (isFrame) {
      iframeCount += 1;
      visitedFrames.add(domNode);
    }
    for (const child of renderedChildren(domNode)) {
      if (visibility === 'hidden' && !isElement(child)) continue;
      const childSnapshot = visitNode(child, depth + 1);
      if (childSnapshot) children.push(childSnapshot);
      if (truncated) break;
    }
    if (visibility === 'hidden') {
      return children.length > 0 ? { kind: 'group', block: true, children } : null;
    }

    const element = carriedControl(domNode) || domNode;
    const role = roleFor(element);
    if (!isListed(domNode, role, visibility)) {
      return children.length > 0 ? { kind: 'group', children } : null;
    }
    if (!role && children.length === 0) return null;
    const name = role ? nameFor(element, role) : '';
    const snapshotNode = role
      ? elementNode(element, role, name)
      : { kind: 'group', block: !/^inline/.test(styleOf(domNode).display), children: [] };
    // Say why a frame has no children and where its content comes from; the
    // agent can open a cross-origin frame's URL in its own tab.
    if (isFrame && role && !frameDocument(domNode)) {
      let reachable = false;
      try {
        reachable = Boolean(domNode.contentDocument);
      } catch {}
      snapshotNode.attributes.push(reachable ? 'loading=true' : 'cross-origin=true');
      if (domNode.src) snapshotNode.attributes.push('src=' + String(domNode.src).slice(0, 200));
      const frame = reachable ? null : crossOriginFrameTarget(domNode);
      if (frame) snapshotNode.frame = { path: frame.path, depth };
    }
    snapshotNode.children = children;
    if (role && isActionable(element, role)) {
      if (refCount >= MAX_REFS) {
        truncated = true;
        return snapshotNode;
      }
      refCount += 1;
      snapshotNode.ref = refFor(runtime, refs, element);
      snapshotNode.fingerprint = fingerprintFor(element, role, name);
      listedRefs.push({ ref: snapshotNode.ref, fingerprint: snapshotNode.fingerprint });
    }
    return snapshotNode;
  }

  // The scope element's own line and subtree; null when it is no longer there to be seen.
  function visitScope() {
    const resolved = runtime.resolve(SCOPE.ref, SCOPE.fingerprint);
    if (!resolved.ok) return null;
    const label = isPressedByLabel(resolved.element) ? resolved.element.labels[shownLabelIndex(resolved.element)] : null;
    const start = label && carriedControl(label) ? label : resolved.element;
    const node = start.nodeName === 'AREA' || isReached(start, null) ? visitNode(start, 1) : null;
    return node && node.kind === 'role' ? node : null;
  }

  // What the limits cut off: how big the page is, and its iframes the walk never came to.
  function whatWasCut(within) {
    const scopeRoot = within && within.querySelectorAll ? within : document;
    const frames = [];
    for (const frame of scopeRoot.querySelectorAll('iframe, frame')) {
      if (frames.length >= 10) break;
      if (visitedFrames.has(frame) || visibilityFor(frame) !== 'box' || !isReached(frame, null)) continue;
      const rect = frame.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      frames.push(normalizeText(nameFor(frame, 'iframe') || frame.getAttribute('name') || frame.src || 'unnamed').slice(0, 100));
    }
    return { elements: scopeRoot.querySelectorAll('*').length, frames };
  }

  if (SCOPE) {
    const node = visitScope();
    if (!node) return JSON.stringify({ marker: MARKER, staleRef: true });
    runtime.refs = refs;
    return JSON.stringify({
      marker: MARKER,
      pending: false,
      root: node,
      refs: listedRefs,
      nextRef: runtime.numbering.nextRef,
      truncated,
      ...(truncated ? { cut: whatWasCut(runtime.resolve(SCOPE.ref, SCOPE.fingerprint).element) } : {}),
      stats: { nodeCount, refCount, textLength: 0, iframeCount, maxDepth },
      remaining: { nodes: MAX_NODES - nodeCount, refs: MAX_REFS - refCount, text: textBudget }
    });
  }

  const root = {
    kind: 'role',
    role: 'document',
    name: normalizeText(document.title),
    tagName: 'document',
    attributes: [],
    children: []
  };
  for (const child of renderedChildren(pageRoot)) {
    const childSnapshot = visitNode(child, 1);
    if (childSnapshot) root.children.push(childSnapshot);
    if (truncated) break;
  }

  runtime.refs = refs;
  return JSON.stringify({
    marker: MARKER,
    pending,
    root,
    refs: listedRefs,
    nextRef: runtime.numbering.nextRef,
    truncated,
    ...(truncated ? { cut: whatWasCut(null) } : {}),
    stats: { nodeCount, refCount, textLength: 0, iframeCount, maxDepth },
    remaining: { nodes: MAX_NODES - nodeCount, refs: MAX_REFS - refCount, text: textBudget }
  });
})()`;
}

export const ARIA_SNAPSHOT_SCRIPT = buildAriaSnapshotScript();

export interface AriaFindQuery {
  role: string | null;
  /** Plain name to match; null with a pattern or without a name. */
  name: string | null;
  exact: boolean;
  pattern: { source: string; flags: string } | null;
  limit: number;
}

// browser_find: the snapshot's walk without its node and ref caps, keeping
// only elements whose role and accessible name match. Hidden elements never
// match, as in Playwright's getByRole; actionable matches get the element's
// document-lifetime ref.
export function buildAriaFindScript(query: AriaFindQuery, firstRef = 1): string {
  return String.raw`(() => {
  const MARKER = ${JSON.stringify(ARIA_FIND_SCRIPT_MARKER)};
  const QUERY = ${JSON.stringify(query)};
  const MAX_TEXT = 200;
${ARIA_SHARED_SOURCE}${DOCUMENT_PENDING_SOURCE}
  const runtime = ensureRuntime(${firstRef});
  const focusedElement = deepActiveElement();
  const LANDMARK_ROLES = new Set([
    'banner', 'complementary', 'contentinfo', 'form', 'main', 'navigation', 'region', 'search',
    'dialog', 'alertdialog'
  ]);

  const roleQuery = QUERY.role ? QUERY.role.toLowerCase() : null;
  let nameMatches = () => true;
  if (QUERY.pattern) {
    const pattern = new RegExp(QUERY.pattern.source, QUERY.pattern.flags);
    nameMatches = (name) => pattern.test(name);
  } else if (QUERY.name !== null) {
    const needle = normalizeText(QUERY.name);
    const lowered = needle.toLowerCase();
    nameMatches = QUERY.exact ? (name) => name === needle : (name) => name.toLowerCase().includes(lowered);
  }

  // Up through shadow hosts and frame elements, so a button inside a web
  // component or a same-origin frame still finds the landmark around it.
  function parentAcrossBoundaries(element) {
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode ? element.getRootNode() : null;
    if (root && root.host) return root.host;
    try {
      const view = element.ownerDocument && element.ownerDocument.defaultView;
      return view && view.frameElement ? view.frameElement : null;
    } catch {
      return null;
    }
  }

  function landmarkRoleFor(element) {
    const role = roleFor(element);
    if (role) return LANDMARK_ROLES.has(role) ? role : null;
    const tag = element.tagName.toLowerCase();
    if (tag === 'aside') return 'complementary';
    if (tag === 'dialog') return 'dialog';
    if (tag === 'search') return 'search';
    if (tag === 'form' && (element.getAttribute('aria-label') || element.getAttribute('aria-labelledby'))) return 'form';
    return null;
  }

  function landmarkFor(element) {
    for (let current = parentAcrossBoundaries(element); current; current = parentAcrossBoundaries(current)) {
      const role = landmarkRoleFor(current);
      if (!role) continue;
      const name = nameFor(current, role);
      return name ? role + ' ' + JSON.stringify(name) : role;
    }
    return null;
  }

  // place is the element the match was found at: the control itself, or the label standing for it.
  function describeMatch(element, role, name, place) {
    const match = { role, name, states: stateAttributes(element, role) };
    if (isActionable(element, role)) {
      match.ref = refFor(runtime, runtime.refs, element);
      match.fingerprint = fingerprintFor(element, role, name);
    } else {
      const text = normalizeText(textOf(element));
      if (text && text !== name) match.text = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text;
    }
    const landmark = landmarkFor(place);
    if (landmark) match.landmark = landmark;
    return match;
  }

  const matches = [];
  const frames = [];
  let total = 0;
  const stack = renderedChildren(pageRoot).reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isElement(node)) continue;
    const visibility = visibilityFor(node);
    if (!visibility || node.getAttribute('aria-hidden') === 'true') continue;
    // Daseo delta 110: the host searches a cross-origin frame with the frame's own copy of this script.
    if (visibility === 'box' && isFrameElement(node) && !frameDocument(node)) {
      const frame = crossOriginFrameTarget(node);
      if (frame) frames.push(frame);
    }
    if (visibility !== 'hidden') {
      const element = carriedControl(node) || node;
      const role = roleFor(element);
      if (role && (!roleQuery || role === roleQuery) && isListed(node, role, visibility)) {
        const name = nameFor(element, role);
        if (nameMatches(name)) {
          total += 1;
          if (matches.length < QUERY.limit) matches.push(describeMatch(element, role, name, node));
        }
      }
    }
    const children = renderedChildren(node);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }

  return JSON.stringify({ marker: MARKER, pending, matches, total, frames, nextRef: runtime.numbering.nextRef });
})()`;
}
