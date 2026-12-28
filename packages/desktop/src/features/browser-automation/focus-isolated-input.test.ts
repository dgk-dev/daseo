// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatchFocusIsolatedClick } from "./focus-isolated-input.js";

const page = { executeJavaScript: async (code: string) => (0, eval)(code) };
const originalScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScroll;
  document.body.innerHTML = "";
});

/** Clicks #x and returns every click event as [target, x, y, detail, ctrlKey]. */
async function clicksOn(html: string, options = {}) {
  document.body.innerHTML = html;
  const seen: unknown[] = [];
  document.body.addEventListener("click", (event) => {
    const { clientX, clientY, detail, ctrlKey } = event;
    seen.push([(event.target as Element).id, clientX, clientY, detail, ctrlKey]);
  });
  await dispatchFocusIsolatedClick(page, "document.getElementById('x')", { x: 17, y: 24 }, options);
  return seen;
}

describe("the page-made click (A12)", () => {
  it("carries the point, the keys, and the count", async () => {
    const seen = await clicksOn('<button id="x" type="button">Go</button>', {
      doubleClick: true,
      modifiers: ["Control"],
    });
    expect(seen).toEqual([
      ["x", 17, 24, 1, true],
      ["x", 17, 24, 2, true],
    ]);
  });

  it("runs the default action exactly once", async () => {
    await clicksOn('<input id="x" type="checkbox">');
    expect((document.getElementById("x") as HTMLInputElement).checked).toBe(true);

    await clicksOn('<label id="x">Agree<input id="in" type="checkbox"></label>');
    expect((document.getElementById("in") as HTMLInputElement).checked).toBe(true);

    let submits = 0;
    const count = (event: Event) => {
      event.preventDefault();
      submits += 1;
    };
    document.addEventListener("submit", count);
    await clicksOn('<form><button id="x">Send</button></form>');
    document.removeEventListener("submit", count);
    expect(submits).toBe(1);

    await clicksOn('<a id="x" href="#there">Link</a>');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.location.hash).toBe("#there");
  });

  it("works on an SVG element, which has no click method", async () => {
    const seen = await clicksOn('<svg><g id="x" role="button"></g></svg>');
    expect(seen).toEqual([["x", 17, 24, 1, false]]);
  });
});
