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

/** Whether the element takes text at all; a focusable box that is no text input gets keys. */
export function takesTextScript(elementExpression: string): string {
  return String.raw`(() => {
    const __DASEO_TAKES_TEXT__ = true;
    const element = ${elementExpression};
    if (!element) return true;
    if (element.isContentEditable) return true;
    const tag = element.tagName ? element.tagName.toLowerCase() : '';
    return tag === 'input' || tag === 'textarea' || tag === 'select' || element.tabIndex < 0;
  })()`;
}
