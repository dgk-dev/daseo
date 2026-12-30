import { DocumentReplacedError } from "./replaced-document.js";
import type { ScriptPage } from "./snapshot-engine.js";

// Daseo delta 187. An upload button without a file input behind it that the page would name (WEHAGO
// makes one in script and throws it away) still opens the browser's file chooser. Chromium can hand
// that chooser to us instead of showing it: the button is pressed, and the chooser is answered.
//
// Daseo delta 190. The same hand-over keeps the system's dialog off the owner's screen when an
// agent's click, key, or page code opens a chooser by accident. DevTools does not see one opened
// inside an iframe of another site, and hands over no date or colour picker at all; those opened as
// windows on the owner's screen even for a parked tab (measured with Electron 45.8.2). A guard in
// the page stops them there: each comes from a click on the control, or from a script call.

const CHOOSER_WAIT_MS = 3_000;
/** What a command set off can open a moment later (a timer in the page's own click handler). */
export const PICKER_GUARD_LINGER_MS = 700;

export type FileChoice = "chosen" | "no-chooser" | "single-file-only";

type DebuggerCommand = (command: string, params?: Record<string, unknown>) => Promise<unknown>;

export interface FileChooserHold {
  /** The first chooser opened since the hold began. */
  opened(): Record<string, unknown> | null;
  whenOpened(timeoutMs: number): Promise<Record<string, unknown> | null>;
  release(): void;
}

/** One tab's file choosers: handed over while anyone holds it, shown to the person otherwise. */
export class FileChooserInterception {
  private holds = 0;
  private enabled: Promise<void> | null = null;
  private lingering: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(chooser: Record<string, unknown>) => void>();
  private readonly send: DebuggerCommand;
  private readonly lingerMs: number;

  public constructor(input: {
    send: DebuggerCommand;
    subscribe: (listener: (method: string, params?: Record<string, unknown>) => void) => void;
    lingerMs?: number;
  }) {
    this.send = input.send;
    this.lingerMs = input.lingerMs ?? PICKER_GUARD_LINGER_MS;
    input.subscribe((method, params) => {
      if (method !== "Page.fileChooserOpened") return;
      for (const listener of this.listeners) listener(params ?? {});
    });
  }

  public async hold(): Promise<FileChooserHold> {
    this.holds += 1;
    if (this.lingering) clearTimeout(this.lingering);
    this.lingering = null;
    let chooser: Record<string, unknown> | null = null;
    let wake: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const listener = (found: Record<string, unknown>) => {
      chooser ??= found;
      wake();
    };
    this.listeners.add(listener);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.listeners.delete(listener);
      this.holds -= 1;
      if (this.holds === 0) this.lingering = setTimeout(() => this.stop(), this.lingerMs);
    };
    try {
      this.enabled ??= this.start();
      await this.enabled;
    } catch (error) {
      this.enabled = null;
      release();
      throw error;
    }
    return {
      opened: () => chooser,
      whenOpened: async (timeoutMs) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        });
        await Promise.race([opened, expired]);
        clearTimeout(timer);
        return chooser;
      },
      release,
    };
  }

  /** The debugger went away, and the interception with it. */
  public detached(): void {
    this.enabled = null;
  }

  private async start(): Promise<void> {
    await this.send("Page.enable");
    await this.send("Page.setInterceptFileChooserDialog", { enabled: true });
  }

  private stop(): void {
    this.lingering = null;
    if (this.holds > 0 || !this.enabled) return;
    this.enabled = null;
    // A chooser the person opens later must show as always.
    void this.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => undefined);
  }
}

export async function chooseFilesThroughPage(input: {
  files: string[];
  press: () => Promise<boolean>;
  send: DebuggerCommand;
  interception: FileChooserInterception;
  waitMs?: number;
}): Promise<FileChoice> {
  const hold = await input.interception.hold();
  try {
    if (!(await input.press())) return "no-chooser";
    const answer = await hold.whenOpened(input.waitMs ?? CHOOSER_WAIT_MS);
    if (!answer || typeof answer.backendNodeId !== "number") return "no-chooser";
    if (answer.mode === "selectSingle" && input.files.length > 1) return "single-file-only";
    await input.send("DOM.setFileInputFiles", {
      backendNodeId: answer.backendNodeId,
      files: input.files,
    });
    return "chosen";
  } finally {
    hold.release();
  }
}

/** What the page guard kept closed: a file chooser, or the browser's own picker of a field type. */
export interface KeptPicker {
  kind: "file" | "picker";
  type: string;
}

const GUARD = "window[Symbol.for('paseo.browser-automation.pickers')]";

/**
 * Keeps the browser's choosers, pickers, and suggestion lists closed in the document and its
 * same-origin frames until finishPickerGuardScript has run and its linger is over. With
 * `personMayOpen` (page code, which sends no input of its own and can run for 14 s) a chooser the
 * person opens in the tab meanwhile shows as always: real input is theirs then.
 */
export function armPickerGuardScript(options: { personMayOpen?: boolean } = {}): string {
  const personMayOpen = options.personMayOpen === true;
  return String.raw`(() => {
  const running = ${GUARD};
  if (running) {
    clearTimeout(running.timer);
    running.kept = null;
    running.personMayOpen = ${personMayOpen};
    running.personAt = -Infinity;
    if (!running.personMayOpen) running.closeLists();
    return true;
  }
  const PICKERS = ['date', 'datetime-local', 'month', 'week', 'time', 'color'];
  const guard = { kept: null, timer: 0, undo: [], personMayOpen: ${personMayOpen}, personAt: -Infinity };
  const views = [];
  // Suggestions of a datalist open as a window of their own while text is typed, and again when a
  // field that still has the focus gets its list attribute back (6 of 6 times). So such a field
  // gets it back when it loses the focus or the person uses it. The page's code still sees it.
  const lists = window[Symbol.for('paseo.browser-automation.held-lists')] ??= new Map();
  const giveBack = (field) => {
    const held = lists.get(field);
    lists.delete(field);
    held.stopWaiting();
    for (const name of ['list', 'getAttribute', 'hasAttribute']) delete field[name];
    if (!field.hasAttribute('list')) field.setAttribute('list', held.id);
  };
  const holdList = (field) => {
    const id = field.getAttribute('list');
    const { getAttribute, hasAttribute } = field;
    field.removeAttribute('list');
    const mask = (name, property) => Object.defineProperty(field, name, { configurable: true, ...property });
    mask('list', { get: () => {
      const target = field.getRootNode().getElementById?.(id);
      return target?.localName === 'datalist' ? target : null;
    } });
    mask('getAttribute', { value: (name) => String(name).toLowerCase() === 'list' ? id : getAttribute.call(field, name) });
    mask('hasAttribute', { value: (name) => String(name).toLowerCase() === 'list' || hasAttribute.call(field, name) });
    lists.set(field, { id, stopWaiting: () => {} });
  };
  const releaseLists = () => {
    for (const [field, held] of Array.from(lists)) {
      const focused = () => field.isConnected && field.getRootNode().activeElement === field;
      if (!focused()) { giveBack(field); continue; }
      const used = (event) => { if (event.isTrusted) giveBack(field); };
      const left = () => setTimeout(() => { if (lists.get(field) === held && !focused()) giveBack(field); }, 0);
      held.stopWaiting();
      for (const type of ['pointerdown', 'keydown']) field.addEventListener(type, used, true);
      field.addEventListener('blur', left);
      held.stopWaiting = () => {
        for (const type of ['pointerdown', 'keydown']) field.removeEventListener(type, used, true);
        field.removeEventListener('blur', left);
        held.stopWaiting = () => {};
      };
    }
  };
  guard.closeLists = () => {
    for (const held of lists.values()) held.stopWaiting();
    for (const view of views) {
      for (const field of view.document?.querySelectorAll('input[list]') ?? []) {
        if (!lists.has(field)) holdList(field);
      }
    }
    if (!guard.undo.includes(releaseLists)) guard.undo.push(releaseLists);
  };
  // The agent's own clicks and keys are real input too, but none is sent while page code runs.
  const onInput = (event) => { if (event.isTrusted && guard.personMayOpen) guard.personAt = performance.now(); };
  const byPerson = () => guard.personMayOpen && performance.now() - guard.personAt < 1000;
  const keep = (type) => { guard.kept ??= { kind: type === 'file' ? 'file' : 'picker', type }; };
  const opens = (element) => element && element.nodeName === 'INPUT' && (element.type === 'file' || PICKERS.includes(element.type));
  const onClick = (event) => {
    const element = event.composedPath()[0];
    if (!opens(element) || element.disabled || byPerson()) return;
    keep(element.type);
    event.preventDefault();
  };
  const replace = (owner, name, make) => {
    const own = Object.getOwnPropertyDescriptor(owner, name);
    if (!own || !own.configurable || typeof own.value !== 'function') return;
    Object.defineProperty(owner, name, { ...own, value: make(own.value) });
    guard.undo.push(() => Object.defineProperty(owner, name, own));
  };
  const watch = (view, depth) => {
    views.push(view);
    view.addEventListener('click', onClick, true);
    guard.undo.push(() => view.removeEventListener('click', onClick, true));
    for (const type of ['pointerdown', 'keydown']) {
      view.addEventListener(type, onInput, true);
      guard.undo.push(() => view.removeEventListener(type, onInput, true));
    }
    // An input that was never put into the page has no window above it to hear its click.
    const hear = (element) => {
      if (opens(element) && !element.isConnected) element.addEventListener('click', onClick, { once: true, capture: true });
    };
    replace(view.HTMLElement.prototype, 'click', (click) => function () {
      hear(this);
      return click.call(this);
    });
    replace(view.EventTarget.prototype, 'dispatchEvent', (dispatch) => function (event) {
      if (event?.type === 'click') hear(this);
      return dispatch.call(this, event);
    });
    for (const field of ['HTMLInputElement', 'HTMLSelectElement']) {
      replace(view[field].prototype, 'showPicker', (show) => function () {
        if (byPerson()) return show.call(this);
        keep(this.type);
      });
    }
    for (const name of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
      replace(view, name, (show) => (...args) => {
        if (byPerson()) return show.apply(view, args);
        keep('file');
        return Promise.reject(new view.DOMException('The user aborted a request.', 'AbortError'));
      });
    }
    if (depth === 0) return;
    for (const frame of view.document.querySelectorAll('iframe, frame')) {
      try {
        if (frame.contentDocument && frame.contentWindow) watch(frame.contentWindow, depth - 1);
      } catch {}
    }
  };
  watch(window, 4);
  if (!guard.personMayOpen) guard.closeLists();
  Object.defineProperty(window, Symbol.for('paseo.browser-automation.pickers'), { configurable: true, enumerable: false, value: guard });
  return true;
})()`;
}

/** What was kept closed; the guard goes after \`lingerMs\`, at once when that is 0. */
export function finishPickerGuardScript(lingerMs = PICKER_GUARD_LINGER_MS): string {
  return String.raw`(() => {
    const guard = ${GUARD};
    if (!guard) return null;
    const end = () => {
      for (const undo of guard.undo.reverse()) { try { undo(); } catch {} }
      guard.undo = [];
      if (${GUARD} === guard) delete ${GUARD};
    };
    clearTimeout(guard.timer);
    if (${lingerMs} === 0) end();
    else guard.timer = setTimeout(end, ${lingerMs});
    return guard.kept;
  })()`;
}

const GUARD_ANSWER_MS = 500;

async function runGuardScript(page: ScriptPage, code: string): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), GUARD_ANSWER_MS);
  });
  try {
    // A page that has gone, or waits on its own dialog, answers nothing.
    return await Promise.race([page.executeJavaScript(code).catch(() => null), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs an agent's input or page code with every chooser and picker kept off the owner's screen. */
export async function withPickersClosed<T>(
  tab: {
    holdFileChoosers?(): Promise<FileChooserHold>;
    getURL(): string;
    documentNumber?(): number;
  },
  page: ScriptPage,
  run: () => Promise<T>,
  options: { personMayOpen?: boolean } = {},
): Promise<{ value: T; kept: KeptPicker | null }> {
  if (!tab.holdFileChoosers) return { value: await run(), kept: null };
  const document = tab.documentNumber?.();
  const [hold] = await Promise.all([
    // DevTools' hand-over cannot tell whose chooser it is. With DevTools open elsewhere, or while
    // the person may open one, the page guard stands alone.
    options.personMayOpen ? null : tab.holdFileChoosers().catch(() => null),
    runGuardScript(page, armPickerGuardScript(options)),
  ]);
  try {
    // Delta 191: the page was replaced while the guard went up, and what the input was aimed at
    // with it. Page code names no element it was shown, and runs in the page that is there.
    if (!options.personMayOpen && tab.documentNumber?.() !== document) {
      throw new DocumentReplacedError(tab.getURL());
    }
    const value = await run();
    const kept = readKeptPicker(await runGuardScript(page, finishPickerGuardScript()));
    return { value, kept: hold?.opened() ? { kind: "file", type: "file" } : kept };
  } finally {
    hold?.release();
  }
}

/** Ends the guard at once, for a command that means to open a chooser. */
export async function endPickerGuard(page: ScriptPage): Promise<void> {
  await runGuardScript(page, finishPickerGuardScript(0));
}

function readKeptPicker(value: unknown): KeptPicker | null {
  if (!value || typeof value !== "object") return null;
  const { kind, type } = value as Record<string, unknown>;
  if ((kind !== "file" && kind !== "picker") || typeof type !== "string") return null;
  return { kind, type };
}

const PICKER_VALUE_FORMS: Record<string, string> = {
  date: "2026-12-31",
  "datetime-local": "2026-12-31T14:30",
  month: "2026-12",
  week: "2026-W52",
  time: "14:30",
  color: "#1a2b3c",
};

export function pickerValueForm(type: string): string | undefined {
  return PICKER_VALUE_FORMS[type];
}

/** What the result adds about a picker that was kept closed. */
export function describeKeptPicker(kept: KeptPicker): string {
  const form = PICKER_VALUE_FORMS[kept.type];
  return form
    ? `the browser's ${kept.type} picker was kept closed; set the field with browser_fill (value like ${form})`
    : "the browser's list was kept closed; use browser_select";
}
