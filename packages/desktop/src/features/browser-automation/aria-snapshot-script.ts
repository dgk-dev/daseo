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

  function styleOf(element) {
    const view = element.ownerDocument && element.ownerDocument.defaultView;
    return (view || window).getComputedStyle(element);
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
    const opacity = Number(style.opacity);
    if (!(opacity < 1)) return false;
    const animations = typeof element.getAnimations === 'function' ? element.getAnimations() : [];
    if (animations.some(animationEndsVisible)) return true;
    if (opacity !== 0 || !declaresMotion(style)) return false;
    const at = insertedAt(element);
    return at !== null && performance.now() - at < APPEARING_WINDOW_MS;
  }

  function visibilityFor(element) {
    if (!isElement(element)) return false;
    const style = styleOf(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (Number(style.opacity) === 0 && !appearingFor(element, style)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? 'box' : 'boxless';
  }

  function explicitRole(element) {
    const role = element.getAttribute('role');
    if (!role || role === 'presentation' || role === 'none') return null;
    return role.split(/\s+/)[0].toLowerCase();
  }

  function implicitRole(element) {
    const tag = element.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'a' && element.hasAttribute('href')) return 'link';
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
    if (tag === 'table') return 'table';
    if (tag === 'tr') return 'row';
    if (tag === 'th') return 'columnheader';
    if (tag === 'td') return 'cell';
    if (tag === 'iframe' || tag === 'frame') return 'iframe';
    if (tag === 'input') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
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
    if (!isHtmlElement(element)) return '';
    if (element.id) {
      const escapedId = window.CSS && typeof window.CSS.escape === 'function'
        ? window.CSS.escape(element.id)
        : String(element.id).replace(/"/g, '\\"');
      const label = treeRootOf(element).querySelector('label[for="' + escapedId + '"]');
      if (label) return normalizeText(textOf(label));
    }
    const closestLabel = element.closest('label');
    return closestLabel ? normalizeText(textOf(closestLabel)) : '';
  }

  function nameFor(element, role) {
    const tag = element.tagName.toLowerCase();
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const root = treeRootOf(element);
      const text = labelledBy.split(/\s+/).map((id) => textOf(root.getElementById ? root.getElementById(id) : element.ownerDocument.getElementById(id))).join(' ');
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
        ? textOf(element)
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
    const text = normalizeText(textOf(element));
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
    if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') return true;
    if (element.closest('fieldset[disabled]')) return true;
    return element.closest('[aria-disabled="true"]') !== null;
  }

  function isActionable(element, role) {
    if (!role || !takesPress(element, role)) return false;
    if (visibilityFor(element) !== 'box') return false;
    if (inheritedDisabled(element)) return false;
    return true;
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
  // keepRefs (browser_find) adds to the refs of the latest snapshot instead of
  // starting a new set, so the snapshot's refs keep resolving.
  function ensureRuntime(keepRefs) {
    ensureInsertionLog();
    const previous = ${BROWSER_AUTOMATION_RUNTIME};
    if (keepRefs && previous && previous.refs instanceof Map && previous.numbering &&
      previous.numbering.refByElement instanceof WeakMap) {
      return previous;
    }
    const numbering = previous && previous.numbering && previous.numbering.refByElement instanceof WeakMap
      ? previous.numbering
      : { refByElement: new WeakMap(), nextRef: 1 };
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
    // Disabled controls get no ref (isActionable); the attribute says why.
    if (ACTIONABLE_ROLES.has(role) && inheritedDisabled(element)) attrs.push('disabled=true');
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
    if (element.nodeName === 'SLOT' && typeof element.assignedNodes === 'function') {
      const assigned = element.assignedNodes();
      if (assigned.length) return assigned;
    }
    const children = [];
    for (const child of Array.from(element.childNodes)) {
      if (!child.assignedSlot) children.push(child);
    }
    if (element.shadowRoot) {
      for (const child of Array.from(element.shadowRoot.childNodes)) children.push(child);
    }
    return children;
  }

  // Assigns the element's document-lifetime ref and registers it for resolving.
  function refFor(runtime, element) {
    let ref = runtime.numbering.refByElement.get(element);
    if (!ref) {
      ref = '@e' + runtime.numbering.nextRef;
      runtime.numbering.nextRef += 1;
      runtime.numbering.refByElement.set(element, ref);
    }
    runtime.refs.set(ref, element);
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

export function buildAriaSnapshotScript(limits: AriaSnapshotLimits = ARIA_SNAPSHOT_LIMITS): string {
  return String.raw`(() => {
  const MARKER = ${JSON.stringify(ARIA_SNAPSHOT_SCRIPT_MARKER)};
  const MAX_NODES = ${Math.max(0, Math.floor(limits.nodes))};
  const MAX_REFS = ${Math.max(0, Math.floor(limits.refs))};
  const MAX_TEXT_LENGTH = ${Math.max(0, Math.floor(limits.text))};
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
  const runtime = ensureRuntime(false);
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

    const role = roleFor(domNode);
    const name = role ? nameFor(domNode, role) : '';
    const children = [];
    for (const child of renderedChildren(domNode)) {
      const childSnapshot = visitNode(child, depth + 1);
      if (childSnapshot) children.push(childSnapshot);
      if (truncated) break;
    }

    const isFrame = isFrameElement(domNode);
    if (isFrame) {
      iframeCount += 1;
    }

    if (visibility === 'boxless') {
      return children.length > 0 ? { kind: 'group', children } : null;
    }
    if (!role && children.length === 0) return null;
    const snapshotNode = role
      ? elementNode(domNode, role, name)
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
    if (role && isActionable(domNode, role) && refCount < MAX_REFS) {
      const ref = refFor(runtime, domNode);
      const fingerprint = fingerprintFor(domNode, role, name);
      refCount += 1;
      snapshotNode.ref = ref;
      snapshotNode.fingerprint = fingerprint;
    } else if (role && isActionable(domNode, role)) {
      truncated = true;
    }
    return snapshotNode;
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

  return JSON.stringify({
    marker: MARKER,
    pending,
    root,
    refs: Array.from(runtime.refs.entries()).map(([ref, element]) => {
      const role = roleFor(element) || 'generic';
      const name = nameFor(element, role);
      return { ref, fingerprint: fingerprintFor(element, role, name) };
    }),
    truncated,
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
export function buildAriaFindScript(query: AriaFindQuery): string {
  return String.raw`(() => {
  const MARKER = ${JSON.stringify(ARIA_FIND_SCRIPT_MARKER)};
  const QUERY = ${JSON.stringify(query)};
  const MAX_TEXT = 200;
${ARIA_SHARED_SOURCE}${DOCUMENT_PENDING_SOURCE}
  const runtime = ensureRuntime(true);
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

  function describeMatch(element, role, name) {
    const match = { role, name, states: stateAttributes(element, role) };
    if (isActionable(element, role)) {
      match.ref = refFor(runtime, element);
      match.fingerprint = fingerprintFor(element, role, name);
    } else {
      const text = normalizeText(textOf(element));
      if (text && text !== name) match.text = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + '…' : text;
    }
    const landmark = landmarkFor(element);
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
    const role = roleFor(node);
    if (visibility === 'box' && role && (!roleQuery || role === roleQuery)) {
      const name = nameFor(node, role);
      if (nameMatches(name)) {
        total += 1;
        if (matches.length < QUERY.limit) matches.push(describeMatch(node, role, name));
      }
    }
    const children = renderedChildren(node);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }

  return JSON.stringify({ marker: MARKER, pending, matches, total, frames });
})()`;
}
