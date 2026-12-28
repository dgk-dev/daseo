import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { crc32, createDeflate } from "node:zlib";
import { z, type ZodType } from "zod";
import {
  installPinnedScript,
  judgePinnedScript,
  layoutMovedScript,
  layoutShiftScript,
  type PinnedJudgement,
  rememberLayoutScript,
  restorePinnedScript,
  type TilePlace,
} from "./pinned-elements.js";

export interface FullPageCaptureImage {
  getSize(): { width: number; height: number };
  toBitmap(): Uint8Array;
  toPNG(): Uint8Array;
}

export interface FullPageCaptureTarget {
  executeJavaScript(code: string): Promise<unknown>;
  invalidate(): void;
  waitForPaint?(signal?: AbortSignal): Promise<void>;
  sendDebugCommand(command: string, params?: Record<string, unknown>): Promise<unknown>;
  createImageFromPng(dataBase64: string): FullPageCaptureImage;
  createImageFromBitmap(
    bitmap: Uint8Array,
    size: { width: number; height: number },
  ): FullPageCaptureImage;
}

export interface FullPageCaptureOptions {
  signal?: AbortSignal;
  /** How long it may take; a page that needs longer is shown as far as it gets. */
  budgetMs?: number;
}

export interface FullPageCapture {
  image: FullPageCaptureImage;
  /**
   * The picture as PNG, without holding the main process: Electron's own encoder took 2 s for a
   * 1280x26214 page, and the person's typing in the app waits for that process.
   */
  encodePng: () => Promise<Uint8Array>;
  /** Set when the picture ends before the page does (delta 190), in CSS pixels. */
  pageCut?: {
    pageHeight: number;
    shownHeight: number;
    reason: "too_tall" | "grew" | "out_of_time";
  };
}

const FiniteNumberSchema = z.number().finite();
const PositiveDimensionSchema = FiniteNumberSchema.positive().transform(Math.ceil);
const PageCaptureStateSchema = z.object({
  scrollX: FiniteNumberSchema,
  scrollY: FiniteNumberSchema,
  viewportWidth: PositiveDimensionSchema,
  viewportHeight: PositiveDimensionSchema,
  pixelRatio: FiniteNumberSchema.positive(),
  hidesWidth: z.boolean().optional(),
});
const ScrollPositionSchema = z.object({
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
});
const PageContentSizeSchema = z.object({
  width: PositiveDimensionSchema,
  height: PositiveDimensionSchema,
});
const LayoutMetricsSchema = z.object({
  cssContentSize: PageContentSizeSchema.optional(),
  contentSize: PageContentSizeSchema.optional(),
});
const ScreenshotResultSchema = z.object({ data: z.string().min(1) });

type PageCaptureState = z.output<typeof PageCaptureStateSchema>;
type PageContentSize = z.output<typeof PageContentSizeSchema>;

/** Picture pixels for one page pixel, as the first tile came: a page pixel can be 1.5 of them. */
interface PixelScale {
  x: number;
  y: number;
}

interface CapturedBitmap {
  bitmap: Uint8Array;
  size: { width: number; height: number };
  content: PageContentSize;
  rowMs: number;
}

const MAX_FULL_PAGE_BITMAP_BYTES = 128 * 1024 * 1024;
const MAX_FULL_PAGE_TILES = 128;
const MAX_LAYOUT_PASSES = 3;
const MAX_TILE_SCROLL_ATTEMPTS = 3;
const SCROLL_EPSILON = 1;
// A tab larger than the app window is drawn whole only for the picture; the first frames may still
// end where the window does.
const WHOLE_TILE_WAIT_MS = 2_000;
const WHOLE_TILE_RETRY_MS = 30;
const RESTORE_LIMIT_MS = 1_000;
// Kept free for the last look at the page and for putting it back.
const BUDGET_RESERVE_MS = 3_000;
// Of the time there is. The first pass wakes a page's lazy pictures, and may have to be taken again.
const FIRST_PASS_SHARE = 0.6;

export class FullPageCaptureError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "FullPageCaptureError";
  }
}

export class FullPageCaptureUnsupportedError extends FullPageCaptureError {
  public constructor(message: string) {
    super(message);
    this.name = "FullPageCaptureUnsupportedError";
  }
}

/** Only part of the tab was drawn: its picture would be cut (delta 190). */
export class TabPartlyDrawnError extends FullPageCaptureError {
  public constructor(
    drawn: { width: number; height: number },
    tab: { width: number; height: number },
  ) {
    super(
      `The picture would be cut: only ${drawn.width}x${drawn.height} of the tab's ${tab.width}x${tab.height} pixels were drawn. Retry, or give the tab a smaller size with browser_resize.`,
    );
    this.name = "TabPartlyDrawnError";
  }
}

/** The page got shorter than the place the next tile belongs to. */
class PageEndedError extends FullPageCaptureError {}

/** Whether a picture has all the pixels of what it shows; each side is rounded. */
export function hasWholeSize(
  drawn: { width: number; height: number },
  whole: { width: number; height: number },
): boolean {
  return Math.abs(drawn.width - whole.width) <= 1 && Math.abs(drawn.height - whole.height) <= 1;
}

function parseBoundary<T>(schema: ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new FullPageCaptureError(`${label} returned invalid data`);
  }
  return parsed.data;
}

function readPageCaptureState(value: unknown): PageCaptureState {
  return parseBoundary(PageCaptureStateSchema, value, "Browser page state");
}

function readScrollPosition(value: unknown): { x: number; y: number } {
  return parseBoundary(ScrollPositionSchema, value, "Browser scroll position");
}

function readContentSize(value: unknown): PageContentSize {
  const metrics = parseBoundary(LayoutMetricsSchema, value, "Page.getLayoutMetrics");
  const content = metrics.cssContentSize ?? metrics.contentSize;
  if (!content) {
    throw new FullPageCaptureError("Page.getLayoutMetrics returned no content size");
  }
  return content;
}

function readScreenshotData(value: unknown): string {
  return parseBoundary(ScreenshotResultSchema, value, "Page.captureScreenshot").data;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) {
    return;
  }
  if (signal.reason instanceof Error) {
    throw signal.reason;
  }
  throw new FullPageCaptureError("Full-page capture was aborted");
}

/** Rejects as soon as the capture is called off, whatever the page or DevTools is still doing. */
async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  throwIfAborted(signal);
  if (!signal) return work;
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      try {
        throwIfAborted(signal);
      } catch (error) {
        reject(error as Error);
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** The part of the page one picture can hold, from its top. */
function fitContent(input: {
  content: PageContentSize;
  viewport: { width: number; height: number };
  pixelRatio: number;
}): PageContentSize {
  const { content, viewport, pixelRatio } = input;
  const columns = Math.ceil(content.width / viewport.width);
  const byTiles = Math.floor(MAX_FULL_PAGE_TILES / columns) * viewport.height;
  const rowBytes = Math.round(content.width * pixelRatio) * 4;
  const byBytes = Math.floor(MAX_FULL_PAGE_BITMAP_BYTES / rowBytes / pixelRatio);
  const height = Math.min(content.height, byTiles, byBytes);
  if (!Number.isSafeInteger(height) || height < Math.min(content.height, viewport.height)) {
    throw new FullPageCaptureUnsupportedError(
      `The page is ${content.width} px wide and ${content.height} px tall, too large for one picture. Capture the viewport, or one element with ref.`,
    );
  }
  return { width: content.width, height };
}

interface Tile {
  /** The place in the page this tile fills from. */
  target: { x: number; y: number };
  /** The scroll position its picture is taken at. */
  scroll: { x: number; y: number };
  place: TilePlace;
}

function planTiles(content: PageContentSize, viewport: { width: number; height: number }): Tile[] {
  const columns = Math.ceil(content.width / viewport.width);
  const rows = Math.ceil(content.height / viewport.height);
  // The last picture ends where the page does, and so does what is fixed to the window's bottom.
  const lastTop = Math.max(0, content.height - viewport.height);
  return Array.from({ length: rows * columns }, (_, index) => {
    const row = Math.floor(index / columns);
    const target = { x: (index % columns) * viewport.width, y: row * viewport.height };
    const lastRow = row === rows - 1;
    return {
      target,
      scroll: { x: target.x, y: lastRow ? lastTop : target.y },
      place: { first: index === 0, last: lastRow && target.x === 0 },
    };
  });
}

function copyTile(input: {
  output: Uint8Array;
  outputWidth: number;
  content: PageContentSize;
  viewport: { width: number; height: number };
  target: { x: number; y: number };
  actualScroll: { x: number; y: number };
  tile: FullPageCaptureImage;
  scale: PixelScale;
}): void {
  const tileSize = input.tile.getSize();
  const targetLeft = Math.round(input.target.x * input.scale.x);
  const targetTop = Math.round(input.target.y * input.scale.y);
  const targetRight = Math.round(
    Math.min(input.target.x + input.viewport.width, input.content.width) * input.scale.x,
  );
  const targetBottom = Math.round(
    Math.min(input.target.y + input.viewport.height, input.content.height) * input.scale.y,
  );
  const copyWidth = targetRight - targetLeft;
  const copyHeight = targetBottom - targetTop;
  const sourceLeft = Math.round((input.target.x - input.actualScroll.x) * input.scale.x);
  const sourceTop = Math.round((input.target.y - input.actualScroll.y) * input.scale.y);
  if (
    sourceLeft < 0 ||
    sourceTop < 0 ||
    sourceLeft + copyWidth > tileSize.width ||
    sourceTop + copyHeight > tileSize.height
  ) {
    throw new FullPageCaptureUnsupportedError(
      "The page prevented the requested full-page scroll position.",
    );
  }

  const bitmap = input.tile.toBitmap();
  if (bitmap.length < tileSize.width * tileSize.height * 4) {
    throw new FullPageCaptureError("Full-page tile returned an incomplete bitmap");
  }
  for (let row = 0; row < copyHeight; row += 1) {
    const sourceOffset = ((sourceTop + row) * tileSize.width + sourceLeft) * 4;
    const targetOffset = ((targetTop + row) * input.outputWidth + targetLeft) * 4;
    input.output.set(bitmap.subarray(sourceOffset, sourceOffset + copyWidth * 4), targetOffset);
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_FILTER_UP = 2;
/** Rows prepared at a time, about a millisecond of work between two turns of the event loop. */
const PNG_ROWS_PER_TURN = 64;

function pngChunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** An opaque BGRA bitmap as an RGB PNG; the compression runs outside the main thread. */
export async function encodePng(
  bitmap: Uint8Array,
  size: { width: number; height: number },
): Promise<Uint8Array> {
  const { width, height } = size;
  const deflate = createDeflate({ level: 4 });
  const compressed: Buffer[] = [];
  deflate.on("data", (part: Buffer) => compressed.push(part));
  const finished = once(deflate, "end");
  for (let top = 0; top < height; top += PNG_ROWS_PER_TURN) {
    const rows = Math.min(PNG_ROWS_PER_TURN, height - top);
    const lines = Buffer.allocUnsafe(rows * (1 + width * 3));
    let to = 0;
    for (let row = top; row < top + rows; row += 1) {
      lines[to++] = PNG_FILTER_UP;
      let from = row * width * 4;
      // Each byte less the one above it: a page is mostly the same from row to row.
      const above = row === 0 ? 0 : width * 4;
      for (let x = 0; x < width; x += 1, from += 4) {
        for (let channel = 2; channel >= 0; channel -= 1) {
          const value = bitmap[from + channel] ?? 0;
          lines[to++] = above === 0 ? value : value - (bitmap[from + channel - above] ?? 0);
        }
      }
    }
    if (!deflate.write(lines)) await once(deflate, "drain");
    await nextTurn();
  }
  deflate.end();
  await finished;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits a channel, RGB.
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", Buffer.concat(compressed)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function waitForGuestPaint(
  target: FullPageCaptureTarget,
  signal: AbortSignal | undefined,
): Promise<void> {
  throwIfAborted(signal);
  target.invalidate();
  try {
    if (target.waitForPaint) {
      await target.waitForPaint(signal);
    } else {
      await delay(100, undefined, signal ? { signal } : undefined);
    }
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  }
  throwIfAborted(signal);
}

const NEXT_FRAMES_LIMIT_MS = 100;

/** Waits until a change of our own is drawn; the page itself has nothing to answer here. */
async function waitForNextFrames(target: FullPageCaptureTarget): Promise<void> {
  target.invalidate();
  await target.executeJavaScript(`new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
    setTimeout(() => resolve(false), ${NEXT_FRAMES_LIMIT_MS});
  })`);
}

async function setGuestScroll(
  target: FullPageCaptureTarget,
  position: { x: number; y: number },
): Promise<void> {
  await target.executeJavaScript(`(() => {
    const scrollingElement = document.scrollingElement ?? document.documentElement;
    scrollingElement.scrollLeft = ${position.x};
    scrollingElement.scrollTop = ${position.y};
  })()`);
}

async function readGuestScroll(target: FullPageCaptureTarget): Promise<{ x: number; y: number }> {
  return readScrollPosition(
    await target.executeJavaScript(`(() => {
      const scrollingElement = document.scrollingElement ?? document.documentElement;
      return { x: scrollingElement.scrollLeft, y: scrollingElement.scrollTop };
    })()`),
  );
}

async function judgePinned(
  target: FullPageCaptureTarget,
  captureToken: string,
  place: TilePlace,
): Promise<PinnedJudgement> {
  const answer = (await target.executeJavaScript(judgePinnedScript(captureToken, place))) as
    | Partial<PinnedJudgement>
    | undefined;
  return { changed: answer?.changed ?? 0, bottomTop: answer?.bottomTop ?? null };
}

async function readLayoutShift(input: PageCapturePass, from: number): Promise<number> {
  const shift = await input.target.executeJavaScript(
    layoutShiftScript(input.captureToken, from, from + input.viewport.height),
  );
  return typeof shift === "number" && Number.isFinite(shift) ? shift : 0;
}

function scrollCoversTarget(input: {
  actual: { x: number; y: number };
  target: { x: number; y: number };
  viewport: { width: number; height: number };
  content: PageContentSize;
}): boolean {
  const targetRight = Math.min(input.target.x + input.viewport.width, input.content.width);
  const targetBottom = Math.min(input.target.y + input.viewport.height, input.content.height);
  return (
    input.actual.x <= input.target.x + SCROLL_EPSILON &&
    input.actual.y <= input.target.y + SCROLL_EPSILON &&
    input.actual.x + input.viewport.width >= targetRight - SCROLL_EPSILON &&
    input.actual.y + input.viewport.height >= targetBottom - SCROLL_EPSILON
  );
}

function sameScrollPosition(
  first: { x: number; y: number },
  second: { x: number; y: number },
): boolean {
  return (
    Math.abs(first.x - second.x) <= SCROLL_EPSILON && Math.abs(first.y - second.y) <= SCROLL_EPSILON
  );
}

interface PageCapturePass {
  target: FullPageCaptureTarget;
  captureToken: string;
  content: PageContentSize;
  viewport: { width: number; height: number };
  pixelRatio: number;
  /** The page cuts off what is wider than its window, so the picture does too (delta 190). */
  hidesWidth: boolean;
  /** No further row is begun that would not be done by then. */
  endsBy: number;
  signal?: AbortSignal;
}

interface TileCapture {
  image: FullPageCaptureImage;
  /** The scroll position it was taken at, in the page as it stood at the start. */
  actualScroll: { x: number; y: number };
  /** Where the tile fills the page from: higher up when a bar at the end needs the room. */
  target: { x: number; y: number };
}

async function captureViewportTile(input: PageCapturePass & { tile: Tile }): Promise<TileCapture> {
  const { target, captureToken, signal, tile, viewport } = input;
  let reached = true;
  let latest: TileCapture | null = null;
  for (let attempt = 0; attempt < MAX_TILE_SCROLL_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal);
    await setGuestScroll(target, tile.scroll);
    // The page answers a scroll down (lazy pictures, a header that turns fixed), and gets time for
    // it. The next part of the same row only has to be drawn.
    if (tile.target.x > 0 && attempt === 0) await waitForNextFrames(target);
    else await waitForGuestPaint(target, signal);
    let pinned = await judgePinned(target, captureToken, tile.place);
    const shift = await readLayoutShift(input, tile.scroll.y);
    if (shift !== 0) {
      await setGuestScroll(target, { x: tile.scroll.x, y: tile.scroll.y + shift });
    }
    if (shift !== 0 || pinned.changed > 0) await waitForNextFrames(target);
    const scrolled = await readGuestScroll(target);
    const actualScroll = { x: scrolled.x, y: scrolled.y - shift };
    reached = scrollCoversTarget({
      actual: actualScroll,
      target: tile.target,
      viewport,
      content: input.content,
    });
    if (!reached) continue;

    const image = await captureWholeTile(input);
    const scrollAfterCapture = await readGuestScroll(target);
    if (!sameScrollPosition(scrolled, scrollAfterCapture)) {
      continue;
    }
    // Which it may have become only now: the page was still answering the scroll.
    pinned = await judgePinned(target, captureToken, tile.place);
    const moved = (await readLayoutShift(input, tile.scroll.y)) !== shift;
    const top =
      pinned.bottomTop === null
        ? tile.target.y
        : Math.max(
            0,
            Math.min(
              tile.target.y,
              Math.floor(input.content.height - viewport.height + pinned.bottomTop),
            ),
          );
    latest = { image, actualScroll, target: { x: tile.target.x, y: top } };
    if (pinned.changed === 0 && !moved) return latest;
  }

  // A page that never rests (a bar that comes and goes) still gives a picture.
  if (latest) return latest;
  if (!reached) {
    const now = await readContent(target);
    if (now.height < input.content.height) {
      throw new PageEndedError("The page became shorter during full-page capture.");
    }
  }
  throw new FullPageCaptureUnsupportedError(
    "The page did not remain at a stable scroll position for full-page capture.",
  );
}

/** One viewport of pixels, all of it, or TabPartlyDrawnError. */
async function captureWholeTile(input: PageCapturePass): Promise<FullPageCaptureImage> {
  const whole = {
    width: Math.round(input.viewport.width * input.pixelRatio),
    height: Math.round(input.viewport.height * input.pixelRatio),
  };
  const deadline = Date.now() + WHOLE_TILE_WAIT_MS;
  for (;;) {
    input.target.invalidate();
    const image = input.target.createImageFromPng(
      readScreenshotData(
        await input.target.sendDebugCommand("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
        }),
      ),
    );
    throwIfAborted(input.signal);
    if (hasWholeSize(image.getSize(), whole)) return image;
    if (Date.now() >= deadline) throw new TabPartlyDrawnError(image.getSize(), whole);
    await delay(
      WHOLE_TILE_RETRY_MS,
      undefined,
      input.signal ? { signal: input.signal } : undefined,
    );
  }
}

async function captureTiles(input: PageCapturePass): Promise<CapturedBitmap> {
  let output: Uint8Array | null = null;
  let size = { width: 0, height: 0 };
  let scale: PixelScale = { x: 1, y: 1 };
  let shown = input.content;
  const startedAt = Date.now();
  let rows = 0;
  const rowMs = () => (Date.now() - startedAt) / rows;
  for (const tile of planTiles(input.content, input.viewport)) {
    if (tile.target.x === 0) {
      if (rows > 0 && Date.now() + rowMs() > input.endsBy) {
        shown = { width: input.content.width, height: tile.target.y };
        break;
      }
      rows += 1;
    }
    const capture = await captureViewportTile({ ...input, tile });
    if (!output) {
      const tileSize = capture.image.getSize();
      scale = {
        x: tileSize.width / input.viewport.width,
        y: tileSize.height / input.viewport.height,
      };
      size = {
        width: Math.round(input.content.width * scale.x),
        height: Math.round(input.content.height * scale.y),
      };
      output = new Uint8Array(size.width * size.height * 4);
    }
    copyTile({
      output,
      outputWidth: size.width,
      content: input.content,
      viewport: input.viewport,
      target: capture.target,
      actualScroll: capture.actualScroll,
      tile: capture.image,
      scale,
    });
  }
  if (!output) throw new FullPageCaptureError("Full-page capture produced no tiles");
  const height = Math.round(shown.height * scale.y);
  return {
    bitmap: output.subarray(0, size.width * height * 4),
    size: { width: size.width, height },
    content: shown,
    rowMs: rowMs(),
  };
}

async function readContent(target: FullPageCaptureTarget): Promise<PageContentSize> {
  return readContentSize(await target.sendDebugCommand("Page.getLayoutMetrics"));
}

function sameContentSize(first: PageContentSize, second: PageContentSize): boolean {
  return first.width === second.width && first.height === second.height;
}

/** The page is measured at its top: a header that turns fixed when scrolled changes its height. */
async function goToPageTop(
  target: FullPageCaptureTarget,
  signal: AbortSignal | undefined,
): Promise<void> {
  await setGuestScroll(target, { x: 0, y: 0 });
  await waitForGuestPaint(target, signal);
}

/**
 * The page at the height it had when the capture began. A pass during which the captured part itself
 * moved is taken again, since its tiles do not fit together.
 */
async function captureStableLayout(
  input: Omit<PageCapturePass, "content" | "endsBy"> & { budgetMs: number },
): Promise<CapturedBitmap & { page: PageContentSize; pageAtStart: number; outOfTime: boolean }> {
  const { target, captureToken, signal } = input;
  const startedAt = Date.now();
  const budgetMs = Math.max(0, input.budgetMs - BUDGET_RESERVE_MS);
  let rowMs = 0;
  const readPage = async () => {
    const page = await readContent(target);
    return input.hidesWidth ? { ...page, width: Math.min(page.width, input.viewport.width) } : page;
  };
  await goToPageTop(target, signal);
  const first = await unlessAborted(readPage(), signal);
  let start = first;
  for (let pass = 0; pass < MAX_LAYOUT_PASSES; pass += 1) {
    throwIfAborted(signal);
    const whole = fitContent({ ...input, content: start });
    const endsBy = startedAt + budgetMs * (pass === 0 ? FIRST_PASS_SHARE : 1);
    // A pass that is taken again is planned to be done in time, with what belongs at its end.
    const rows = rowMs > 0 ? Math.floor((endsBy - Date.now()) / (rowMs * 1.15)) : Infinity;
    if (rows < 1) break;
    const content = {
      width: whole.width,
      height: Math.min(whole.height, rows * input.viewport.height),
    };
    // Where elements spread over the page stand, noted before a pass and compared after it: a page
    // that only grew at its end (an endless product list) left the captured part as it was, one whose
    // pictures arrived meanwhile moved everything below them.
    await target.executeJavaScript(rememberLayoutScript(captureToken));
    let capture: CapturedBitmap | null = null;
    try {
      capture = await captureTiles({ ...input, content, endsBy });
      rowMs = capture.rowMs;
    } catch (error) {
      if (!(error instanceof PageEndedError)) throw error;
    }
    await goToPageTop(target, signal);
    const page = await readPage();
    const settled =
      sameContentSize(start, page) ||
      (page.width === start.width &&
        (await target.executeJavaScript(
          layoutMovedScript(captureToken, capture?.content.height ?? 0),
        )) !== true);
    if (capture && settled) {
      const outOfTime = capture.content.height < whole.height;
      return { ...capture, page, pageAtStart: start.height, outOfTime };
    }
    start = { width: page.width, height: Math.min(first.height, page.height) };
  }
  throw new FullPageCaptureUnsupportedError(
    "The page layout kept changing during full-page capture.",
  );
}

export async function captureFullPage(
  target: FullPageCaptureTarget,
  options: FullPageCaptureOptions = {},
): Promise<FullPageCapture> {
  throwIfAborted(options.signal);
  const captureToken = `__paseoFullPageCapture_${randomUUID().replaceAll("-", "")}`;
  const originalState = readPageCaptureState(
    await target.executeJavaScript(`({
      scrollX,
      scrollY,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      pixelRatio: devicePixelRatio * (visualViewport ? visualViewport.scale : 1),
      hidesWidth: [document.documentElement, document.body].some((element) =>
        element && ['hidden', 'clip'].includes(getComputedStyle(element).overflowX))
    })`),
  );
  let result: FullPageCapture | undefined;
  let captureError: unknown;
  let captureFailed = false;

  try {
    throwIfAborted(options.signal);
    await target.executeJavaScript(installPinnedScript(captureToken));
    await waitForGuestPaint(target, options.signal);

    const capture = await unlessAborted(
      captureStableLayout({
        target,
        captureToken,
        viewport: {
          width: originalState.viewportWidth,
          height: originalState.viewportHeight,
        },
        pixelRatio: originalState.pixelRatio,
        hidesWidth: originalState.hidesWidth === true,
        budgetMs: options.budgetMs ?? Infinity,
        ...(options.signal ? { signal: options.signal } : {}),
      }),
      options.signal,
    );
    const { page, pageAtStart } = capture;
    const shownHeight = capture.content.height;
    const cutBefore = shownHeight < pageAtStart ? "too_tall" : "grew";
    result = {
      encodePng: () => encodePng(capture.bitmap, capture.size),
      image: target.createImageFromBitmap(capture.bitmap, capture.size),
      ...(page.height > shownHeight
        ? {
            pageCut: {
              pageHeight: page.height,
              shownHeight,
              reason: capture.outOfTime ? "out_of_time" : cutBefore,
            },
          }
        : {}),
    };
  } catch (error) {
    captureError = error;
    captureFailed = true;
  }

  let cleanupError: unknown;
  let cleanupFailed = false;
  try {
    const restored = target.executeJavaScript(
      restorePinnedScript(captureToken, { x: originalState.scrollX, y: originalState.scrollY }),
    );
    // A page that is too busy to be put back must not keep the tab's next command waiting.
    await Promise.race([restored, delay(RESTORE_LIMIT_MS, undefined, { ref: false })]);
    await waitForGuestPaint(target, undefined);
  } catch (error) {
    cleanupError = error;
    cleanupFailed = true;
  }

  if (captureFailed) {
    throw captureError;
  }
  if (cleanupFailed) {
    throw cleanupError;
  }
  if (!result) {
    throw new FullPageCaptureError("Full-page capture returned no image");
  }
  return result;
}
