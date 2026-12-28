import type { ScriptPage } from "./snapshot-engine.js";

// Daseo delta 187. Text put into a field in one piece is refused by some Korean business sites
// (WEHAGO's date boxes): they build the value from key presses and put the old one back. The type
// command compares the field before and after, and types such a field key by key once.

const PROBE = "Symbol.for('paseo.browser-automation.typed-value')";

export type TypedOutcome = "taken" | "refused";

/** Remembers what the fields hold and starts watching for changes; false for a box without a value. */
export function armTypedValueScript(elementExpression: string): string {
  return String.raw`(() => {
    const element = ${elementExpression};
    if (!element || !('value' in element) || element.isContentEditable) return false;
    // The browser's own date and time boxes read keys in the order of the locale: a wrong date.
    if (['date', 'time', 'month', 'week', 'datetime-local', 'range', 'color'].includes(element.type)) return false;
    const rect = element.getBoundingClientRect();
    const style = (element.ownerDocument.defaultView || window).getComputedStyle(element);
    // An editor's hidden input (a terminal, a code editor) empties itself after every input.
    if (rect.width < 8 || rect.height < 8 || Number(style.opacity || '1') === 0) return false;
    const doc = element.ownerDocument;
    const fields = () => Array.from(doc.querySelectorAll('input,textarea'), (field) => field.value);
    // What the page draws around the box means it used the text (a chip, a suggestion list).
    let drew = false;
    const observer = new MutationObserver(() => { drew = true; });
    observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true });
    const before = fields();
    const changed = () => {
      if (observer.takeRecords().length > 0) drew = true;
      const after = fields();
      return drew || !element.isConnected || after.length !== before.length ||
        after.some((value, index) => value !== before[index]);
    };
    window[${PROBE}] = {
      changed,
      state: () => fields().join('\n'),
      stop: () => { observer.disconnect(); delete window[${PROBE}]; },
    };
    return true;
  })()`;
}

/** Text put in at once is there when the call answers; this covers a page that is slow to show it. */
export const TEXT_WAIT_MS = 150;
/** Keys are sent without an answer: the page may still be working through them. */
export const KEYS_WAIT_MS = 1_000;

/**
 * Whether anything came of the text, looked for up to `waitMs`. With `settled` it then waits until
 * the fields hold still, so the next command does not read half of the keys. The values stay in
 * the page.
 */
export async function readTypedOutcome(
  page: ScriptPage,
  options: { waitMs: number; settled?: boolean },
): Promise<TypedOutcome> {
  const taken = await page.executeJavaScript(String.raw`(async () => {
    const probe = window[${PROBE}];
    if (!probe) return true;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const deadline = performance.now() + ${options.waitMs};
    while (!probe.changed() && performance.now() < deadline) await sleep(10);
    const taken = probe.changed();
    for (let state = probe.state(); taken && ${options.settled === true} && performance.now() < deadline; ) {
      await sleep(40);
      const next = probe.state();
      if (next === state) break;
      state = next;
    }
    probe.stop();
    return taken;
  })()`);
  return taken === false ? "refused" : "taken";
}

/**
 * Daseo delta 190. What an editor (contenteditable) made of a text that was to replace all it held.
 * Editors keep their own model and may refuse the input or leave the old text in. Compared by
 * letters and digits, since an editor may space, bullet, or quote the text its own way.
 */
export function readEditorScript(
  elementExpression: string,
  input: { text: string; before: string; waitMs: number },
): string {
  return String.raw`(async () => {
    const element = ${elementExpression};
    if (!element) return { took: true };
    const text = ${JSON.stringify(input.text)};
    const before = ${JSON.stringify(input.before)};
    const letters = (value) => value.normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');
    const now = () => element.innerText || '';
    const took = () => {
      const wanted = letters(text);
      // Nothing to compare in a text of signs or pictures only: any change counts.
      if (!wanted) return text.trim() ? now() !== before : letters(now()) === '';
      const holds = letters(now());
      if (holds === wanted) return true;
      const at = holds.indexOf(wanted);
      if (at < 0) return false;
      // More than the text: a placeholder or a caption is fine, the old text is not.
      const old = letters(before);
      const rest = holds.slice(0, at) + holds.slice(at + wanted.length);
      return !old || !rest.includes(old);
    };
    const deadline = performance.now() + ${input.waitMs};
    while (!took() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    return { took: took(), holds: now().replace(/\s+/g, ' ').trim().slice(0, 200) };
  })()`;
}

export const EDITOR_WAIT_MS = 500;

/** Fields that take a value in one form only, which typing in the order of the locale misses. */
const DATE_TYPES_SOURCE = "['date', 'datetime-local', 'month', 'week', 'time']";

/**
 * Whether the element takes text at all; a select or a focusable box that is no text input gets
 * keys. A date or time box answers with its type: inserted text does nothing there.
 */
export function takesTextScript(elementExpression: string): string {
  return String.raw`(() => {
    const __DASEO_TAKES_TEXT__ = true;
    const element = ${elementExpression};
    if (!element) return true;
    if (element.isContentEditable) return true;
    const tag = element.tagName ? element.tagName.toLowerCase() : '';
    if (tag === 'select') return false;
    if (tag === 'input' && ${DATE_TYPES_SOURCE}.includes(element.type)) return element.type;
    return tag === 'input' || tag === 'textarea' || element.tabIndex < 0;
  })()`;
}

/**
 * Daseo delta 190. Chromium puts inserted text where the page's text selection was last, and a
 * focused button, box, or empty page does not move it: the text went into a field that had lost the
 * focus. Answers which element has the focus when it takes no text ("" for none), the type of a
 * date box, and null when it takes text (or when a closed shadow root hides what is focused).
 */
export const FOCUS_WITHOUT_TEXT_SCRIPT = String.raw`(() => {
  const __DASEO_FOCUS_WITHOUT_TEXT__ = true;
  let element = document.activeElement;
  for (let depth = 0; element && depth < 16; depth += 1) {
    let inner = element.shadowRoot;
    if (!inner && /^i?frame$/i.test(element.tagName)) {
      try { inner = element.contentDocument; } catch {}
      if (!inner) return null;
    }
    if (!inner || !inner.activeElement) break;
    element = inner.activeElement;
  }
  if (!element || element.ownerDocument.designMode === 'on') return element ? null : '';
  if (element.isContentEditable || element.editContext) return null;
  const tag = element.localName;
  if (tag === 'textarea') return null;
  if (tag === 'input') {
    if (${DATE_TYPES_SOURCE}.includes(element.type)) return { dateType: element.type };
    const typeless = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'];
    if (!typeless.includes(element.type)) return null;
  } else if (tag.includes('-') && !element.shadowRoot) {
    return null;
  }
  if (tag === 'body' || tag === 'html') return '';
  const kind = element.getAttribute('role') || (tag === 'input' ? element.type : tag);
  const name = (element.getAttribute('aria-label') || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return name ? kind + ' ' + JSON.stringify(name) : kind;
})()`;

/** The first character that no key types; such a text cannot be sent as keys. */
export function characterWithoutKey(text: string): string | null {
  return /[^\x20-\x7e\n]/u.exec(text)?.[0] ?? null;
}
