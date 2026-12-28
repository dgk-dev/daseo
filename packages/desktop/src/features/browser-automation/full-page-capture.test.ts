import { inflateSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import {
  captureFullPage,
  encodePng,
  FullPageCaptureUnsupportedError,
  type FullPageCaptureImage,
  type FullPageCaptureTarget,
} from "./full-page-capture.js";

function solidBitmap(width: number, height: number, value: number): Uint8Array {
  const bitmap = new Uint8Array(width * height * 4);
  bitmap.fill(value);
  return bitmap;
}

class FakeImage implements FullPageCaptureImage {
  public constructor(
    private readonly bitmap: Uint8Array,
    private readonly size: { width: number; height: number },
  ) {}

  public getSize(): { width: number; height: number } {
    return this.size;
  }

  public toBitmap(): Uint8Array {
    return this.bitmap;
  }

  public toPNG(): Uint8Array {
    return this.bitmap;
  }
}

interface HarnessOptions {
  contentSizes: { width: number; height: number }[];
  tiles: FullPageCaptureImage[];
  scrollPosition?: (x: number, y: number) => { x: number; y: number };
  hidesWidth?: boolean;
  /** What the page answers when asked what is pinned, and how far it has moved. */
  judge?: (call: number) => { changed: number; bottomTop: number | null };
  shift?: (scrollY: number) => number;
  /** How many passes find the captured part moved. */
  movedPasses?: number;
  afterPaint?: (position: { x: number; y: number }) => { x: number; y: number };
}

class FullPageCaptureHarness implements FullPageCaptureTarget {
  public readonly scripts: string[] = [];
  public readonly debugCommands: string[] = [];
  public invalidations = 0;
  public outputBitmap: Uint8Array | null = null;
  public outputSize: { width: number; height: number } | null = null;
  private captureIndex = 0;
  private judgements = 0;
  private movedReads = 0;
  private metricsIndex = 0;
  private scroll = { x: 1, y: 1 };

  public constructor(private readonly options: HarnessOptions) {}

  public async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    if (code.includes("?.moved(")) return (this.options.movedPasses ?? 0) > this.movedReads++;
    if (code.includes("?.judge(")) return this.options.judge?.(this.judgements++);
    if (code.includes("?.shiftAt(")) return this.options.shift?.(this.scroll.y);
    if (code.includes("viewportWidth: innerWidth")) {
      return {
        scrollX: 1,
        scrollY: 1,
        viewportWidth: 2,
        viewportHeight: 2,
        pixelRatio: 1,
        hidesWidth: this.options.hidesWidth ?? false,
      };
    }
    const scrollXMatch = code.match(/scrollingElement\.scrollLeft = (-?\d+(?:\.\d+)?)/);
    const scrollYMatch = code.match(/scrollingElement\.scrollTop = (-?\d+(?:\.\d+)?)/);
    if (scrollXMatch && scrollYMatch) {
      const requested = {
        x: Number(scrollXMatch[1]),
        y: Number(scrollYMatch[1]),
      };
      this.scroll = this.options.scrollPosition
        ? this.options.scrollPosition(requested.x, requested.y)
        : requested;
      return undefined;
    }
    if (code.includes("return { x: scrollingElement.scrollLeft")) {
      return this.scroll;
    }
    return undefined;
  }

  public invalidate(): void {
    this.invalidations += 1;
  }

  public async waitForPaint(): Promise<void> {
    if (this.options.afterPaint) {
      this.scroll = this.options.afterPaint(this.scroll);
    }
  }

  public async sendDebugCommand(command: string): Promise<unknown> {
    this.debugCommands.push(command);
    if (command === "Page.getLayoutMetrics") {
      const index = Math.min(this.metricsIndex, this.options.contentSizes.length - 1);
      this.metricsIndex += 1;
      return { cssContentSize: this.options.contentSizes[index] };
    }
    if (command === "Page.captureScreenshot") {
      return { data: `tile-${this.captureIndex++}` };
    }
    throw new Error(`Unexpected command: ${command}`);
  }

  public createImageFromPng(dataBase64: string): FullPageCaptureImage {
    const index = Number(dataBase64.replace("tile-", ""));
    const tile = this.options.tiles[index];
    if (!tile) {
      throw new Error(`Missing tile ${index}`);
    }
    return tile;
  }

  public createImageFromBitmap(
    bitmap: Uint8Array,
    size: { width: number; height: number },
  ): FullPageCaptureImage {
    this.outputBitmap = bitmap;
    this.outputSize = size;
    return new FakeImage(bitmap, size);
  }
}

function image(width: number, height: number, value: number): FakeImage {
  return new FakeImage(solidBitmap(width, height, value), { width, height });
}

/** Reads back a PNG of the kind encodePng writes, as RGB rows. */
function decodePng(png: Uint8Array): { width: number; height: number; pixels: number[] } {
  const file = Buffer.from(png);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const data = file.indexOf("IDAT");
  const lines = inflateSync(file.subarray(data + 4, data + 4 + file.readUInt32BE(data - 4)));
  const pixels: number[] = [];
  const stride = width * 3;
  for (let row = 0; row < height; row += 1) {
    expect(lines[row * (stride + 1)]).toBe(2);
    for (let index = 0; index < stride; index += 1) {
      const above = row === 0 ? 0 : pixels[(row - 1) * stride + index]!;
      pixels.push((lines[row * (stride + 1) + 1 + index]! + above) & 0xff);
    }
  }
  return { width, height, pixels };
}

describe("encodePng (delta 190)", () => {
  test("holds every pixel, over more rows than one turn prepares", async () => {
    const [width, height] = [3, 150];
    const bitmap = Uint8Array.from(
      { length: width * height * 4 },
      (_, index) => (index * 37) & 0xff,
    );
    const decoded = decodePng(await encodePng(bitmap, { width, height }));
    const rgb = Array.from({ length: width * height }, (_, pixel) => [
      bitmap[pixel * 4 + 2],
      bitmap[pixel * 4 + 1],
      bitmap[pixel * 4],
    ]).flat();
    expect(decoded).toEqual({ width, height, pixels: rgb });
  });

  test("lets other work run while a tall page is encoded", async () => {
    let turns = 0;
    const ticking = setInterval(() => (turns += 1), 1);
    await encodePng(new Uint8Array(1280 * 4000 * 4), { width: 1280, height: 4000 });
    clearInterval(ticking);
    expect(turns).toBeGreaterThan(5);
  });
});

describe("captureFullPage", () => {
  test("stitches successive viewport rows and restores temporary page state", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [
        { width: 2, height: 4 },
        { width: 2, height: 4 },
      ],
      tiles: [image(2, 2, 1), image(2, 2, 2)],
    });

    const { image: captured } = await captureFullPage(harness);

    expect(captured.getSize()).toEqual({ width: 2, height: 4 });
    expect(Array.from(captured.toBitmap())).toEqual([...Array(16).fill(1), ...Array(16).fill(2)]);
    expect(harness.invalidations).toBeGreaterThanOrEqual(2);
    const places = harness.scripts.flatMap((script) => /judge\((.*)\)/.exec(script)?.[1] ?? []);
    // Judged before and after each picture: the page may answer the scroll late.
    expect(places).toEqual([
      '{"first":true,"last":false}',
      '{"first":true,"last":false}',
      '{"first":false,"last":true}',
      '{"first":false,"last":true}',
    ]);
    const restoreScript = harness.scripts.at(-1) ?? "";
    expect(restoreScript).toContain("left: 1, top: 1");
    expect(restoreScript).toContain("state.restore()");
  });

  test("crops the final tile when the browser clamps its scroll position", async () => {
    const finalBitmap = new Uint8Array([...Array(8).fill(3), ...Array(8).fill(4)]);
    const harness = new FullPageCaptureHarness({
      contentSizes: [
        { width: 2, height: 5 },
        { width: 2, height: 5 },
      ],
      tiles: [image(2, 2, 1), image(2, 2, 2), new FakeImage(finalBitmap, { width: 2, height: 2 })],
      scrollPosition: (x, y) => ({ x, y: Math.min(y, 3) }),
    });

    const { image: captured } = await captureFullPage(harness);

    expect(captured.getSize()).toEqual({ width: 2, height: 5 });
    expect(Array.from(captured.toBitmap().slice(-8))).toEqual(Array(8).fill(4));
  });

  test("a page that moved up when its header left the flow loses no strip (delta 190)", async () => {
    // Everything stands 1 px higher once scrolled, so the tile is taken 1 px higher.
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 6 }],
      tiles: [image(2, 2, 1), image(2, 2, 2), image(2, 2, 3)],
      shift: (scrollY) => (scrollY > 0 ? -1 : 0),
      scrollPosition: (x, y) => ({ x, y: Math.min(y, 3) }),
    });
    const { image: captured } = await captureFullPage(harness);
    expect(Array.from(captured.toBitmap())).toEqual(
      [1, 2, 3].flatMap((value) => Array(16).fill(value)),
    );
  });

  test("takes a tile again when something was pinned only after its picture (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 2 }],
      tiles: [image(2, 2, 1), image(2, 2, 2)],
      judge: (call) => ({ changed: call === 1 ? 1 : 0, bottomTop: null }),
    });
    const { image: captured } = await captureFullPage(harness);
    expect(Array.from(captured.toBitmap())).toEqual(Array(16).fill(2));
  });

  test("a bar at the bottom is whole, also when the last tile is low (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 3 }],
      tiles: [image(2, 2, 1), image(2, 2, 2)],
      judge: (call) => ({ changed: 0, bottomTop: call > 1 ? 0 : null }),
    });
    const { image: captured } = await captureFullPage(harness);
    // The last tile adds one row, the bar in it is two high.
    expect(Array.from(captured.toBitmap())).toEqual([...Array(8).fill(1), ...Array(16).fill(2)]);
  });

  test("rejects a page that asynchronously redirects the requested scroll", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 4 }],
      tiles: [image(2, 2, 1)],
      afterPaint: (position) => ({ x: position.x, y: position.y > 0 ? 0 : position.y }),
    });

    await expect(captureFullPage(harness)).rejects.toThrow(
      "stable scroll position for full-page capture",
    );

    expect(
      harness.debugCommands.filter((command) => command === "Page.captureScreenshot"),
    ).toHaveLength(1);
  });

  test("recaptures at the first height when the captured part moved", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [
        { width: 2, height: 4 },
        { width: 2, height: 6 },
        { width: 2, height: 6 },
      ],
      tiles: [image(2, 2, 1), image(2, 2, 2), image(2, 2, 3), image(2, 2, 4)],
      movedPasses: 1,
    });

    const { image: captured, pageCut } = await captureFullPage(harness);

    expect(captured.getSize()).toEqual({ width: 2, height: 4 });
    expect(Array.from(captured.toBitmap())).toEqual([...Array(16).fill(3), ...Array(16).fill(4)]);
    expect(pageCut).toEqual({ pageHeight: 6, shownHeight: 4, reason: "grew" });
  });

  test("a page that only grows at its end is taken once, at its first height (delta 190)", async () => {
    let height = 4;
    const harness = new FullPageCaptureHarness({
      contentSizes: Array.from({ length: 9 }, () => ({ width: 2, height: (height += 2) - 2 })),
      tiles: [image(2, 2, 1), image(2, 2, 2)],
    });

    const { image: captured, pageCut } = await captureFullPage(harness);

    expect(captured.getSize()).toEqual({ width: 2, height: 4 });
    expect(pageCut).toEqual({ pageHeight: 6, shownHeight: 4, reason: "grew" });
  });

  test("waits for a tile that is drawn whole and fails when it never is (delta 190)", async () => {
    const late = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 2 }],
      tiles: [image(2, 0, 1), image(2, 2, 2)],
    });
    const { image: captured } = await captureFullPage(late);
    expect(Array.from(captured.toBitmap())).toEqual(Array(16).fill(2));

    const never = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 2 }],
      tiles: Array.from({ length: 200 }, () => image(2, 0, 1)),
    });
    await expect(captureFullPage(never)).rejects.toThrow("only 2x0 of the tab's 2x2 pixels");
  });

  test("a capture that is called off ends at once, also while DevTools hangs (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 2 }],
      tiles: [],
    });
    const answer = harness.sendDebugCommand.bind(harness);
    harness.sendDebugCommand = async (command) =>
      command === "Page.captureScreenshot" ? new Promise(() => {}) : answer(command);
    const abort = new AbortController();
    const captured = captureFullPage(harness, { signal: abort.signal });
    setTimeout(() => abort.abort(new Error("out of time")), 20);
    await expect(captured).rejects.toThrow("out of time");
    expect(harness.scripts.at(-1)).toContain("state.restore()");
  });

  test("a page taller than one picture gives the first part and says so (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 300 }],
      tiles: Array.from({ length: 128 }, () => image(2, 2, 1)),
    });
    const { image: captured, pageCut } = await captureFullPage(harness);
    expect(captured.getSize()).toEqual({ width: 2, height: 256 });
    expect(pageCut).toEqual({ pageHeight: 300, shownHeight: 256, reason: "too_tall" });
  });

  test("a page that takes too long is shown as far as it gets, and says so (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 100 }],
      tiles: Array.from({ length: 128 }, () => image(2, 2, 1)),
    });
    harness.waitForPaint = async () => new Promise((resolve) => setTimeout(resolve, 20));
    const { image: captured, pageCut } = await captureFullPage(harness, { budgetMs: 3_600 });
    const { height } = captured.getSize();
    expect(height).toBeGreaterThan(2);
    expect(height).toBeLessThan(100);
    expect(captured.toBitmap()).toHaveLength(2 * height * 4);
    expect(pageCut).toEqual({ pageHeight: 100, shownHeight: height, reason: "out_of_time" });
  });

  test("a page that hides what is wider than its window is as wide as the window (delta 190)", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 5, height: 2 }],
      tiles: [image(2, 2, 7)],
      hidesWidth: true,
    });
    const { image: captured } = await captureFullPage(harness);
    expect(captured.getSize()).toEqual({ width: 2, height: 2 });
  });

  test("refuses a page too wide for one picture", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 20_000_000, height: 2 }],
      tiles: [],
    });
    await expect(captureFullPage(harness)).rejects.toBeInstanceOf(FullPageCaptureUnsupportedError);
  });

  test("restores the page after a tile capture fails", async () => {
    const harness = new FullPageCaptureHarness({
      contentSizes: [{ width: 2, height: 2 }],
      tiles: [],
    });

    await expect(captureFullPage(harness)).rejects.toThrow("Missing tile 0");

    const restoreScript = harness.scripts.at(-1) ?? "";
    expect(restoreScript).toContain("left: 1, top: 1");
    expect(restoreScript).toContain("state.restore()");
  });
});
