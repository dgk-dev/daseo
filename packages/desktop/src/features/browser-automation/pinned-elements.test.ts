import { JSDOM } from "jsdom";
import { describe, expect, test } from "vitest";
import {
  installPinnedScript,
  judgePinnedScript,
  layoutMovedScript,
  layoutShiftScript,
  rememberLayoutScript,
  restorePinnedScript,
} from "./pinned-elements.js";

const FIRST = { first: true, last: false };
const MIDDLE = { first: false, last: false };
const LAST = { first: false, last: true };

/** A page whose elements stand where their data-top says; what is fixed covers the window there. */
function openPage(body: string, head = "") {
  const { window } = new JSDOM(`<head>${head}</head><body>${body}</body>`, {
    runScripts: "outside-only",
  });
  const { document } = window;
  const proto = window.Element.prototype;
  proto.getBoundingClientRect = function (this: Element) {
    const top = Number(this.getAttribute("data-top") ?? 0);
    const size = this.hasAttribute("data-empty") ? 0 : 60;
    return { top, bottom: top + size, width: size, height: size } as DOMRect;
  };
  const covering = (root: Document | ShadowRoot) =>
    Array.from(root.querySelectorAll("*")).filter(
      (element) =>
        element.shadowRoot || window.getComputedStyle(element).position.match(/fixed|sticky/),
    );
  for (const owner of [window.Document.prototype, window.ShadowRoot.prototype]) {
    Object.assign(owner, {
      elementsFromPoint(this: Document | ShadowRoot) {
        return covering(this);
      },
    });
  }
  const run = (code: string) => window.eval(code) as unknown;
  const scrolls: unknown[] = [];
  proto.scrollTo = (...args: unknown[]) => {
    // The capture's own style sheet is gone by then.
    scrolls.push([document.querySelectorAll("style").length, ...args]);
  };
  const before = document.body.innerHTML;
  run(installPinnedScript("capture"));
  return {
    document,
    window,
    run,
    before,
    scrolls,
    judge: (place: typeof FIRST) =>
      run(judgePinnedScript("capture", place)) as { changed: number; bottomTop: number | null },
    restore: () => run(restorePinnedScript("capture", { x: 0, y: 0 })),
    shows: (selector: string) =>
      window.getComputedStyle(document.querySelector(selector)!).opacity !== "0",
  };
}

describe("what is pinned to the window during a full page (delta 190)", () => {
  test("a header that turns fixed once the page is scrolled is in the first tile only", () => {
    const page = openPage(
      '<header id="head">Shop</header>',
      "<style>.stuck { position: fixed }</style>",
    );
    expect(page.judge(FIRST).changed).toBe(0);
    page.document.querySelector("#head")!.classList.add("stuck");
    expect(page.judge(MIDDLE).changed).toBe(1);
    expect(page.shows("#head")).toBe(false);
    // Nothing new: no further paint is needed.
    expect(page.judge(LAST).changed).toBe(0);
    page.document.querySelector("#head")!.classList.remove("stuck");
    expect(page.judge(MIDDLE).changed).toBe(1);
    expect(page.shows("#head")).toBe(true);
    expect(page.document.querySelector("#head")!.hasAttribute("style")).toBe(false);
  });

  test("a bar at the bottom, inserted meanwhile, is in the last tile only", () => {
    const page = openPage("<main>Products</main>");
    page.judge(FIRST);
    const bar = '<div id="bar" data-top="700" style="position: fixed">Buy</div>';
    page.document.body.insertAdjacentHTML("beforeend", bar);
    expect(page.judge(MIDDLE)).toEqual({ changed: 1, bottomTop: null });
    expect(page.shows("#bar")).toBe(false);
    expect(page.judge(LAST)).toEqual({ changed: 1, bottomTop: 700 });
    expect(page.shows("#bar")).toBe(true);
  });

  test("a holder without a size stands where its button does", () => {
    const page = openPage(
      '<div id="chat" data-empty style="position: fixed"><button data-top="690">Chat</button></div>',
    );
    page.judge(FIRST);
    expect(page.shows("#chat")).toBe(false);
    expect(page.judge(LAST).bottomTop).toBe(690);
    expect(page.shows("#chat")).toBe(true);
  });

  test("one window that is the whole page shows everything", () => {
    const page = openPage(
      '<i id="a" style="position: fixed"></i><i id="b" data-top="700" style="position: fixed"></i>',
    );
    page.judge({ first: true, last: true });
    expect([page.shows("#a"), page.shows("#b")]).toEqual([true, true]);
  });

  test("finds what is fixed in an open shadow root", () => {
    const page = openPage('<div id="host"></div>');
    const root = page.document.querySelector("#host")!.attachShadow({ mode: "open" });
    root.innerHTML = '<nav style="position: fixed">Menu</nav>';
    expect(page.judge(MIDDLE).changed).toBe(1);
    expect(page.window.getComputedStyle(root.querySelector("nav")!).opacity).toBe("0");
    page.restore();
    expect(root.innerHTML).toBe('<nav style="position: fixed">Menu</nav>');
  });

  test("a sticky toolbar keeps its place in the page, one in a list of its own is left alone", () => {
    const page = openPage(
      '<div id="tools" style="position: sticky; top: 0px"></div><div style="overflow: auto"><b id="inner" style="position: sticky; top: 0px"></b></div>',
    );
    page.judge(MIDDLE);
    const tools = page.document.querySelector<HTMLElement>("#tools")!.style;
    expect(tools.position).toBe("relative");
    expect(page.window.getComputedStyle(page.document.querySelector("#inner")!).position).toBe(
      "sticky",
    );
  });

  test("puts every style back letter by letter", () => {
    const page = openPage(
      '<p id="a" style="position:fixed;opacity:.9 !important;transition:all 1s"></p><p id="b" style="position:sticky;top:12px"></p>',
    );
    page.judge(MIDDLE);
    expect(page.document.body.innerHTML).not.toBe(page.before);
    page.restore();
    expect(page.document.body.innerHTML).toBe(page.before);
    expect(page.document.querySelectorAll("style")).toHaveLength(0);
    expect(page.run("'capture' in globalThis")).toBe(false);
    expect(page.scrolls).toEqual([[0, { left: 0, top: 0, behavior: "instant" }]]);
  });

  test("keeps what the page itself changed during the capture", () => {
    const page = openPage(
      '<p id="a" style="position: fixed"></p><p id="b" style="position: sticky; top: 12px"></p>',
    );
    const [a, b] = ["#a", "#b"].map((id) => page.document.querySelector<HTMLElement>(id)!);
    page.judge(MIDDLE);
    a!.style.opacity = "0.5";
    a!.style.color = "red";
    // Shown by the page again: hidden for the next tile, and the page's value is the one kept.
    expect(page.judge(MIDDLE).changed).toBe(1);
    expect(page.shows("#a")).toBe(false);
    b!.style.color = "blue";
    b!.remove();
    page.restore();
    expect([a!.style.opacity, a!.style.color, a!.style.length]).toEqual(["0.5", "red", 3]);
    expect([b!.style.position, b!.style.top, b!.style.color]).toEqual(["sticky", "12px", "blue"]);
  });

  test("measures how far the page moved, and tells a ticker from a shifted page", () => {
    const rows = Array.from({ length: 30 }, (_, index) => `<p data-top="${index * 100}"></p>`);
    const page = openPage(rows.join(""));
    page.run(rememberLayoutScript("capture"));
    const all = Array.from(page.document.querySelectorAll("p"));
    all[3]!.setAttribute("data-top", "340");
    expect(page.run(layoutShiftScript("capture", 0, 1_000))).toBe(0);
    expect(page.run(layoutMovedScript("capture", 3_000))).toBe(false);
    for (const row of all) row.setAttribute("data-top", String(Number(row.dataset.top) - 80));
    expect(page.run(layoutShiftScript("capture", 1_000, 2_000))).toBe(-80);
    expect(page.run(layoutMovedScript("capture", 3_000))).toBe(true);
  });
});
