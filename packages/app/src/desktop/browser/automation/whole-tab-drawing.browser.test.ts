import { afterEach, describe, expect, it, vi } from "vitest";

const webviews = new Map<string, HTMLElement>();
vi.mock("@/desktop/browser/resident-webviews", () => ({
  getResidentBrowserWebview: (id: string) => webviews.get(id) ?? null,
}));

import { isTabDrawnWhole, withWholeTabDrawn } from "./whole-tab-drawing";

function addTab(input: { width: number; height: number; presented: boolean }): HTMLElement {
  const surface = document.createElement("div");
  surface.setAttribute("data-paseo-browser-surface", "tab");
  surface.setAttribute("aria-hidden", String(!input.presented));
  surface.style.cssText = "position:fixed;left:0;top:0;width:100px;height:100px;overflow:hidden";
  const webview = document.createElement("webview");
  webview.style.cssText = `display:block;position:absolute;width:${input.width}px;height:${input.height}px`;
  surface.append(webview);
  document.body.append(surface);
  webviews.set("tab", webview);
  return webview;
}

const transformDuring = (webview: HTMLElement) =>
  withWholeTabDrawn("tab", async () => webview.style.transform);

describe("a tab drawn whole for its picture (delta 190)", () => {
  afterEach(() => {
    webviews.clear();
    document.body.innerHTML = "";
  });

  it("knows how far Chromium draws a tab larger than the app window", () => {
    // Measured with a 1000x669 window: 1300x870 of a 2560x1440 tab.
    const appWindow = { width: 1000, height: 669 };
    const at = (left: number, top: number, width: number, height: number) =>
      isTabDrawnWhole({ left, top, width, height }, appWindow);
    expect(at(0, 0, 1280, 800)).toBe(true);
    expect(at(0, 0, 1280, 871)).toBe(false);
    expect(at(0, 0, 2560, 800)).toBe(false);
    expect(at(200, -300, 800, 800)).toBe(false);
  });

  it("squeezes a parked tab only while its picture is taken", async () => {
    const webview = addTab({ width: 5000, height: 5000, presented: false });
    expect(await transformDuring(webview)).toContain("matrix");
    expect(webview.style.transform).toBe("");
  });

  it("leaves a tab that is drawn whole alone", async () => {
    const webview = addTab({ width: 90, height: 90, presented: false });
    expect(await transformDuring(webview)).toBe("");
  });

  it("keeps a tab scrolled in its pane on the pane while it is squeezed", async () => {
    const webview = addTab({ width: 5000, height: 5000, presented: true });
    webview.style.left = "-840px";
    webview.style.top = "-200px";
    const corner = await withWholeTabDrawn("tab", async () => {
      const { transform } = getComputedStyle(webview);
      const { e, f } = new DOMMatrix(transform);
      return { x: webview.offsetLeft + e, y: webview.offsetTop + f };
    });
    expect(corner).toEqual({ x: 0, y: 0 });
  });

  it("keeps the tab squeezed until the last of two pictures is taken", async () => {
    const webview = addTab({ width: 5000, height: 5000, presented: false });
    let finishFirst = () => {};
    const first = withWholeTabDrawn(
      "tab",
      () => new Promise<void>((resolve) => (finishFirst = resolve)),
    );
    const second = withWholeTabDrawn("tab", async () => {});
    await second;
    expect(webview.style.transform).toContain("matrix");
    finishFirst();
    await first;
    expect(webview.style.transform).toBe("");
  });

  it("puts an open tab back when its picture failed", async () => {
    const webview = addTab({ width: 5000, height: 5000, presented: true });
    const styles = document.head.querySelectorAll("style").length;
    await expect(
      withWholeTabDrawn("tab", async () => {
        expect(webview.style.transform).toContain("matrix");
        throw new Error("no picture");
      }),
    ).rejects.toThrow("no picture");
    expect(webview.style.transform).toBe("");
    await vi.waitFor(() => expect(document.head.querySelectorAll("style")).toHaveLength(styles));
  });
});
