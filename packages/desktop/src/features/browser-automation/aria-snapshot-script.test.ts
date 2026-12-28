// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserSnapshotEngine, type SnapshotPage } from "./snapshot-engine.js";
import { ARIA_SNAPSHOT_SCRIPT, type AriaFindQuery } from "./aria-snapshot-script.js";
import { dispatchFocusIsolatedClick } from "./focus-isolated-input.js";
import { observeInputEffect } from "./input-effect.js";

// Runs the real injected snapshot script against a DOM and renders it, so the
// capture and the renderer are tested together. jsdom has no layout: every
// element gets a 10x10 box, and the stylesheet supplies what jsdom's computed
// style leaves empty: inline display for inline elements, and an opacity (the
// script reads an empty opacity as 0, i.e. hidden).
const INLINE_STYLE = "* { opacity: 1; } span, b, i, em, strong, a, label { display: inline; }";

function page(): SnapshotPage {
  return {
    getURL: () => window.location.href,
    // Indirect eval runs the script in the global scope, where jsdom's window lives.
    executeJavaScript: async (code: string) => (0, eval)(code),
  };
}

// The expression that resolves a main-document ref, or the failure.
function elementExpressionOf(engine: BrowserSnapshotEngine, ref: string) {
  const target = engine.resolveRefTarget({ browserId: "browser-1", ref, page: page() });
  return "ok" in target ? target : target.elementExpression;
}

async function snapshotOf(html: string, afterRender?: () => void): Promise<string> {
  document.head.innerHTML = `<title>Fixture</title><style>${INLINE_STYLE}</style>`;
  document.body.innerHTML = html;
  afterRender?.();
  const result = await new BrowserSnapshotEngine().snapshot({
    browserId: "browser-1",
    page: page(),
  });
  return result.snapshot;
}

describe("ARIA snapshot script", () => {
  const originalRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    document.body.innerHTML = "";
  });

  it("joins inline runs with a space only where the page has whitespace", async () => {
    const snapshot = await snapshotOf(
      "<p><span>T</span><span>h</span><span>i</span><span>s</span> <b>is</b> bold</p>",
    );
    expect(snapshot).toBe(['- document "Fixture"', '  - text: "This is bold"'].join("\n"));
  });

  it("keeps whitespace written inside the inline element", async () => {
    const snapshot = await snapshotOf("<p>Price:<span> $5</span><b>.00 </b>today</p>");
    expect(snapshot).toBe(['- document "Fixture"', '  - text: "Price: $5.00 today"'].join("\n"));
  });

  it("keeps block elements on their own lines", async () => {
    const snapshot = await snapshotOf("<div><div>Alpha item</div><div>Beta item</div></div>");
    expect(snapshot).toBe(
      ['- document "Fixture"', '  - text: "Alpha item"', '  - text: "Beta item"'].join("\n"),
    );
  });

  it("marks the focused element and disabled controls", async () => {
    const snapshot = await snapshotOf(
      '<input aria-label="Name"><button disabled>Save</button><fieldset disabled><button>Send</button></fieldset>',
      () => (document.querySelector("input") as HTMLInputElement).focus(),
    );
    expect(snapshot).toContain('- textbox "Name" [focused=true ref=');
    // Disabled controls stay without a ref; the attribute says why.
    expect(snapshot).toContain('- button "Save" [disabled=true]\n');
    expect(snapshot).toMatch(/- button "Send" \[disabled=true\]$/m);
  });

  it("marks the focused element inside an open shadow root", async () => {
    const snapshot = await snapshotOf("<div id=host></div>", () => {
      const host = document.getElementById("host") as HTMLElement;
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = '<input aria-label="Inner">';
      (root.querySelector("input") as HTMLInputElement).focus();
    });
    expect(snapshot).toContain('- textbox "Inner" [focused=true ref=');
  });

  it("reports no focus when nothing is focused", async () => {
    const snapshot = await snapshotOf('<input aria-label="Name">');
    expect(snapshot).not.toContain("focused=");
  });
});

// Daseo delta 182. Rows and boxes that take a press get a ref; what only holds data does not.
describe("ARIA snapshot script with pressable rows", () => {
  const originalRect = Element.prototype.getBoundingClientRect;

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    document.body.innerHTML = "";
  });

  it("gives the rows of a React Aria menu a ref, by their label or their text", async () => {
    const snapshot = await snapshotOf(
      `<div role="treegrid" aria-label="Menu">
        <div role="row" aria-label="회의 예약" tabindex="-1" data-href="/meetings" data-react-aria-pressable="true"><div role="gridcell"><span>회의 예약</span></div></div>
        <div role="row" tabindex="0" data-react-aria-pressable="true"><div role="gridcell"><span>Leave</span></div></div>
        <div role="row" aria-expanded="false" tabindex="-1"><div role="gridcell">More</div></div>
        <div role="row" aria-label="Off" aria-disabled="true" data-react-aria-pressable="true"><div role="gridcell">Off</div></div>
      </div>`,
    );
    expect(snapshot).toMatch(/- row "회의 예약" \[ref=@e\d+\]/);
    expect(snapshot).toMatch(/- row "Leave" \[ref=@e\d+\]/);
    expect(snapshot).toMatch(/- row "More" \[expanded=false ref=@e\d+\]/);
    expect(snapshot).toMatch(/- row "Off"\n/);
  });

  it("finds such a row by name and resolves its ref", async () => {
    document.head.innerHTML = `<style>${INLINE_STYLE}</style>`;
    document.body.innerHTML =
      '<div role="row" data-react-aria-pressable="true" tabindex="0"><div role="gridcell">Rooms</div></div>';
    const engine = new BrowserSnapshotEngine();
    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: { role: "row", name: "Rooms", exact: true, pattern: null, limit: 5 },
    });
    expect(found.matches).toMatchObject([
      { role: "row", name: "Rooms", ref: expect.stringMatching(/^@e\d+$/) },
    ]);
    const expression = elementExpressionOf(engine, found.matches[0]?.ref ?? "");
    expect((0, eval)(expression as string)).toBe(document.querySelector('[role="row"]'));
  });

  it("lists a box without a role once it is focusable and handles a press", async () => {
    const snapshot = await snapshotOf(
      '<div id="card" tabindex="0">Open report</div><div tabindex="0">Scroll area</div><div id="plain">Plain</div><button><span id="icon" tabindex="0">Save</span></button>',
      () => {
        for (const id of ["card", "plain", "icon"]) {
          // Where React keeps an element's handlers.
          Object.assign(document.getElementById(id) as HTMLElement, {
            __reactProps$test: { onClick: () => undefined },
          });
        }
      },
    );
    expect(snapshot).toMatch(/- generic "Open report" \[ref=@e\d+\]/);
    expect(snapshot.match(/ref=/g)).toHaveLength(2);
  });

  it("keeps a plain table as it was, and does not repeat a selectable data row's cells", async () => {
    const plain = await snapshotOf(
      "<table><tbody><tr><td>1042</td><td>Kim</td></tr></tbody></table><ul><li>Item</li></ul>",
    );
    expect(plain).not.toContain("ref=");
    const selectable = await snapshotOf(
      '<table role="grid"><tbody><tr aria-selected="false" tabindex="-1"><td>1042</td><td>Kim</td></tr><tr aria-selected="false"><td>1043</td><td>Lee</td></tr></tbody></table>',
    );
    expect(selectable).toMatch(/- row \[selected=false ref=@e\d+\]/);
    expect(selectable.match(/ref=/g)).toHaveLength(1);
  });
});

// A same-origin iframe is a separate realm in jsdom as in Chromium: its
// elements fail `instanceof` against the top window's classes, which is the
// mistake these tests guard against.
describe("ARIA snapshot script with iframes", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const fakeRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = fakeRect;
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    document.body.innerHTML = "";
  });

  function mountFrame(innerHtml: string): { frame: HTMLIFrameElement; frameWindow: Window } {
    document.head.innerHTML = `<title>Shop</title><style>${INLINE_STYLE}</style>`;
    document.body.innerHTML = '<h1>Cart page</h1><iframe title="Cart"></iframe>';
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const frameWindow = frame.contentWindow as Window & typeof globalThis;
    const frameDocument = frame.contentDocument as Document;
    frameWindow.Element.prototype.getBoundingClientRect = fakeRect;
    // jsdom has no layout, so no scrollIntoView either.
    frameWindow.Element.prototype.scrollIntoView = () => undefined;
    frameDocument.head.innerHTML = `<style>${INLINE_STYLE}</style>`;
    frameDocument.body.innerHTML = innerHtml;
    return { frame, frameWindow };
  }

  async function snapshotWithEngine(engine: BrowserSnapshotEngine): Promise<string> {
    return (await engine.snapshot({ browserId: "browser-1", page: page() })).snapshot;
  }

  function refFor(snapshot: string, line: string): string {
    const ref = new RegExp(
      `${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\[ref=(@e\\d+)\\]`,
    ).exec(snapshot)?.[1];
    if (!ref) throw new Error(`no ref for ${line} in\n${snapshot}`);
    return ref;
  }

  it("lists same-origin iframe content under the iframe node with refs", async () => {
    mountFrame('<p>Your cart</p><input aria-label="Coupon"><button>Checkout</button>');
    const snapshot = await snapshotWithEngine(new BrowserSnapshotEngine());

    expect(snapshot).toMatch(
      /^- document "Shop"\n {2}- heading "Cart page" \[level=1\]\n {2}- iframe "Cart"\n {4}- text: "Your cart"\n {4}- textbox "Coupon" \[ref=@e\d+\]\n {4}- button "Checkout" \[ref=@e\d+\]$/,
    );
  });

  it("fills and clicks refs inside the frame with the frame's own events", async () => {
    const { frameWindow } = mountFrame('<input aria-label="Coupon"><button>Checkout</button>');
    const frameDocument = frameWindow.document;
    const seen: string[] = [];
    const input = frameDocument.querySelector("input") as HTMLInputElement;
    input.addEventListener("input", (event) => {
      seen.push(`input:${event instanceof (frameWindow as typeof globalThis).Event}`);
    });
    (frameDocument.querySelector("button") as HTMLButtonElement).addEventListener(
      "click",
      (event) => {
        seen.push(`click:${event instanceof (frameWindow as typeof globalThis).MouseEvent}`);
      },
    );
    const engine = new BrowserSnapshotEngine();
    const snapshot = await snapshotWithEngine(engine);

    const fill = await engine.fill({
      browserId: "browser-1",
      page: page(),
      ref: refFor(snapshot, 'textbox "Coupon"'),
      value: "SAVE10",
    });
    const expression = elementExpressionOf(engine, refFor(snapshot, 'button "Checkout"'));
    if (typeof expression !== "string") throw new Error("checkout ref did not resolve");
    const clicked = await dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 });

    expect(fill).toEqual({ ok: true });
    expect(input.value).toBe("SAVE10");
    expect(clicked).toBe(true);
    expect(seen).toEqual(["input:true", "click:true"]);
  });

  it("marks the focused element inside a same-origin frame", async () => {
    const { frame } = mountFrame('<input aria-label="Coupon">');
    frame.focus();
    ((frame.contentDocument as Document).querySelector("input") as HTMLInputElement).focus();

    expect(await snapshotWithEngine(new BrowserSnapshotEngine())).toContain(
      '- textbox "Coupon" [focused=true ref=',
    );
  });

  it("stales refs from a removed frame", async () => {
    const { frame } = mountFrame("<button>Checkout</button>");
    const engine = new BrowserSnapshotEngine();
    const ref = refFor(await snapshotWithEngine(engine), 'button "Checkout"');
    frame.remove();

    expect(await engine.fill({ browserId: "browser-1", page: page(), ref, value: "x" })).toEqual({
      ok: false,
      reason: "stale",
    });
  });

  it("keeps a cross-origin frame as one node with its src", async () => {
    document.head.innerHTML = `<title>Shop</title><style>${INLINE_STYLE}</style>`;
    document.body.innerHTML =
      '<iframe title="Payment" src="https://pay.example/checkout"></iframe><button>Back</button>';
    // Chromium returns null for a document the page may not access.
    Object.defineProperty(document.querySelector("iframe"), "contentDocument", { get: () => null });

    expect(await snapshotWithEngine(new BrowserSnapshotEngine())).toMatch(
      /^- document "Shop"\n {2}- iframe "Payment" \[cross-origin=true src=https:\/\/pay\.example\/checkout\]\n {2}- button "Back" \[ref=@e\d+\]$/,
    );
  });

  it("gives a cross-origin frame its window path for the host (delta 110)", async () => {
    document.head.innerHTML = `<title>Shop</title><style>${INLINE_STYLE}</style>`;
    document.body.innerHTML =
      '<iframe title="Spacer"></iframe><iframe title="Payment" src="https://pay.example/checkout"></iframe>';
    const payment = document.querySelectorAll("iframe")[1] as HTMLIFrameElement;
    Object.defineProperty(payment, "contentDocument", { get: () => null });

    const raw = JSON.parse(String((0, eval)(ARIA_SNAPSHOT_SCRIPT)));
    const paymentNode = raw.root.children.find(
      (node: { name?: string }) => node.name === "Payment",
    );

    expect(paymentNode.frame).toEqual({ path: [1], depth: 1 });
    expect(raw.remaining.nodes).toBe(1500 - raw.stats.nodeCount);
  });

  it("counts frame nodes against the global node cap", async () => {
    const rows = Array.from({ length: 1600 }, (_, index) => `<p>row ${index}</p>`).join("");
    mountFrame(rows);
    const result = await new BrowserSnapshotEngine().snapshot({
      browserId: "browser-1",
      page: page(),
    });

    expect(result.truncated).toBe(true);
    expect(result.stats.nodeCount).toBe(1500);
    expect(result.snapshot).toContain('- text: "Snapshot truncated. It read 1,500 nodes');
  });
});

describe("browser_find script", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const query = (input: Partial<AriaFindQuery>): AriaFindQuery => ({
    role: null,
    name: null,
    exact: false,
    pattern: null,
    limit: 10,
    ...input,
  });

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
    // jsdom has no layout, so no scrolling either.
    Element.prototype.scrollIntoView = () => undefined;
    document.head.innerHTML = `<title>Shop</title><style>${INLINE_STYLE}</style>`;
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    document.body.innerHTML = "";
    delete (window as unknown as Record<symbol, unknown>)[Symbol.for("paseo.browser-automation")];
  });

  it("returns a ref that clicks the matched button", async () => {
    document.body.innerHTML =
      '<nav aria-label="상단 메뉴"><button>장바구니</button></nav><main><button id="add">장바구니 담기</button></main>';
    const clicks: string[] = [];
    document.querySelector("#add")?.addEventListener("click", () => clicks.push("add"));
    const engine = new BrowserSnapshotEngine();

    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "button", name: "장바구니 담기" }),
    });

    expect(found).toEqual({
      total: 1,
      matches: [
        {
          ref: expect.stringMatching(/^@e\d+$/),
          role: "button",
          name: "장바구니 담기",
          states: [],
          landmark: "main",
        },
      ],
    });
    const ref = found.matches[0]?.ref ?? "";
    const expression = elementExpressionOf(engine, ref);
    if (typeof expression !== "string") throw new Error("find ref did not resolve");
    expect(await dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 })).toBe(true);
    expect(clicks).toEqual(["add"]);
  });

  it("matches names as a case-insensitive substring and names the landmark", async () => {
    document.body.innerHTML =
      '<nav aria-label="상단 메뉴"><button>장바구니</button></nav><main><button>장바구니 담기</button><button>Buy</button></main>';

    const found = await new BrowserSnapshotEngine().find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "button", name: "장바구니" }),
    });

    expect(found.total).toBe(2);
    expect(found.matches.map((match) => [match.name, match.landmark])).toEqual([
      ["장바구니", 'navigation "상단 메뉴"'],
      ["장바구니 담기", "main"],
    ]);
  });

  it("gives the same ref a snapshot shows and keeps the snapshot's refs working", async () => {
    document.body.innerHTML = "<button>Save</button><a href='/next'>Next</a>";
    const engine = new BrowserSnapshotEngine();
    const snapshot = (await engine.snapshot({ browserId: "browser-1", page: page() })).snapshot;
    const snapshotRef = /button "Save" \[ref=(@e\d+)\]/.exec(snapshot)?.[1];
    const linkRef = /link "Next" \[ref=(@e\d+)\]/.exec(snapshot)?.[1] ?? "";

    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ name: "save" }),
    });

    expect(found.matches[0]?.ref).toBe(snapshotRef);
    const linkExpression = elementExpressionOf(engine, linkRef);
    if (typeof linkExpression !== "string") throw new Error("snapshot ref stopped resolving");
    expect((0, eval)(linkExpression)).toBe(document.querySelector("a"));
  });

  it("returns non-actionable matches without a ref, with their state and text", async () => {
    document.body.innerHTML =
      '<h2>Reviews</h2><p hidden><button>Hidden buy</button></p><button disabled>Buy</button><div style="display:none"><h2>Old reviews</h2></div>';

    const engine = new BrowserSnapshotEngine();
    const headings = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "heading" }),
    });
    const buttons = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "button" }),
    });

    expect(headings).toEqual({
      total: 1,
      matches: [{ role: "heading", name: "Reviews", states: ["level=2"] }],
    });
    expect(buttons).toEqual({
      total: 1,
      matches: [{ role: "button", name: "Buy", states: ["disabled=true"] }],
    });
  });

  it("supports exact names, regular expressions, and the limit", async () => {
    document.body.innerHTML =
      "<button>Add</button><button>Add more</button><button>Remove</button>";
    const engine = new BrowserSnapshotEngine();

    const exact = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ name: "Add", exact: true }),
    });
    const pattern = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ pattern: { source: "^(add|remove)$", flags: "i" } }),
    });
    const limited = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "button", limit: 1 }),
    });

    expect(exact.matches.map((match) => match.name)).toEqual(["Add"]);
    expect(pattern.matches.map((match) => match.name)).toEqual(["Add", "Remove"]);
    expect(limited.total).toBe(3);
    expect(limited.matches.map((match) => match.name)).toEqual(["Add"]);
  });
});

// Daseo delta 100.
describe("appearing elements, background click order, and the input probe", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const query = (input: Partial<AriaFindQuery>): AriaFindQuery => ({
    role: null,
    name: null,
    exact: false,
    pattern: null,
    limit: 10,
    ...input,
  });
  const nextMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
    Element.prototype.scrollIntoView = () => undefined;
    document.head.innerHTML = `<title>Fixture</title><style>${INLINE_STYLE}</style>`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Element.prototype.getBoundingClientRect = originalRect;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    document.body.innerHTML = "";
    for (const key of [
      "paseo.browser-automation",
      "paseo.browser-automation.insertions",
      "paseo.browser-automation.input-probe",
    ]) {
      delete (window as unknown as Record<symbol, unknown>)[Symbol.for(key)];
    }
  });

  function mountModal(style: string): void {
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", "Create Passkey");
    modal.setAttribute("style", style);
    modal.innerHTML = "<button>Continue</button>";
    document.body.append(modal);
  }

  it("shows a just-inserted modal at opacity 0 with a transition as appearing", async () => {
    document.body.innerHTML = "<button>Add</button>";
    const engine = new BrowserSnapshotEngine();
    await engine.snapshot({ browserId: "browser-1", page: page() });
    mountModal("opacity: 0; transition-duration: 0.4s");
    await nextMicrotasks();

    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "dialog" }),
    });
    const { snapshot } = await engine.snapshot({ browserId: "browser-1", page: page() });

    expect(found.matches).toEqual([
      expect.objectContaining({
        role: "dialog",
        name: "Create Passkey",
        states: ["appearing=true"],
      }),
    ]);
    expect(snapshot).toContain('- dialog "Create Passkey" [appearing=true]');
    expect(snapshot).toMatch(/- button "Continue" \[ref=@e\d+\]/);
  });

  it("keeps an element held at opacity 0 hidden", async () => {
    document.body.innerHTML = "<button>Add</button>";
    const engine = new BrowserSnapshotEngine();
    await engine.snapshot({ browserId: "browser-1", page: page() });
    mountModal("opacity: 0");
    await nextMicrotasks();

    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "dialog" }),
    });

    expect(found.total).toBe(0);
  });

  it("stops calling an opacity-0 element appearing a second after it was inserted", async () => {
    document.body.innerHTML = "<button>Add</button>";
    const engine = new BrowserSnapshotEngine();
    await engine.snapshot({ browserId: "browser-1", page: page() });
    mountModal("opacity: 0; transition-duration: 0.4s");
    await nextMicrotasks();
    const later = performance.now() + 1_500;
    vi.spyOn(performance, "now").mockReturnValue(later);

    const found = await engine.find({
      browserId: "browser-1",
      page: page(),
      query: query({ role: "dialog" }),
    });

    expect(found.total).toBe(0);
  });

  it("presses with buttons 1 and moves focus at mousedown, not before", async () => {
    document.body.innerHTML = '<input aria-label="Before"><button id="go">Go</button>';
    const before = document.querySelector("input") as HTMLInputElement;
    before.focus();
    const go = document.querySelector("#go") as HTMLButtonElement;
    const seen: string[] = [];
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      go.addEventListener(type, (event) => {
        seen.push(`${type}:${(event as MouseEvent).buttons}:${document.activeElement === go}`);
      });
    }
    const engine = new BrowserSnapshotEngine();
    const { snapshot } = await engine.snapshot({ browserId: "browser-1", page: page() });
    const ref = /button "Go" \[ref=(@e\d+)\]/.exec(snapshot)?.[1] ?? "";
    const expression = elementExpressionOf(engine, ref);
    if (typeof expression !== "string") throw new Error("ref did not resolve");

    expect(await dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 })).toBe(true);
    // jsdom has no PointerEvent, so only the mouse events fire here; the capture harness
    // click-effect group checks the pointer events in Chromium.
    expect(seen).toEqual(["mousedown:1:false", "mouseup:0:true", "click:0:true"]);
  });

  it("leaves focus where it was when the page cancels mousedown", async () => {
    document.body.innerHTML = '<input aria-label="Before"><button id="go">Go</button>';
    const before = document.querySelector("input") as HTMLInputElement;
    before.focus();
    document.querySelector("#go")?.addEventListener("mousedown", (event) => event.preventDefault());
    const engine = new BrowserSnapshotEngine();
    const { snapshot } = await engine.snapshot({ browserId: "browser-1", page: page() });
    const ref = /button "Go" \[ref=(@e\d+)\]/.exec(snapshot)?.[1] ?? "";
    const expression = elementExpressionOf(engine, ref);
    if (typeof expression !== "string") throw new Error("ref did not resolve");

    await dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 });

    expect(document.activeElement).toBe(before);
  });

  function expand(button: HTMLButtonElement): void {
    button.setAttribute("aria-expanded", "true");
  }
  function openFadingModal(): void {
    mountModal("opacity: 0; transition-duration: 0.4s");
  }
  function writeSaved(): void {
    (document.querySelector("#out") as HTMLElement).textContent = "Saved";
  }
  function cancelSubmit(event: Event): void {
    event.preventDefault();
  }
  function wrapInCancellingForm(button: HTMLButtonElement): void {
    const form = document.createElement("form");
    button.replaceWith(form);
    form.append(button);
    form.addEventListener("submit", cancelSubmit);
  }

  // onClick runs as the button's click handler; setup prepares the page before the snapshot.
  async function probedClick(
    onClick: ((button: HTMLButtonElement) => void) | null,
    setup?: (button: HTMLButtonElement) => void,
  ) {
    document.body.innerHTML =
      '<div><div><section><button id="go">Go</button><p id="out"></p></section></div></div>';
    const button = document.querySelector("#go") as HTMLButtonElement;
    if (onClick) button.addEventListener("click", () => onClick(button));
    setup?.(button);
    const engine = new BrowserSnapshotEngine();
    const { snapshot } = await engine.snapshot({ browserId: "browser-1", page: page() });
    const ref = /button "Go" \[ref=(@e\d+)\]/.exec(snapshot)?.[1] ?? "";
    const expression = elementExpressionOf(engine, ref);
    if (typeof expression !== "string") throw new Error("ref did not resolve");
    return observeInputEffect({
      page: page(),
      elementExpression: expression,
      signals: {},
      windowMs: 50,
      dispatch: () => dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 }),
    });
  }

  it("names a state change on the element at once", async () => {
    const observed = await probedClick(expand);
    expect(observed.effect).toEqual({ kind: "state", attribute: "aria-expanded", value: "true" });
  });

  it("names a dialog the click appended, still fading in", async () => {
    const observed = await probedClick(openFadingModal);
    expect(observed.effect).toEqual({
      kind: "overlay",
      role: "dialog",
      name: "Create Passkey",
      appearing: true,
    });
  });

  it("names text that changed near the element", async () => {
    const observed = await probedClick(writeSaved);
    expect(observed.effect).toEqual({ kind: "text" });
  });

  it("says only focus moved when the click changed nothing else", async () => {
    const observed = await probedClick(null);
    expect(observed.effect).toEqual({ kind: "focus" });
  });

  it("says the page cancelled a form submit", async () => {
    const observed = await probedClick(null, wrapInCancellingForm);
    expect(observed.effect).toEqual({ kind: "submit-cancelled" });
  });

  // Delta 182: Enter in a typed field fires change first, then submits.
  it("waits past a text field's change event for what comes after it", async () => {
    const field = document.createElement("input");
    const commit = () => field.dispatchEvent(new Event("change", { bubbles: true }));
    const place = (button: HTMLButtonElement) => button.after(field);
    expect((await probedClick(commit, place)).effect).toEqual({ kind: "value" });

    const thenSubmit = await probedClick(commit, (button) => {
      wrapInCancellingForm(button);
      place(button);
    });
    expect(thenSubmit.effect).toEqual({ kind: "submit-cancelled" });
  });
});

describe("field values in snapshots (delta 175)", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalScroll = Element.prototype.scrollIntoView;
  const SECRET = "sk-live-0123456789";
  let engine: BrowserSnapshotEngine;

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
    Element.prototype.scrollIntoView = () => {};
    engine = new BrowserSnapshotEngine();
  });

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    Element.prototype.scrollIntoView = originalScroll;
    document.body.innerHTML = "";
  });

  function render(html: string): void {
    document.head.innerHTML = `<style>${INLINE_STYLE}</style>`;
    document.body.innerHTML = html;
  }

  async function snapshot(): Promise<string> {
    return (await engine.snapshot({ browserId: "b", page: page() })).snapshot;
  }

  async function refOf(role: string): Promise<string> {
    const ref = new RegExp(`- ${role}[^\\n]*ref=(@e\\d+)`).exec(await snapshot())?.[1];
    if (!ref) throw new Error(`No ${role} in the snapshot`);
    return ref;
  }

  async function write(role: string, value: string, valueVisible: boolean) {
    const ref = await refOf(role);
    return engine.fill({ browserId: "b", page: page(), ref, value, valueVisible });
  }

  it("shows what the agent wrote while the field still holds it", async () => {
    render('<input aria-label="Email">');
    await write("textbox", "a@b.co", true);
    expect(await snapshot()).toContain('- textbox "Email" [value="a@b.co" focused=true ref=');
    (document.querySelector("input") as HTMLInputElement).value = "page@changed.it";
    const changed = await snapshot();
    expect(changed).toContain('- textbox "Email" [filled=true focused=true ref=');
    expect(changed).not.toContain("page@changed.it");
  });

  // Delta 176. The page rewrites the field while it handles the agent's input event.
  function renderFormatting(format: (value: string) => string): HTMLInputElement {
    render('<input aria-label="Phone">');
    const input = document.querySelector("input") as HTMLInputElement;
    input.addEventListener("input", () => {
      input.value = format(input.value);
    });
    return input;
  }

  it.each([
    ["01012345678", "010-1234-5678"],
    ["1000", "1,000"],
    ["-1.5", "1 5"],
    ["서울 강남", "서울/강남"],
  ])("shows %s as the page formats it: %s", async (written, formatted) => {
    renderFormatting(() => formatted);
    await write("textbox", written, true);
    expect(await snapshot()).toContain(`- textbox "Phone" [value="${formatted}"`);
  });

  it.each([
    ["1000", "10000"],
    ["abc", "ABC"],
    ["--", "//"],
  ])("does not show a value with other letters or digits than %s: %s", async (written, now) => {
    renderFormatting(() => now);
    await write("textbox", written, true);
    const text = await snapshot();
    expect(text).toContain('- textbox "Phone" [filled=true');
    expect(text).not.toContain(now);
  });

  it("never shows a credential tool's value that reduces to an earlier write of the agent", async () => {
    const input = renderFormatting((value) => value);
    await write("textbox", "4242 1111", true);
    await write("textbox", "4242-1111", false);
    expect(input.value).toBe("4242-1111");
    const text = await snapshot();
    expect(text).toContain('- textbox "Phone" [filled=true');
    expect(text).not.toContain("4242");
  });

  it("cuts a long value at 100 characters", async () => {
    render('<input aria-label="Note">');
    await write("textbox", "x".repeat(150), true);
    expect(await snapshot()).toContain(`value="${"x".repeat(100)}…"`);
  });

  it("never shows a value a credential tool wrote", async () => {
    render('<input aria-label="API key"><div contenteditable="true" aria-label="Note"></div>');
    await write("textbox", SECRET, false);
    expect(await snapshot()).toContain('- textbox "API key" [filled=true');
    expect(await snapshot()).not.toContain(SECRET);
  });

  it.each([
    ["a labelled field", `<input aria-label="Key" value="${SECRET}">`],
    ["a field with no name of its own", `<input value="${SECRET}">`],
    ["an email field", `<input type="email" value="${SECRET}">`],
    ["a textarea", `<textarea>${SECRET}</textarea>`],
    ["a textarea in its label", `<label>Key <textarea>${SECRET}</textarea></label>`],
    ["a textarea in a cell", `<table><tr><td><textarea>${SECRET}</textarea></td></tr></table>`],
    [
      "a textarea that names another element",
      `<textarea id="k">${SECRET}</textarea><button aria-labelledby="k">Copy</button>`,
    ],
  ])("never shows a prefilled value: %s", async (_name, html) => {
    render(html);
    const text = await snapshot();
    expect(text).toContain("filled=true");
    expect(text).not.toContain(SECRET);
    for (const role of ["textbox", "cell", "button"]) {
      const found = await engine.find({
        browserId: "b",
        page: page(),
        query: { role, name: null, exact: false, pattern: null, limit: 10 },
      });
      expect(JSON.stringify(found)).not.toContain(SECRET);
    }
  });

  it.each([
    'type="password"',
    'autocomplete="one-time-code"',
    'autocomplete="section-pay cc-number"',
    'autocomplete="current-password"',
    'autocomplete="new-password"',
  ])("never shows a value of a sensitive field, even the agent's own: %s", async (attribute) => {
    render(`<input aria-label="Field" ${attribute}>`);
    await write("textbox", "424242", true);
    expect(await snapshot()).toContain('- textbox "Field" [filled=true');
    expect(await snapshot()).not.toContain("424242");
  });

  it("keeps an empty field and a button's caption as they were", async () => {
    render('<input aria-label="Empty"><input type="submit" value="Send">');
    const text = await snapshot();
    expect(text).toMatch(/- textbox "Empty" \[ref=@e\d+\]/);
    expect(text).toMatch(/- button "Send" \[ref=@e\d+\]/);
  });

  it("a field without a name keeps its ref while it is typed into", async () => {
    render("<input>");
    const ref = await refOf("textbox");
    (document.querySelector("input") as HTMLInputElement).value = "typed";
    const filled = await engine.fill({ browserId: "b", page: page(), ref, value: "x" });
    expect(filled).toEqual({ ok: true });
  });

  const COUNTRIES = `<select aria-label="Country">
    <option value="">Choose</option><option value="KR"> South
    Korea </option><option value="US">United States</option>
    <option value="a">Georgia</option><option value="b">georgia</option>
    <option value="XX" disabled>Nowhere</option></select>`;
  const chosen = () => (document.querySelector("select") as HTMLSelectElement).value;
  async function choose(value: string, valueVisible = true) {
    const ref = await refOf("combobox");
    return engine.select({ browserId: "b", page: page(), ref, value, valueVisible });
  }

  it("selects by exact value first, then by label", async () => {
    render(COUNTRIES);
    expect(await choose("US")).toEqual({ ok: true, value: "US" });
    expect(await choose("  south korea")).toEqual({ ok: true, value: "KR", label: "South Korea" });
    expect(chosen()).toBe("KR");
    expect(await snapshot()).toContain('- combobox "Country" [value="South Korea"');
    expect(await choose("a")).toEqual({ ok: true, value: "a" });
  });

  describe("a choice the page changes afterwards (delta 176)", () => {
    const putBack = {
      "in its change handler": (undo: () => void) => undo(),
      "in a microtask of it": (undo: () => void) => void Promise.resolve().then(undo),
    };
    function renderUndoing(how: keyof typeof putBack, attribute = "", undoTo = "US"): void {
      render(COUNTRIES.replace("<select", `<select ${attribute}`));
      const select = document.querySelector("select") as HTMLSelectElement;
      select.value = "US";
      const undo = () => {
        select.value = undoTo;
      };
      select.addEventListener("change", putBack[how].bind(null, undo));
    }

    it.each(Object.keys(putBack) as Array<keyof typeof putBack>)(
      "says what the field shows when it is put back %s",
      async (how) => {
        renderUndoing(how);
        expect(await choose("KR")).toEqual({
          ok: true,
          value: "KR",
          changedAfterwards: { label: "United States" },
        });
        expect(chosen()).toBe("US");
      },
    );

    it("says when nothing is chosen any more", async () => {
      renderUndoing("in its change handler", "", "no such option");
      expect(await choose("KR")).toMatchObject({ changedAfterwards: { label: "" } });
    });

    it("leaves the label out for a credential tool and in a sensitive field", async () => {
      renderUndoing("in its change handler");
      expect(await choose("KR", false)).toEqual({ ok: true, value: "KR", changedAfterwards: {} });
      renderUndoing("in its change handler", 'autocomplete="cc-type"');
      expect(await choose("KR")).toEqual({ ok: true, value: "KR", changedAfterwards: {} });
    });
  });

  it("refuses an unknown, ambiguous, or disabled option and changes nothing", async () => {
    render(COUNTRIES);
    await choose("US");
    const events: string[] = [];
    for (const type of ["input", "change", "focus"]) {
      document.querySelector("select")?.addEventListener(type, () => events.push(type));
    }
    expect(await choose("Nonsense")).toMatchObject({ reason: "no_match", optionCount: 6 });
    expect(await choose("Georgia")).toMatchObject({
      reason: "ambiguous_label",
      options: [
        { value: "a", label: "Georgia", disabled: false },
        { value: "b", label: "georgia", disabled: false },
      ],
    });
    expect(await choose("XX")).toMatchObject({ reason: "option_disabled" });
    expect(chosen()).toBe("US");
    expect(events).toEqual([]);
    const failure = await choose(SECRET, false);
    expect(JSON.stringify(failure)).not.toContain(SECRET);
  });

  it("lists at most 40 options", async () => {
    const options = Array.from({ length: 60 }, (_, i) => `<option value="${i}">Row ${i}</option>`);
    render(`<select aria-label="Row">${options.join("")}</select>`);
    const failure = await choose("Nope");
    if (failure.ok || !("optionCount" in failure)) throw new Error("expected a select failure");
    expect(failure.options).toHaveLength(40);
    expect(failure.optionCount).toBe(60);
  });

  it("refuses a disabled select and an element that is no select", async () => {
    render(COUNTRIES);
    const ref = await refOf("combobox");
    (document.querySelector("select") as HTMLSelectElement).matches = (selector: string) =>
      selector === ":disabled";
    expect(await engine.select({ browserId: "b", page: page(), ref, value: "US" })).toMatchObject({
      reason: "select_disabled",
    });
    render('<input role="combobox" aria-label="City" >');
    expect(await choose("Seoul")).toMatchObject({ reason: "not_a_select" });
  });

  it("selects inside a same-origin iframe", async () => {
    render("<iframe></iframe>");
    const inner = (document.querySelector("iframe") as HTMLIFrameElement).contentDocument;
    if (!inner) throw new Error("no frame document");
    inner.body.innerHTML = '<select aria-label="City"><option value="1">Seoul</option></select>';
    const rect = document.body.getBoundingClientRect;
    const frameWindow = inner.defaultView as unknown as { Element: typeof Element };
    frameWindow.Element.prototype.getBoundingClientRect = rect;
    frameWindow.Element.prototype.scrollIntoView = () => {};
    for (const node of [inner.documentElement, inner.body, ...inner.body.querySelectorAll("*")]) {
      (node as HTMLElement).style.opacity = "1";
    }
    expect(await choose("seoul")).toEqual({ ok: true, value: "1", label: "Seoul" });
  });

  it("a select in its label keeps its name and ref after a credential tool chose", async () => {
    render(
      COUNTRIES.replace(' aria-label="Country"', "").replace("<select", "<label>Country <select"),
    );
    const ref = await refOf("combobox");
    const pick = (value: string) =>
      engine.select({ browserId: "b", page: page(), ref, value, valueVisible: false });
    expect(await pick("KR")).toEqual({ ok: true, value: "KR" });
    expect(await pick("US")).toEqual({ ok: true, value: "US" });
  });

  it("does not show a choice a credential tool made", async () => {
    render(COUNTRIES);
    await choose("KR", false);
    expect(await snapshot()).toMatch(/- combobox "Country" \[filled=true [^\]]*\]/);
  });
});

describe("what a person sees and can press (delta 190)", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalScroll = Element.prototype.scrollIntoView;
  let engine: BrowserSnapshotEngine;

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }) as DOMRect;
    Element.prototype.scrollIntoView = () => undefined;
    engine = new BrowserSnapshotEngine();
    forgetPage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Element.prototype.getBoundingClientRect = originalRect;
    Element.prototype.scrollIntoView = originalScroll;
    forgetPage();
  });

  /** What a new document has: no body content and none of the scripts' state on the window. */
  function forgetPage(): void {
    document.body.innerHTML = "";
    for (const key of [
      "paseo.browser-automation",
      "paseo.browser-automation.insertions",
      "paseo.browser-automation.field-writes",
    ]) {
      delete (window as unknown as Record<symbol, unknown>)[Symbol.for(key)];
    }
  }

  function render(html: string): void {
    document.head.innerHTML = `<title>Fixture</title><style>${INLINE_STYLE}</style>`;
    document.body.innerHTML = html;
  }

  async function snapshot(scopeRef?: string) {
    const target = { browserId: "b", page: page(), ...(scopeRef ? { scopeRef } : {}) };
    const result = await engine.snapshotScoped(target);
    return "ok" in result ? result : result.snapshot;
  }

  async function find(name: string) {
    const query = { role: null, name, exact: false, pattern: null, limit: 10 };
    return (await engine.find({ browserId: "b", page: page(), query })).matches;
  }

  const refIn = (text: unknown, name: string) =>
    new RegExp(`"${name}"[^\\n]*ref=(@e\\d+)`).exec(String(text))?.[1] ?? "";

  function elementOf(ref: string): Element | null {
    const target = engine.resolveRefTarget({ browserId: "b", ref, page: page() });
    return "ok" in target ? null : ((0, eval)(target.elementExpression) as Element | null);
  }

  it("walks on to a visible element inside a hidden one (A1)", async () => {
    render(
      '<div style="visibility:hidden">Hidden text<img alt="x"><div role="dialog" aria-label="Fluent" style="visibility:visible"><button>Go</button></div><button>Hidden button</button></div><div style="display:none"><button style="visibility:visible">Never</button></div>',
    );
    const text = await snapshot();
    expect(text).toMatch(
      /^- document "Fixture"\n {2}- dialog "Fluent"\n {4}- button "Go" \[ref=@e1\]$/,
    );
    expect(await find("go")).toHaveLength(1);
    expect(await find("hidden")).toHaveLength(0);
  });

  it("names a button or link by its picture, once (A6)", async () => {
    render(
      '<button><img alt="Basket"></button><a href="/tee"><img alt="Heavy Tee"><span>Heavy Tee</span></a><a href="/s"><img alt="Sale"> 30%</a><div tabindex="0" data-href="/c"><img alt="A long description of the picture on this card, which nobody needs twice">Winter card</div><input type="image" alt="Search"><button><img alt=""></button>',
    );
    const text = await snapshot();
    expect(text).toContain('- button "Basket" [ref=');
    expect(text).toContain('- link "Heavy Tee" [ref=');
    expect(text).toContain('- link "Sale 30%" [ref=');
    expect(text).toContain('- button "Search" [ref=');
    expect(text).toContain('- generic "Winter card" [ref=');
  });

  it("reads a layout table as its text (A6)", async () => {
    render(
      '<table role="presentation"><tbody><tr><td>Laid out</td></tr></tbody></table><table><tbody><tr><td>Data</td></tr></tbody></table>',
    );
    const text = String(await snapshot());
    expect(text).toContain('\n  - text: "Laid out"');
    expect(text.match(/- cell/g)).toHaveLength(1);
  });

  it("leaves out the closed part of details and skipped content (A7)", async () => {
    render(
      '<details><summary>More</summary>Loose<button>Closed</button></details><details open><summary>Less</summary><button>Opened</button></details><div id="cv"><button>Skipped</button></div>',
    );
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
      element.id === "cv"
        ? new Proxy(computed(element), {
            get: (style, key) => (key === "contentVisibility" ? "hidden" : Reflect.get(style, key)),
          })
        : computed(element),
    );
    const text = await snapshot();
    expect(text).toContain('- button "More"');
    expect(text).toContain('- button "Opened"');
    expect(text).not.toMatch(/Loose|Closed|Skipped/);
    expect(await find("closed")).toHaveLength(0);
  });

  it("keeps a control in the first legend of a disabled fieldset enabled (A13)", async () => {
    render(
      '<fieldset disabled><legend><button>Toggle</button></legend><button>Send</button></fieldset><x-button role="button" disabled>Custom</x-button>',
    );
    const text = await snapshot();
    expect(text).toMatch(/- button "Toggle" \[ref=/);
    expect(text).toContain('- button "Send" [disabled=true]');
    expect(text).toContain('- button "Custom" [disabled=true]');
  });

  it("never gives a number of one document to an element of the next (A14)", async () => {
    render("<button>Cancel A</button><button>Other A</button>");
    const old = refIn(await snapshot(), "Cancel A");
    expect(old).toBe("@e1");

    forgetPage();
    render("<button>Pay B</button>");
    expect(elementOf(old)).toBeNull();
    const [found] = await find("Pay B");
    expect(found?.ref).toBe("@e3");
    expect(elementOf(old)).toBeNull();
    expect(elementOf("@e3")).toBe(document.querySelector("button"));

    // A navigation command drops the tab's refs, not its count.
    engine.clearBrowser("b");
    forgetPage();
    render("<button>Third C</button>");
    expect(await snapshot()).toContain('- button "Third C" [ref=@e4]');
    expect(elementOf(old)).toBeNull();
    expect(elementOf("@e3")).toBeNull();
  });

  it("starts a scoped snapshot at its element and keeps every other ref (A15)", async () => {
    const rows = Array.from({ length: 1600 }, (_, index) => `<p>row ${index}</p>`).join("");
    render(
      `<button>First</button>${rows}<table><tbody><tr aria-selected="false" tabindex="0"><td>Late <button>Buy</button></td></tr></tbody></table>`,
    );
    const first = refIn(await snapshot(), "First");
    const row = (
      await engine.find({
        browserId: "b",
        page: page(),
        query: { role: "row", name: null, exact: false, pattern: null, limit: 1 },
      })
    ).matches[0]?.ref;
    expect(await snapshot(row)).toMatch(
      /^- row "Late Buy" \[selected=false ref=@e2\]\n {2}- cell\n {4}- text: "Late"\n {4}- button "Buy" \[ref=@e3\]$/,
    );
    for (const ref of [first, row ?? "", "@e3"]) expect(elementOf(ref)).not.toBeNull();

    expect(await snapshot("@e99")).toEqual({ ok: false, reason: "stale_ref" });
    (document.querySelector("table") as HTMLElement).style.display = "none";
    expect(await snapshot(row)).toEqual({ ok: false, reason: "stale_ref" });
    expect(elementOf(first)).not.toBeNull();
  });

  it("keeps the refs when a snapshot fails half way (A15)", async () => {
    render("<button>Save</button>");
    const ref = refIn(await snapshot(), "Save");
    const failing = document.createElement("p");
    failing.getBoundingClientRect = () => {
      throw new Error("page broke");
    };
    document.body.prepend(failing);
    await expect(snapshot()).rejects.toThrow("page broke");
    expect(elementOf(ref)).toBe(document.querySelector("button"));
  });

  it("says what a cut snapshot read, and the iframes it did not (A16)", async () => {
    const rows = Array.from({ length: 1600 }, (_, index) => `<p>row ${index}</p>`).join("");
    render(`<button>First</button>${rows}<iframe title="Card form"></iframe>`);
    const note = String(await snapshot())
      .split("\n")
      .at(-1);
    expect(note).toMatch(
      /^- text: "Snapshot truncated\. It read 1,500 nodes of about 1,60\d elements and gave 1 refs\. browser_find with a role or name searches the whole page and gives refs; .* Iframes not read: Card form\."$/,
    );
  });

  it("sees a dialog whose own element is hidden and whose surface is not (A1)", async () => {
    render('<button id="go">Go</button>');
    const open = () => {
      const shell = document.createElement("div");
      shell.setAttribute("role", "dialog");
      shell.setAttribute("aria-label", "Shell");
      shell.setAttribute("style", "visibility:hidden");
      shell.innerHTML = '<div style="visibility:visible">Surface</div>';
      document.body.append(shell);
    };
    document.getElementById("go")?.addEventListener("click", open);
    const expression = "document.getElementById('go')";
    const observed = await observeInputEffect({
      page: page(),
      elementExpression: expression,
      signals: {},
      windowMs: 50,
      dispatch: () => dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 }),
    });
    expect(observed.effect).toMatchObject({ kind: "overlay", role: "dialog", name: "Shell" });

    render(
      '<button id="go">Go</button><div role="menu" id="menu" style="visibility:hidden"><p style="visibility:hidden">Item</p></div>',
    );
    const show = () => {
      (document.querySelector("#menu p") as HTMLElement).style.visibility = "visible";
    };
    document.getElementById("go")?.addEventListener("click", show);
    const shown = await observeInputEffect({
      page: page(),
      elementExpression: expression,
      signals: {},
      windowMs: 50,
      dispatch: () => dispatchFocusIsolatedClick(page(), expression, { x: 5, y: 5 }),
    });
    expect(shown.effect).toMatchObject({ kind: "overlay", role: "menu" });
  });

  describe("a fill says what the field did with the text", () => {
    async function fill(html: string, value: string, valueVisible = true) {
      render(html);
      const ref = /ref=(@e\d+)/.exec(String(await snapshot()))?.[1] ?? "";
      return engine.fill({ browserId: "b", page: page(), ref, value, valueVisible });
    }
    const field = () => document.querySelector("input, textarea, select") as HTMLInputElement;

    it("refuses a read-only field and a text over maxlength, and leaves them alone", async () => {
      expect(await fill('<input readonly value="keep">', "x")).toEqual({
        ok: false,
        reason: "read_only",
      });
      expect(field().value).toBe("keep");
      expect(await fill('<input maxlength="5">', "1234567")).toEqual({
        ok: false,
        reason: "too_long",
        limit: 5,
      });
      expect(field().value).toBe("");
      expect(await fill('<input maxlength="5">', "12345")).toEqual({ ok: true });
    });

    it.each([
      ['<input type="number">', "abc", ""],
      ['<input type="date">', "28/12/2026", ""],
      ['<input type="range" max="100">', "500", "100"],
      ['<input type="color">', "#zzz", "#000000"],
      ['<input oninput="this.value=this.value.slice(0, 3)">', "abcdef", "abc"],
    ])("%s rejects %s and holds %j", async (html, value, holds) => {
      expect(await fill(html, value)).toEqual({ ok: false, reason: "rejected", holds });
    });

    it.each([
      ["<input oninput=\"this.value='010-1234-5678'\">", "01012345678", "010-1234-5678"],
      ['<input oninput="this.value=this.value.toUpperCase()">', "save10", "SAVE10"],
      ['<input type="color">', "#FF8800", "#ff8800"],
    ])("%s only formats %s", async (html, value, holds) => {
      expect(await fill(html, value)).toEqual({ ok: true, holds });
    });

    it("reads the field after a microtask, where frameworks put a value back", async () => {
      render("<input>");
      const ref = /ref=(@e\d+)/.exec(String(await snapshot()))?.[1] ?? "";
      const undo = () => {
        field().value = "";
      };
      field().addEventListener("input", queueMicrotask.bind(null, undo));
      expect(
        await engine.fill({ browserId: "b", page: page(), ref, value: "x", valueVisible: true }),
      ).toEqual({ ok: false, reason: "rejected", holds: "" });
    });

    it("never says what a snapshot would hide", async () => {
      const putsBack = `<input value="sk-live-1" oninput="this.value='sk-live-1'">`;
      expect(await fill(putsBack, "hello")).toEqual({ ok: false, reason: "rejected" });
      const cuts = 'oninput="this.value=this.value.slice(0, 3)"';
      expect(await fill(`<input type="password" ${cuts}>`, "abcdef")).toEqual({
        ok: false,
        reason: "rejected",
      });
      expect(await fill(`<input ${cuts}>`, "abcdef", false)).toEqual({
        ok: false,
        reason: "rejected",
      });
    });

    it("touches nothing that is no text field", async () => {
      expect(await fill("<button>Send</button>", "x")).toEqual({ ok: false, reason: "rejected" });
      expect(document.querySelector("button")?.textContent).toBe("Send");
      expect(await fill('<input type="checkbox">', "true")).toMatchObject({ reason: "rejected" });
      expect(await fill("<select><option>KR</option></select>", "JP")).toMatchObject({
        reason: "rejected",
      });
      expect(field().value).toBe("KR");
    });
  });
});

describe("a document without a body (delta 175)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    if (!document.documentElement) document.append(document.createElement("html"));
    if (!document.body) document.documentElement.append(document.createElement("body"));
  });

  const query: AriaFindQuery = {
    role: "button",
    name: null,
    exact: false,
    pattern: null,
    limit: 10,
  };

  it("snapshot and find wait for the body, then read it", async () => {
    document.documentElement.remove();
    setTimeout(() => {
      const root = document.createElement("html");
      root.innerHTML = "<body>Ready</body>";
      document.append(root);
    }, 120);
    const result = await new BrowserSnapshotEngine().snapshot({ browserId: "b", page: page() });
    expect(result.snapshot).not.toContain("no content yet");
    expect(document.body).not.toBeNull();
  });

  it("answers with a note, never a throw, when no body comes", async () => {
    document.documentElement.remove();
    const engine = new BrowserSnapshotEngine();
    const result = await engine.snapshot({ browserId: "b", page: page() });
    expect(result.snapshot).toContain("The page has no content yet");
    expect(result.stats.refCount).toBe(0);
    expect(await engine.find({ browserId: "b", page: page(), query })).toEqual({
      matches: [],
      total: 0,
    });
  });
});
