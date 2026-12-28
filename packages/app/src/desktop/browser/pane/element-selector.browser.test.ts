import { userEvent } from "@vitest/browser/context";
import { afterEach, describe, expect, it } from "vitest";
import {
  createElementSelectorController,
  type ElementSelectorOutcome,
} from "./element-selector.electron";

/** The page is this document: its script runs here, and the mouse is the browser's own. */
function openPage(html: string): HTMLElement {
  document.body.innerHTML = html;
  const webview = document.createElement("div");
  webview.style.display = "none";
  document.body.append(webview);
  return Object.assign(webview, {
    executeJavaScript: async (code: string) => window.eval(code) as unknown,
  });
}

async function pick(webview: HTMLElement, target: Element): Promise<ElementSelectorOutcome> {
  const picked = new Promise<ElementSelectorOutcome>((resolve) => {
    createElementSelectorController().start({ webview, mode: "annotate", onFinish: resolve });
  });
  await expect.poll(() => "__paseoSelector" in window).toBe(true);
  await userEvent.click(target, { force: true });
  return picked;
}

const by = (id: string) => document.getElementById(id) as HTMLElement;

describe("the element picker (delta 190)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("picks the button under an overlay that lets clicks through, without pressing it", async () => {
    const webview = openPage(
      `<button id="buy" style="width:120px;height:40px">Buy</button>
       <div id="overlay" style="position:fixed;inset:0;pointer-events:none"></div>`,
    );
    let pressed = false;
    by("buy").addEventListener("click", () => (pressed = true));
    const outcome = await pick(webview, by("buy"));
    expect(outcome).toMatchObject({ type: "selected", selection: { tag: "button" } });
    expect(pressed).toBe(false);
  });

  it("picks what stands in front when it takes clicks itself", async () => {
    const webview = openPage(
      `<button id="buy" style="width:120px;height:40px">Buy</button>
       <section id="banner" style="position:fixed;inset:0"></section>`,
    );
    const outcome = await pick(webview, by("buy"));
    expect(outcome).toMatchObject({ type: "selected", selection: { tag: "section" } });
  });
});
