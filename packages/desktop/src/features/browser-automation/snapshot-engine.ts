import type { BrowserAutomationFindMatch } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import {
  ARIA_FIND_SCRIPT_MARKER,
  ARIA_SNAPSHOT_LIMITS,
  ARIA_SNAPSHOT_SCRIPT_MARKER,
  BROWSER_AUTOMATION_RUNTIME,
  FIELD_WRITES_SOURCE,
  buildAriaFindScript,
  buildAriaSnapshotScript,
  type AriaFindQuery,
  type AriaSnapshotLimits,
  type AriaSnapshotScriptOptions,
} from "./aria-snapshot-script.js";
import { FrameLocator, frameRef, runFrameScript, type TabFrame } from "./frames.js";
import { askAgainWhenReplaced } from "./replaced-document.js";

/** Runs page scripts in one document: the tab's main frame or one of its frames. */
export interface ScriptPage {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}

export interface SnapshotPage extends ScriptPage {
  getURL(): string;
  /** Daseo delta 110: the tab's frames below its main frame, for cross-origin frame content. */
  listFrames?(): TabFrame[];
}

/**
 * Where a ref's element lives: the document that runs its scripts, an expression that resolves the
 * element there, and the frame (null for the main frame's document and its same-origin frames).
 */
export interface BrowserRefTarget {
  page: ScriptPage;
  elementExpression: string;
  frame: TabFrame | null;
}

export interface BrowserAriaSnapshot {
  format: "aria-yaml";
  snapshot: string;
  truncated: boolean;
  stats: BrowserAriaSnapshotStats;
}

export interface BrowserAriaSnapshotStats {
  nodeCount: number;
  refCount: number;
  textLength: number;
  iframeCount?: number;
  maxDepth?: number;
}

interface SnapshotNode {
  kind: "role" | "text" | "group";
  /** A cross-origin iframe the host can walk with the frame's own script (delta 110). */
  frame?: { path: number[]; depth: number };
  role?: string;
  name?: string;
  text?: string;
  tagName?: string;
  attributes?: string[];
  ref?: string;
  fingerprint?: BrowserRefFingerprint;
  children?: SnapshotNode[];
  /** Groups only: the element lays out as a block, so its text never joins a neighbour's line. */
  block?: boolean;
  /** Text only: the page had whitespace before/after this run. An empty text node is a
   *  whitespace-only run: it renders nothing but separates its neighbours. */
  leadingSpace?: boolean;
  trailingSpace?: boolean;
}

interface BrowserRefFingerprint {
  role: string;
  name: string;
  tagName: string;
  type: string;
  ariaLabel: string;
}

interface RawAriaSnapshot {
  marker: string;
  /** The document had no body yet (delta 175). */
  pending: boolean;
  root: SnapshotNode;
  refs: BrowserRefMetadata[];
  truncated: boolean;
  /** Delta 190: the first ref number this document has not used; null from an older script. */
  nextRef: number | null;
  /** Delta 190: what the limits cut off; null when nothing was. */
  cut: SnapshotCut | null;
  stats: BrowserAriaSnapshotStats;
  /** What the snapshot's limits left for frames below it; null from an older script. */
  remaining: AriaSnapshotLimits | null;
}

interface SnapshotCut {
  /** Elements in the page, or in the subtree a ref asked for. */
  elements: number;
  /** Iframes the walk never came to, by name or address. */
  frames: string[];
}

interface BrowserRefMetadata {
  ref: string;
  fingerprint: BrowserRefFingerprint;
  /** A ref inside a cross-origin frame: the frame and the ref its own script gave the element. */
  frame?: { id: number; innerRef: string };
}

interface BrowserRefState {
  refs: Map<string, BrowserRefMetadata>;
}

/**
 * Daseo delta 190. The numbers a tab has given out. They go up for the tab's life, whatever page or
 * frame document is loaded, so an old ref never names an element of another document.
 */
interface TabNumbering {
  nextRef: number;
  nextFrame: number;
  /** By Electron frame id: the frame's number in refs (`@f2e5`) and its own next ref number. */
  frames: Map<number, { number: number; nextRef: number }>;
}

// A frame inside a frame inside a frame is as deep as pages go in practice (a payment form's
// 3-D Secure challenge inside the form); deeper frames stay one line.
const MAX_FRAME_DEPTH = 4;

export interface BrowserFindResult {
  matches: BrowserAutomationFindMatch[];
  total: number;
}

export type BrowserRefActionResult =
  | { ok: true }
  | { ok: false; reason: "stale_ref" | "missing_ref" };

/**
 * Delta 190: what the field did with the text. `holds` is what it shows now, left out where a
 * snapshot would hide it (delta 175). `too_long` and `read_only` left the field untouched.
 */
export type BrowserFillResult =
  | { ok: true; holds?: string }
  | {
      ok: false;
      reason: "read_only" | "too_long" | "rejected" | "stale";
      limit?: number;
      holds?: string;
    };

/** One option of a select, as a failed choice lists it. */
export interface BrowserSelectOption {
  value: string;
  label: string;
  disabled: boolean;
}

/** Delta 175: why a select kept its choice. Never carries what was asked for. */
export interface BrowserSelectFailure {
  ok: false;
  reason: "not_a_select" | "select_disabled" | "no_match" | "ambiguous_label" | "option_disabled";
  /** The options to choose from; for an ambiguous label, only those that share it. */
  options: BrowserSelectOption[];
  optionCount: number;
}

export type BrowserSelectResult =
  | {
      ok: true;
      value: string;
      label?: string;
      /** Delta 176: the page changed the field afterwards; the label only for a caller that may see it. */
      changedAfterwards?: { label?: string };
    }
  | BrowserRefFailure
  | BrowserSelectFailure;

type BrowserRefFailure = Extract<BrowserRefActionResult, { ok: false }>;

type BrowserRefResolveResult = { ok: true; metadata: BrowserRefMetadata } | BrowserRefFailure;

interface FrameSnapshotState {
  numbering: TabNumbering;
  locator: FrameLocator;
  refs: Map<string, BrowserRefMetadata>;
  remaining: AriaSnapshotLimits;
  stats: BrowserAriaSnapshotStats;
  truncated: boolean;
}

const MAX_NAMED_FRAMES = 5;
const MAX_RENDERED_TEXT_LENGTH = 80_000;
// Delta 175: how long a snapshot or find waits for a tab that just opened to get a body.
const PENDING_DOCUMENT_WAIT_MS = 1_000;
const PENDING_DOCUMENT_POLL_MS = 50;
const EMPTY_PAGE_NOTE =
  '- text: "The page has no content yet: its document has no body. Take another snapshot when it has loaded."';
const MAX_LISTED_SELECT_OPTIONS = 40;

export class BrowserSnapshotEngine {
  private readonly statesByBrowserId = new Map<string, BrowserRefState>();
  private readonly numberingByBrowserId = new Map<string, TabNumbering>();

  async snapshot(input: { browserId: string; page: SnapshotPage }): Promise<BrowserAriaSnapshot> {
    const result = await this.snapshotScoped(input);
    if ("ok" in result) {
      throw new Error("An unscoped snapshot cannot have a stale scope ref.");
    }
    return result;
  }

  /**
   * `scopeRef` walks and renders one element's subtree and leaves every other ref as it was;
   * `interactiveOnly` keeps the elements that carry refs. A snapshot that fails changes no ref.
   */
  async snapshotScoped(input: {
    browserId: string;
    page: SnapshotPage;
    scopeRef?: string;
    interactiveOnly?: boolean;
  }): Promise<BrowserAriaSnapshot | BrowserRefFailure> {
    const numbering = this.numberingOf(input.browserId);
    const scope = input.scopeRef
      ? this.snapshotScope({ ...input, scopeRef: input.scopeRef })
      : { run: (code: string) => input.page.executeJavaScript(code), numbers: numbering };
    if ("ok" in scope) {
      return scope;
    }
    const rawSnapshot = await whenDocumentHasBody(async () =>
      parseAriaSnapshot(
        await askAgainWhenReplaced(() =>
          scope.run(
            buildAriaSnapshotScript(ARIA_SNAPSHOT_LIMITS, {
              firstRef: scope.numbers.nextRef,
              ...(scope.element ? { scope: scope.element } : {}),
            }),
          ),
        ),
      ),
    );
    if (!rawSnapshot) {
      return { ok: false, reason: "stale_ref" };
    }
    advance(scope.numbers, rawSnapshot.nextRef);
    const refs = new Map<string, BrowserRefMetadata>();
    if (scope.frame) {
      addFrameRefs(refs, rawSnapshot, scope.frame);
    } else {
      for (const ref of rawSnapshot.refs) refs.set(ref.ref, ref);
    }
    let stats = rawSnapshot.stats;
    let truncated = rawSnapshot.truncated;
    const frameNodes = collectFrameNodes(rawSnapshot.root);
    if (!truncated && frameNodes.length > 0 && input.page.listFrames) {
      const state: FrameSnapshotState = {
        numbering,
        locator: new FrameLocator(input.page.listFrames()),
        refs,
        remaining: rawSnapshot.remaining ?? ARIA_SNAPSHOT_LIMITS,
        stats: { ...stats },
        truncated: false,
      };
      await this.expandFrames(state, frameNodes);
      stats = state.stats;
      truncated = state.truncated;
    }
    const unread = [
      ...collectFrameNodes(rawSnapshot.root).map(describeFrameNode),
      ...(rawSnapshot.cut?.frames ?? []),
    ];
    const kept = scope.element ? (this.statesByBrowserId.get(input.browserId)?.refs ?? []) : [];
    this.statesByBrowserId.set(input.browserId, { refs: new Map([...kept, ...refs]) });
    const root = input.interactiveOnly
      ? (keepInteractive(rawSnapshot.root) ?? { kind: "group" as const, children: [] })
      : rawSnapshot.root;
    const emptyPage = rawSnapshot.pending && (rawSnapshot.root.children ?? []).length === 0;
    const rendered = emptyPage ? EMPTY_PAGE_NOTE : renderSnapshot(root);
    const capped = capRenderedSnapshot(rendered, truncated, (cutAtLength) =>
      truncationNote({
        nodeCount: stats.nodeCount,
        refCount: refs.size,
        elements: rawSnapshot.cut?.elements ?? null,
        cutAtLength,
        unread,
      }),
    );
    return {
      format: "aria-yaml",
      snapshot: capped.snapshot,
      truncated: capped.truncated,
      stats: {
        ...stats,
        refCount: refs.size,
        textLength: capped.snapshot.length,
      },
    };
  }

  /** Where a scoped snapshot runs and what it starts at. */
  private snapshotScope(input: {
    browserId: string;
    page: SnapshotPage;
    scopeRef: string;
  }): SnapshotScope | BrowserRefFailure {
    const resolved = this.resolveRef({ browserId: input.browserId, ref: input.scopeRef });
    if (!resolved.ok) {
      return { ok: false, reason: "stale_ref" };
    }
    const { metadata } = resolved;
    const numbering = this.numberingOf(input.browserId);
    if (!metadata.frame) {
      return {
        run: (code) => input.page.executeJavaScript(code),
        numbers: numbering,
        element: { ref: metadata.ref, fingerprint: metadata.fingerprint },
      };
    }
    const { id, innerRef } = metadata.frame;
    const frame = input.page.listFrames?.().find((candidate) => candidate.id === id);
    if (!frame) {
      return { ok: false, reason: "stale_ref" };
    }
    const numbers = frameNumbering(numbering, id);
    return {
      run: (code) => runFrameScript(frame, code),
      numbers,
      element: { ref: innerRef, fingerprint: metadata.fingerprint },
      frame: { id, number: numbers.number },
    };
  }

  private numberingOf(browserId: string): TabNumbering {
    let numbering = this.numberingByBrowserId.get(browserId);
    if (!numbering) {
      numbering = { nextRef: 1, nextFrame: 1, frames: new Map() };
      this.numberingByBrowserId.set(browserId, numbering);
    }
    return numbering;
  }

  /**
   * Daseo delta 110: walks each cross-origin frame with the frame's own copy of the snapshot
   * script, in document order, and puts its content under the iframe's line. The frames share the
   * page's node, ref, and text limits. A frame the host cannot match or reach stays one line, and
   * keeps its `frame` mark when the limits are why it was not read.
   */
  private async expandFrames(state: FrameSnapshotState, frameNodes: SnapshotNode[]): Promise<void> {
    for (const node of frameNodes) {
      if (state.truncated) return;
      const target = node.frame;
      delete node.frame;
      if (!target) continue;
      const frame = await state.locator.byPath(target.path);
      if (!frame) continue;
      const numbers = frameNumbering(state.numbering, frame.id);
      const raw = parseAriaSnapshot(
        await runFrameScript(
          frame,
          buildAriaSnapshotScript(state.remaining, { firstRef: numbers.nextRef }),
        ),
      );
      if (!raw || raw.root.kind !== "role" || raw.root.role !== "document" || !raw.remaining) {
        continue;
      }
      advance(numbers, raw.nextRef);
      addFrameRefs(state.refs, raw, { id: frame.id, number: numbers.number });
      node.children = raw.root.children ?? [];
      state.remaining = raw.remaining;
      state.stats.nodeCount += raw.stats.nodeCount;
      state.stats.iframeCount = (state.stats.iframeCount ?? 0) + (raw.stats.iframeCount ?? 0);
      state.stats.maxDepth = Math.max(
        state.stats.maxDepth ?? 0,
        target.depth + (raw.stats.maxDepth ?? 0),
      );
      if (raw.truncated) {
        state.truncated = true;
        return;
      }
      if (state.locator.depthOf(frame) < MAX_FRAME_DEPTH) {
        await this.expandFrames(state, collectFrameNodes(node));
      }
    }
  }

  /**
   * Matches by role and name. Refs of actionable matches join the tab's refs
   * from the latest snapshot rather than replacing them, so both keep working.
   */
  async find(input: {
    browserId: string;
    page: SnapshotPage;
    query: AriaFindQuery;
  }): Promise<BrowserFindResult> {
    const numbering = this.numberingOf(input.browserId);
    const raw = await whenDocumentHasBody(async () =>
      parseFindResult(
        await askAgainWhenReplaced(() =>
          input.page.executeJavaScript(buildAriaFindScript(input.query, numbering.nextRef)),
        ),
      ),
    );
    advance(numbering, raw.nextRef);
    const state = this.statesByBrowserId.get(input.browserId) ?? { refs: new Map() };
    for (const match of raw.matches) {
      if (match.ref && match.fingerprint) {
        state.refs.set(match.ref, { ref: match.ref, fingerprint: match.fingerprint });
      }
    }
    const matches = [...raw.matches];
    let total = raw.total;
    // Daseo delta 110: cross-origin frames are searched with their own copy of the script.
    if (raw.frames.length > 0 && input.page.listFrames) {
      const locator = new FrameLocator(input.page.listFrames());
      let pending = raw.frames;
      for (let depth = 0; depth < MAX_FRAME_DEPTH && pending.length > 0; depth += 1) {
        const next: number[][] = [];
        for (const path of pending) {
          const frame = await locator.byPath(path);
          if (!frame) continue;
          const limit = Math.max(0, input.query.limit - matches.length);
          const numbers = frameNumbering(numbering, frame.id);
          const found = parseFindResult(
            await runFrameScript(
              frame,
              buildAriaFindScript({ ...input.query, limit }, numbers.nextRef),
            ),
          );
          advance(numbers, found.nextRef);
          const renamed = found.matches.map((match) => {
            if (!match.ref || !match.fingerprint) return match;
            const outer = frameRef(numbers.number, match.ref);
            state.refs.set(outer, {
              ref: outer,
              fingerprint: match.fingerprint,
              frame: { id: frame.id, innerRef: match.ref },
            });
            return { ...match, ref: outer };
          });
          matches.push(...renamed);
          total += found.total;
          next.push(...found.frames);
        }
        pending = next;
      }
    }
    this.statesByBrowserId.set(input.browserId, state);
    return {
      matches: matches.map(({ fingerprint: _fingerprint, ...match }) => match),
      total,
    };
  }

  async fill(input: {
    browserId: string;
    page: SnapshotPage;
    ref: string;
    value: string;
    /** Delta 175: the agent itself wrote the value, so a snapshot may show it back. */
    valueVisible?: boolean;
  }): Promise<BrowserFillResult> {
    return readFillResult(
      await this.runRefScript(input, (ref) =>
        buildFillScript(ref, input.value, input.valueVisible === true),
      ),
    );
  }

  async select(input: {
    browserId: string;
    page: SnapshotPage;
    ref: string;
    value: string;
    valueVisible?: boolean;
  }): Promise<BrowserSelectResult> {
    return readSelectResult(
      await this.runRefScript(input, (ref) =>
        buildSelectScript(ref, input.value, input.valueVisible === true),
      ),
    );
  }

  /** The tab's refs end with its page; its numbers go on, so none of them comes back. */
  clearBrowser(browserId: string): void {
    this.statesByBrowserId.delete(browserId);
  }

  /**
   * The document a ref's element lives in and an expression that resolves it there. A ref inside a
   * cross-origin frame runs in that frame; it is stale once the frame is gone.
   */
  resolveRefTarget(input: {
    browserId: string;
    ref: string;
    page: SnapshotPage;
  }): BrowserRefTarget | BrowserRefFailure {
    const resolved = this.resolveRef(input);
    if (!resolved.ok) {
      return resolved;
    }
    const { metadata } = resolved;
    if (!metadata.frame) {
      return {
        page: input.page,
        elementExpression: buildRuntimeElementExpression(metadata),
        frame: null,
      };
    }
    const frameId = metadata.frame.id;
    const frame = input.page.listFrames?.().find((candidate) => candidate.id === frameId);
    if (!frame) {
      return { ok: false, reason: "stale_ref" };
    }
    return {
      page: frame,
      elementExpression: buildRuntimeElementExpression({
        ref: metadata.frame.innerRef,
        fingerprint: metadata.fingerprint,
      }),
      frame,
    };
  }

  private async runRefScript(
    input: { browserId: string; page: SnapshotPage; ref: string },
    buildScript: (ref: BrowserRefMetadata) => string,
  ): Promise<unknown> {
    const resolved = this.resolveRef(input);
    if (!resolved.ok) {
      return resolved;
    }
    const { metadata } = resolved;
    if (!metadata.frame) {
      return input.page.executeJavaScript(buildScript(metadata));
    }
    const target = this.resolveRefTarget(input);
    if ("ok" in target) {
      return target;
    }
    const inner = { ref: metadata.frame.innerRef, fingerprint: metadata.fingerprint };
    return runFrameScript(target.page, buildScript(inner));
  }

  private resolveRef(input: { browserId: string; ref: string }): BrowserRefResolveResult {
    const state = this.statesByBrowserId.get(input.browserId);
    if (!state) {
      return { ok: false, reason: "stale_ref" };
    }
    const metadata = state.refs.get(input.ref);
    if (!metadata) {
      return { ok: false, reason: "missing_ref" };
    }
    return { ok: true, metadata };
  }
}

interface SnapshotScope {
  run(code: string): Promise<unknown>;
  numbers: { nextRef: number };
  element?: AriaSnapshotScriptOptions["scope"];
  frame?: { id: number; number: number };
}

function advance(numbers: { nextRef: number }, nextRef: number | null): void {
  if (nextRef !== null) numbers.nextRef = Math.max(numbers.nextRef, nextRef);
}

function frameNumbering(tab: TabNumbering, frameId: number): { number: number; nextRef: number } {
  let frame = tab.frames.get(frameId);
  if (!frame) {
    frame = { number: tab.nextFrame, nextRef: 1 };
    tab.nextFrame += 1;
    tab.frames.set(frameId, frame);
  }
  return frame;
}

/** Puts a frame's refs under their outer names, in its tree and in the tab's refs. */
function addFrameRefs(
  refs: Map<string, BrowserRefMetadata>,
  raw: Pick<RawAriaSnapshot, "root" | "refs">,
  frame: { id: number; number: number },
): void {
  renameFrameRefs(raw.root, frame.number);
  for (const ref of raw.refs) {
    const outer = frameRef(frame.number, ref.ref);
    refs.set(outer, { ...ref, ref: outer, frame: { id: frame.id, innerRef: ref.ref } });
  }
}

/**
 * Runs a page script until its document is no longer pending, for at most a second. The last
 * answer stands: it covers what the document has so far.
 */
async function whenDocumentHasBody<T extends { pending: boolean } | null>(
  run: () => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + PENDING_DOCUMENT_WAIT_MS;
  for (;;) {
    const result = await run();
    if (!result?.pending || Date.now() >= deadline) return result;
    await new Promise((resolve) => setTimeout(resolve, PENDING_DOCUMENT_POLL_MS));
  }
}

const SELECT_FAILURE_REASONS: ReadonlySet<unknown> = new Set<BrowserSelectFailure["reason"]>([
  "not_a_select",
  "select_disabled",
  "no_match",
  "ambiguous_label",
  "option_disabled",
]);

function readSelectResult(value: unknown): BrowserSelectResult {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (SELECT_FAILURE_REASONS.has(record.reason)) {
    const failure = record as unknown as BrowserSelectFailure;
    return {
      ok: false,
      reason: failure.reason,
      options: failure.options,
      optionCount: failure.optionCount,
    };
  }
  if (record.ok === true && typeof record.value === "string") {
    return {
      ok: true,
      value: record.value,
      ...(typeof record.label === "string" ? { label: record.label } : {}),
      ...readChangedAfterwards(record.changedAfterwards),
    };
  }
  return isActionFailure(value)
    ? { ok: false, reason: value.reason }
    : { ok: false, reason: "stale_ref" };
}

function readChangedAfterwards(value: unknown): { changedAfterwards?: { label?: string } } {
  if (!value || typeof value !== "object") return {};
  const label = readString((value as Record<string, unknown>).label);
  return { changedAfterwards: label === null ? {} : { label } };
}

const FILL_FAILURE_REASONS: ReadonlySet<unknown> = new Set(["read_only", "too_long", "rejected"]);

// Only an answer that says so is a success: a frame that threw or did not answer gives null.
function readFillResult(value: unknown): BrowserFillResult {
  if (value === true) return { ok: true };
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const holds = readString(record.holds);
  const limit = readNumber(record.limit);
  if (record.ok === true) {
    return { ok: true, ...(holds === null ? {} : { holds }) };
  }
  if (!FILL_FAILURE_REASONS.has(record.reason)) {
    return { ok: false, reason: "stale" };
  }
  return {
    ok: false,
    reason: record.reason as "read_only" | "too_long" | "rejected",
    ...(limit === null ? {} : { limit }),
    ...(holds === null ? {} : { holds }),
  };
}

function isActionFailure(value: unknown): value is BrowserRefFailure {
  if (!value || typeof value !== "object") {
    return false;
  }
  const reason = (value as Record<string, unknown>).reason;
  return reason === "stale_ref" || reason === "missing_ref";
}

// The cross-origin frame nodes under `node`, in document order, not inside one another.
function collectFrameNodes(node: SnapshotNode): SnapshotNode[] {
  const found: SnapshotNode[] = [];
  const visit = (current: SnapshotNode) => {
    if (current.frame) {
      found.push(current);
      return;
    }
    for (const child of current.children ?? []) visit(child);
  };
  for (const child of node.children ?? []) visit(child);
  return found;
}

function describeFrameNode(node: SnapshotNode): string {
  const src = node.attributes?.find((attribute) => attribute.startsWith("src="))?.slice(4);
  return (node.name || src || "unnamed").slice(0, 100);
}

function renameFrameRefs(node: SnapshotNode, frameNumber: number): void {
  if (node.ref) node.ref = frameRef(frameNumber, node.ref);
  for (const child of node.children ?? []) renameFrameRefs(child, frameNumber);
}

/** Null when a scoped snapshot's element is no longer there to be seen. */
function parseAriaSnapshot(value: unknown): RawAriaSnapshot | null {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object") {
    return emptySnapshot();
  }
  const record = parsed as Record<string, unknown>;
  if (record.marker !== ARIA_SNAPSHOT_SCRIPT_MARKER) {
    return emptySnapshot();
  }
  if (record.staleRef === true) {
    return null;
  }
  const root = parseSnapshotNode(record.root);
  return {
    marker: ARIA_SNAPSHOT_SCRIPT_MARKER,
    pending: record.pending === true,
    root: root ?? emptySnapshot().root,
    refs: parseRefs(record.refs),
    truncated: record.truncated === true,
    nextRef: readNumber(record.nextRef),
    cut: parseCut(record.cut),
    stats: parseStats(record.stats),
    remaining: parseLimits(record.remaining),
  };
}

function parseCut(value: unknown): SnapshotCut | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const elements = readNumber(record.elements);
  return elements === null ? null : { elements, frames: readStringArray(record.frames) };
}

function parseLimits(value: unknown): AriaSnapshotLimits | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const nodes = readNumber(record.nodes);
  const refs = readNumber(record.refs);
  const text = readNumber(record.text);
  return nodes === null || refs === null || text === null ? null : { nodes, refs, text };
}

function parseFramePath(value: unknown): number[] | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const path = (value as Record<string, unknown>).path;
  return Array.isArray(path) && path.every((item) => Number.isInteger(item) && item >= 0)
    ? (path as number[])
    : null;
}

interface RawFindMatch extends BrowserAutomationFindMatch {
  fingerprint?: BrowserRefFingerprint;
}

function parseFindResult(value: unknown): {
  pending: boolean;
  matches: RawFindMatch[];
  total: number;
  frames: number[][];
  nextRef: number | null;
} {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object") {
    return { pending: false, matches: [], total: 0, frames: [], nextRef: null };
  }
  const record = parsed as Record<string, unknown>;
  if (record.marker !== ARIA_FIND_SCRIPT_MARKER || !Array.isArray(record.matches)) {
    return { pending: false, matches: [], total: 0, frames: [], nextRef: null };
  }
  const frames = Array.isArray(record.frames)
    ? record.frames.flatMap((frame): number[][] => {
        const path = parseFramePath(frame);
        return path ? [path] : [];
      })
    : [];
  const matches = record.matches.flatMap((item): RawFindMatch[] => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const match = item as Record<string, unknown>;
    const role = readString(match.role);
    if (role === null) {
      return [];
    }
    const ref = readString(match.ref);
    const fingerprint = parseFingerprint(match.fingerprint);
    const landmark = readString(match.landmark);
    const text = readString(match.text);
    return [
      {
        role,
        name: readString(match.name) ?? "",
        states: readStringArray(match.states),
        ...(ref && fingerprint ? { ref, fingerprint } : {}),
        ...(landmark ? { landmark } : {}),
        ...(text ? { text } : {}),
      },
    ];
  });
  return {
    pending: record.pending === true,
    matches,
    total: readNumber(record.total) ?? matches.length,
    frames,
    nextRef: readNumber(record.nextRef),
  };
}

function emptySnapshot(): RawAriaSnapshot {
  return {
    marker: ARIA_SNAPSHOT_SCRIPT_MARKER,
    pending: false,
    root: { kind: "role", role: "document", name: "", tagName: "document", children: [] },
    refs: [],
    truncated: false,
    nextRef: null,
    cut: null,
    stats: { nodeCount: 0, refCount: 0, textLength: 0, iframeCount: 0, maxDepth: 0 },
    remaining: null,
  };
}

function parseSnapshotNode(value: unknown): SnapshotNode | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const kind = record.kind;
  if (kind !== "role" && kind !== "text" && kind !== "group") {
    return null;
  }
  return {
    kind,
    ...(readString(record.role) ? { role: readString(record.role) ?? undefined } : {}),
    ...(readString(record.name) ? { name: readString(record.name) ?? undefined } : {}),
    ...(readString(record.text) ? { text: readString(record.text) ?? undefined } : {}),
    ...(readString(record.tagName) ? { tagName: readString(record.tagName) ?? undefined } : {}),
    ...(readString(record.ref) ? { ref: readString(record.ref) ?? undefined } : {}),
    ...(parseFingerprint(record.fingerprint)
      ? { fingerprint: parseFingerprint(record.fingerprint) ?? undefined }
      : {}),
    attributes: readStringArray(record.attributes),
    ...readLayoutFlags(record),
    ...readFrameTarget(record.frame),
    children: Array.isArray(record.children)
      ? record.children.flatMap((child): SnapshotNode[] => {
          const parsed = parseSnapshotNode(child);
          return parsed ? [parsed] : [];
        })
      : [],
  };
}

function readFrameTarget(value: unknown): Pick<SnapshotNode, "frame"> {
  const path = parseFramePath(value);
  const depth =
    value && typeof value === "object"
      ? readNumber((value as Record<string, unknown>).depth)
      : null;
  return path && depth !== null ? { frame: { path, depth } } : {};
}

function readLayoutFlags(
  record: Record<string, unknown>,
): Pick<SnapshotNode, "block" | "leadingSpace" | "trailingSpace"> {
  const flags: Pick<SnapshotNode, "block" | "leadingSpace" | "trailingSpace"> = {};
  for (const key of ["block", "leadingSpace", "trailingSpace"] as const) {
    if (record[key] === true) flags[key] = true;
  }
  return flags;
}

function parseRefs(value: unknown): BrowserRefMetadata[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item): BrowserRefMetadata[] => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const ref = readString(record.ref);
    const fingerprint = parseFingerprint(record.fingerprint);
    return ref && fingerprint ? [{ ref, fingerprint }] : [];
  });
}

function parseFingerprint(value: unknown): BrowserRefFingerprint | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const role = readString(record.role);
  const name = readString(record.name);
  const tagName = readString(record.tagName);
  const type = readString(record.type);
  const ariaLabel = readString(record.ariaLabel);
  if (role === null || name === null || tagName === null || type === null || ariaLabel === null) {
    return null;
  }
  return { role, name, tagName, type, ariaLabel };
}

function parseStats(value: unknown): BrowserAriaSnapshotStats {
  if (!value || typeof value !== "object") {
    return { nodeCount: 0, refCount: 0, textLength: 0 };
  }
  const record = value as Record<string, unknown>;
  return {
    nodeCount: readNumber(record.nodeCount) ?? 0,
    refCount: readNumber(record.refCount) ?? 0,
    textLength: readNumber(record.textLength) ?? 0,
    ...(readNumber(record.iframeCount) !== null
      ? { iframeCount: readNumber(record.iframeCount) ?? undefined }
      : {}),
    ...(readNumber(record.maxDepth) !== null
      ? { maxDepth: readNumber(record.maxDepth) ?? undefined }
      : {}),
  };
}

// Containers stay only on the way to a ref; unnamed generic ones turn into
// transparent groups so the result reads as landmarks, dialogs, and lists of
// controls rather than a column of `- generic` lines.
function keepInteractive(node: SnapshotNode): SnapshotNode | null {
  if (node.kind === "text") {
    return null;
  }
  const children = (node.children ?? []).flatMap((child): SnapshotNode[] => {
    const kept = keepInteractive(child);
    return kept ? [kept] : [];
  });
  if (node.kind === "group") {
    return children.length > 0 ? { kind: "group", children } : null;
  }
  if (node.ref) {
    return { ...node, children };
  }
  if (children.length === 0) {
    return null;
  }
  if (node.role === "document" || (node.name && node.role !== "generic")) {
    return { ...node, children };
  }
  if (
    !node.role ||
    node.role === "generic" ||
    node.role === "none" ||
    node.role === "presentation"
  ) {
    return { kind: "group", children };
  }
  return { ...node, children };
}

function renderSnapshot(root: SnapshotNode): string {
  const lines = renderNode(root, 0);
  return lines.length > 0 ? lines.join("\n") : "- document";
}

function renderNode(node: SnapshotNode, depth: number): string[] {
  if (node.kind === "group") {
    return (node.children ?? []).flatMap((child) => renderNode(child, depth));
  }
  const indent = "  ".repeat(depth);
  if (node.kind === "text") {
    return [`${indent}- text: ${JSON.stringify(node.text ?? "")}`];
  }
  const attrs = [...(node.attributes ?? [])];
  if (node.ref) {
    attrs.push(`ref=${node.ref}`);
  }
  const suffix = attrs.length > 0 ? ` [${attrs.join(" ")}]` : "";
  const ownLine = `${indent}- ${node.role ?? "generic"}${node.name ? ` ${JSON.stringify(node.name)}` : ""}${suffix}`;
  const childLines = renderedChildNodes(node).flatMap((child) => renderNode(child, depth + 1));
  return [ownLine, ...childLines];
}

// Groups render transparently, so their text lands beside the parent's other
// text. Runs joined only by inline markup ("Hello <b>bold</b> world") merge into
// one line, while block boundaries (list rows, paragraphs) keep their own lines.
// A merge inserts a space only where the page had whitespace between the runs:
// pages that wrap each character in its own span (example.com) rendered as
// "T h i s d o m a i n" when every join added one.
// A lone run that only repeats the node's accessible name is dropped, as in
// Playwright's ariaSnapshot: `link "Learn more"` no longer carries a second
// `text: "Learn more"` line.
function renderedChildNodes(node: SnapshotNode): SnapshotNode[] {
  const merged: SnapshotNode[] = [];
  let joinable = false;
  let whitespaceBetween = false;
  for (const child of flattenGroups(node.children ?? [])) {
    if (child === BLOCK_BOUNDARY) {
      joinable = false;
      whitespaceBetween = false;
      continue;
    }
    if (child.kind === "text" && !child.text) {
      whitespaceBetween = true;
      continue;
    }
    const previous = merged.at(-1);
    if (child.kind === "text" && joinable && previous?.kind === "text") {
      const separator =
        whitespaceBetween || previous.trailingSpace || child.leadingSpace ? " " : "";
      merged[merged.length - 1] = {
        ...previous,
        text: `${previous.text ?? ""}${separator}${child.text ?? ""}`,
        trailingSpace: child.trailingSpace === true,
      };
      whitespaceBetween = false;
      continue;
    }
    merged.push(child);
    joinable = child.kind === "text";
    whitespaceBetween = false;
  }
  const only = merged.length === 1 ? merged[0] : undefined;
  if (only?.kind === "text" && node.name && only.text === node.name) {
    return [];
  }
  return merged;
}

const BLOCK_BOUNDARY = null;

function flattenGroups(children: SnapshotNode[]): Array<SnapshotNode | typeof BLOCK_BOUNDARY> {
  return children.flatMap((child) => {
    if (child.kind !== "group") {
      return [child];
    }
    const inner = flattenGroups(child.children ?? []);
    return child.block ? [BLOCK_BOUNDARY, ...inner, BLOCK_BOUNDARY] : inner;
  });
}

/** Says what a cut snapshot covers and how to get at the rest (delta 190). */
function truncationNote(input: {
  nodeCount: number;
  refCount: number;
  elements: number | null;
  cutAtLength: boolean;
  unread: string[];
}): string {
  const count = (value: number) => value.toLocaleString("en-US");
  const page = input.elements === null ? "" : ` of about ${count(input.elements)} elements`;
  const length = input.cutAtLength
    ? `, and only the first ${count(MAX_RENDERED_TEXT_LENGTH)} characters are shown`
    : "";
  const more = input.unread.length - MAX_NAMED_FRAMES;
  const frames =
    input.unread.length === 0
      ? ""
      : ` Iframes not read: ${input.unread.slice(0, MAX_NAMED_FRAMES).join("; ")}${more > 0 ? `; ${more} more` : ""}.`;
  const text = `Snapshot truncated. It read ${count(input.nodeCount)} nodes${page} and gave ${count(input.refCount)} refs${length}. browser_find with a role or name searches the whole page and gives refs; browser_snapshot with a ref reads that part.${frames}`;
  return `- text: ${JSON.stringify(text)}`;
}

function capRenderedSnapshot(
  snapshot: string,
  alreadyTruncated: boolean,
  note: (cutAtLength: boolean) => string,
): { snapshot: string; truncated: boolean } {
  if (snapshot.length <= MAX_RENDERED_TEXT_LENGTH && !alreadyTruncated) {
    return { snapshot, truncated: false };
  }
  const marker = note(false);
  if (snapshot.length + 1 + marker.length <= MAX_RENDERED_TEXT_LENGTH) {
    return { snapshot: `${snapshot}\n${marker}`, truncated: true };
  }
  const lengthMarker = note(true);
  const available = Math.max(0, MAX_RENDERED_TEXT_LENGTH - lengthMarker.length - 1);
  const lastBreak = snapshot.lastIndexOf("\n", available);
  const capped =
    lastBreak > 0
      ? snapshot.slice(0, lastBreak)
      : shortenLine(snapshot.split("\n", 1)[0] ?? "", available);
  return { snapshot: `${capped}\n${lengthMarker}`, truncated: true };
}

// A first line longer than the whole limit: its quoted text is shortened, so the quotes close and
// the attributes behind it (the ref) stay.
function shortenLine(line: string, limit: number): string {
  const match = /^(\s*- [^"\s]+ )("(?:[^"\\]|\\.)*")(.*)$/s.exec(line);
  if (!match || line.length <= limit) return line.slice(0, limit);
  const [, head = "", quoted = '""', tail = ""] = match;
  const text = JSON.parse(quoted) as string;
  // An escape can take six characters for one.
  const room = Math.max(0, Math.floor((limit - head.length - tail.length - 3) / 6));
  return `${head}${JSON.stringify(`${text.slice(0, room)}…`)}${tail}`;
}

// React and similar libraries shadow `value` on the element instance to track
// the last value they rendered. Assigning through that shadow updates the
// tracker too, so the following input event looks like a no-op and the
// framework state stays stale while the field shows the new text. Writing
// through the prototype's native setter leaves the tracker behind, which is
// what a real keystroke does.
const NATIVE_VALUE_SETTER_SNIPPET = String.raw`let valueOwner = Object.getPrototypeOf(element);
      while (valueOwner && !Object.getOwnPropertyDescriptor(valueOwner, 'value')) {
        valueOwner = Object.getPrototypeOf(valueOwner);
      }
      const nativeValueSetter = valueOwner && Object.getOwnPropertyDescriptor(valueOwner, 'value').set;
      if (nativeValueSetter) nativeValueSetter.call(element, nextValue);
      else element.value = nextValue;`;

// A ref inside a same-origin iframe resolves to an element of the frame's
// realm; its events come from that realm too, as the page's own would.
const ELEMENT_VIEW_SNIPPET = "const view = element.ownerDocument.defaultView || window;";

// Daseo delta 190. The field is read back after its events and one microtask (React and Vue put a
// value back there), so a fill that did not take is never reported as done. A page that only formats
// the text (01012345678 as 010-1234-5678, a coupon code in capitals) took it. A text over maxlength
// is refused whole: a person could not type it either.
function buildFillScript(
  metadata: BrowserRefMetadata,
  value: string,
  valueVisible: boolean,
): string {
  return String.raw`(async () => {
    ${FIELD_WRITES_SOURCE}
    const resolved = ${buildResolveExpression(metadata)};
    if (!resolved.ok) return resolved;
    const element = resolved.element;
    const nextValue = ${JSON.stringify(value)};
    const tag = element.localName;
    const type = tag === 'input' ? String(element.type).toLowerCase() : '';
    const isField = tag === 'textarea' || tag === 'select' || (tag.includes('-') && 'value' in element) ||
      (tag === 'input' && !['button', 'checkbox', 'file', 'hidden', 'image', 'radio', 'reset', 'submit'].includes(type));
    const isEditor = element.isContentEditable === true || /^(|true|plaintext-only)$/i.test(element.getAttribute('contenteditable') ?? 'false');
    if (!isField && !isEditor) return { ok: false, reason: 'rejected' };
    if (isField) {
      if (element.readOnly === true || element.disabled === true || element.matches(':disabled')) return { ok: false, reason: 'read_only' };
      if (tag === 'select' && !Array.from(element.options).some((option) => option.value === nextValue)) return { ok: false, reason: 'rejected' };
      if (element.maxLength >= 0 && nextValue.length > element.maxLength) return { ok: false, reason: 'too_long', limit: element.maxLength };
    }
    ${ELEMENT_VIEW_SNIPPET}
    element.scrollIntoView({ block: 'center', inline: 'center' });
    element.focus();
    recordFieldWrite(element, nextValue, ${valueVisible});
    if (!isField) {
      element.textContent = nextValue;
      element.dispatchEvent(new view.InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextValue }));
      return { ok: true };
    }
    ${NATIVE_VALUE_SETTER_SNIPPET}
    element.dispatchEvent(new view.Event('input', { bubbles: true }));
    element.dispatchEvent(new view.Event('change', { bubbles: true }));
    await null;
    const now = String(element.value ?? '');
    if (now === nextValue) return { ok: true };
    const isTime = type === 'time' || type === 'datetime-local';
    // The browser drops zero seconds from a time and writes the date's T itself.
    const asked = isTime ? nextValue.replace(/(\d\d:\d\d):00(?:\.0+)?$/, '$1') : nextValue;
    const reduced = (text) => String(text).replace(isTime ? /\D/g : /[^\p{L}\p{N}]/gu, '').toLowerCase();
    const formatted = reduced(asked) === reduced(now) && (reduced(now) !== '' || nextValue === '');
    // What a snapshot would hide stays hidden: free text the page put there itself may be a secret.
    const isFreeText = tag === 'textarea' || tag.includes('-') || (tag === 'input' && !['color', 'date', 'datetime-local', 'month', 'number', 'range', 'time', 'week'].includes(type));
    const isOwnPart = now === '' || formatted || (reduced(now) !== '' && reduced(asked).includes(reduced(now)));
    const shows = ${valueVisible} && !holdsSensitiveValue(element) && (!isFreeText || isOwnPart);
    const holds = shows ? { holds: now.length > 100 ? now.slice(0, 100) + '…' : now } : {};
    return formatted ? { ok: true, ...holds } : { ok: false, reason: 'rejected', ...holds };
  })()`;
}

// Daseo delta 175. An exact value wins, then an exact label (trimmed, whitespace collapsed, any
// case). Assigning an unknown value blanked the field and reported success. Everything is decided
// before the element is touched, and the answer never repeats what was asked for: a credential tool
// passes stored text through here. Delta 176: the field is read back after its events and one
// microtask (React and Vue put a value back there), since the page may undo the choice.
function buildSelectScript(
  metadata: BrowserRefMetadata,
  value: string,
  valueVisible: boolean,
): string {
  return String.raw`(async () => {
    ${FIELD_WRITES_SOURCE}
    const resolved = ${buildResolveExpression(metadata)};
    if (!resolved.ok) return resolved;
    const element = resolved.element;
    const requested = ${JSON.stringify(value)};
    const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
    const cut = (text) => text.length > 80 ? text.slice(0, 80) + '…' : text;
    const isSelect = element.tagName.toLowerCase() === 'select';
    const options = isSelect ? Array.from(element.options) : [];
    const labelOf = (option) => clean(option.label || option.text);
    const isOff = (option) => option.disabled ||
      Boolean(option.parentElement && option.parentElement.tagName.toLowerCase() === 'optgroup' && option.parentElement.disabled);
    const refuse = (reason, listed) => ({
      ok: false,
      reason,
      options: listed.slice(0, ${MAX_LISTED_SELECT_OPTIONS}).map((option) => ({
        value: cut(option.value),
        label: cut(labelOf(option)),
        disabled: isOff(option),
      })),
      optionCount: listed.length,
    });
    if (!isSelect) return refuse('not_a_select', []);
    if (element.matches(':disabled')) return refuse('select_disabled', []);
    let choice = options.find((option) => option.value === requested);
    let byLabel = false;
    if (!choice) {
      const wanted = clean(requested).toLowerCase();
      const named = wanted ? options.filter((option) => labelOf(option).toLowerCase() === wanted) : [];
      if (named.length === 0) return refuse('no_match', options);
      if (named.length > 1) return refuse('ambiguous_label', named);
      choice = named[0];
      byLabel = true;
    }
    if (isOff(choice)) return refuse('option_disabled', options);
    ${ELEMENT_VIEW_SNIPPET}
    element.scrollIntoView?.({ block: 'center', inline: 'center' });
    element.focus?.();
    const answer = { ok: true, value: choice.value, ...(byLabel ? { label: labelOf(choice) } : {}) };
    recordFieldWrite(element, choice.value, ${valueVisible});
    element.selectedIndex = choice.index;
    element.dispatchEvent(new view.Event('input', { bubbles: true }));
    element.dispatchEvent(new view.Event('change', { bubbles: true }));
    await null;
    if (element.value === answer.value) return answer;
    const current = Array.from(element.options).find((option) => option.selected);
    const visible = ${valueVisible} && !holdsSensitiveValue(element);
    return {
      ...answer,
      changedAfterwards: visible ? { label: current ? cut(labelOf(current)) : '' } : {},
    };
  })()`;
}

function buildRuntimeElementExpression(
  metadata: Pick<BrowserRefMetadata, "ref" | "fingerprint">,
): string {
  return String.raw`(() => {
    const resolved = ${buildResolveExpression(metadata)};
    if (!resolved.ok) return null;
    return resolved.element;
  })()`;
}

function buildResolveExpression(metadata: Pick<BrowserRefMetadata, "ref" | "fingerprint">): string {
  return `${BROWSER_AUTOMATION_RUNTIME}?.resolve(${JSON.stringify(metadata.ref)}, ${JSON.stringify(metadata.fingerprint)}) ?? { ok: false, reason: 'stale_ref' }`;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
