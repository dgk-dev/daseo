// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionabilityResult } from "./actionability.js";
import { waitForActionableRefTarget } from "./actionability.js";
import { clickElement, describePageMadeClick } from "./element-press.js";
import type { TabContents } from "./service.js";
import { BrowserSnapshotEngine, type SnapshotPage } from "./snapshot-engine.js";
import type { CdpInputStep } from "./trusted-input.js";

// Daseo delta 190: what the agent is shown and what its press lands on, from the snapshot line to
// the click event. jsdom has no layout, so an element's box is its data-rect ("left,top,width,height",
// default none) and the topmost element at a point is the last one in the document that holds it.

const STYLE = "* { opacity: 1 } .clear { opacity: 0 }";

function boxOf(element: Element): DOMRect {
  const [left = 0, top = 0, width = 0, height = 0] = (element.getAttribute("data-rect") ?? "")
    .split(",")
    .map(Number);
  const [right, bottom] = [left + width, top + height];
  return { x: left, y: top, left, top, right, bottom, width, height } as DOMRect;
}

function holds(element: Element, x: number, y: number): boolean {
  const pieces = (element.getAttribute("data-lines") ?? element.getAttribute("data-rect") ?? "")
    .split(";")
    .map((line) => line.split(",").map(Number));
  return pieces.some(
    ([left = 0, top = 0, width = 0, height = 0]) =>
      x >= left && x < left + width && y >= top && y < top + height,
  );
}

function elementAt(x: number, y: number): Element {
  const hits = Array.from(document.body.querySelectorAll("[data-rect]")).filter(
    (element) =>
      holds(element, x, y) &&
      !element.closest("[inert]") &&
      getComputedStyle(element).pointerEvents !== "none",
  );
  return hits.at(-1) ?? document.body;
}

/** A tab whose real mouse sends trusted-looking clicks to whatever is at the point. */
function pageUnderTest(options: { real: boolean }) {
  const pressed: string[] = [];
  const page: SnapshotPage = {
    getURL: () => window.location.href,
    executeJavaScript: async (code: string) => (0, eval)(code),
  };
  const contents = {
    ...page,
    ...(options.real
      ? {
          realPress: {
            waitForQuiet: async () => true,
            run: async (steps: CdpInputStep[]) => {
              const release = steps.at(-1)?.params as { x: number; y: number };
              const hit = elementAt(release.x, release.y);
              pressed.push(hit.id || hit.localName);
              (hit as HTMLElement).click();
              return { pressed: true };
            },
          },
        }
      : {}),
  } as unknown as TabContents;
  const engine = new BrowserSnapshotEngine();
  const snapshot = async () => (await engine.snapshot({ browserId: "b", page })).snapshot;
  const refTargetOf = async (name: string) => {
    const text = await snapshot();
    const ref = new RegExp(`"${name}"[^\\n]*ref=(@e\\d+)`).exec(text)?.[1];
    if (!ref) throw new Error(`no ref for ${name} in\n${text}`);
    const target = engine.resolveRefTarget({ browserId: "b", ref, page });
    if ("ok" in target) throw new Error(`stale ${ref}`);
    return target;
  };
  const look = (refTarget: Awaited<ReturnType<typeof refTargetOf>>, timeoutMs = 200) =>
    waitForActionableRefTarget({ tab: contents, refTarget, timeoutMs });
  const press = async (name: string, timeoutMs?: number) => {
    const refTarget = await refTargetOf(name);
    const found: ActionabilityResult = await look(refTarget, timeoutMs);
    if (!found.ok) return found;
    const clicked = await clickElement({ contents, refTarget, target: found.target, options: {} });
    return { ...found, ...clicked };
  };
  return { page, engine, snapshot, refTargetOf, look, press, pressed };
}

function render(html: string): void {
  document.head.innerHTML = `<title>Fixture</title><style>${STYLE}</style>`;
  document.body.innerHTML = html;
}

const checked = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;

const originals = {
  rect: Element.prototype.getBoundingClientRect,
  rects: Element.prototype.getClientRects,
  scroll: Element.prototype.scrollIntoView,
};

beforeEach(() => {
  Element.prototype.getBoundingClientRect = function box(this: Element) {
    return boxOf(this);
  };
  Element.prototype.getClientRects = function boxes(this: Element) {
    const lines = this.getAttribute("data-lines")?.split(";") ?? [
      this.getAttribute("data-rect") ?? "",
    ];
    return lines.map((line) => {
      const piece = document.createElement("i");
      piece.setAttribute("data-rect", line);
      return boxOf(piece);
    }) as unknown as DOMRectList;
  };
  Element.prototype.scrollIntoView = () => undefined;
  document.elementFromPoint = elementAt;
});

afterEach(() => {
  vi.restoreAllMocks();
  Element.prototype.getBoundingClientRect = originals.rect;
  Element.prototype.getClientRects = originals.rects;
  Element.prototype.scrollIntoView = originals.scroll;
  Reflect.deleteProperty(document, "elementFromPoint");
  document.body.innerHTML = "";
});

describe("transparent controls (A2)", () => {
  it("lists a styled checkbox by its label or by what is drawn at its place", async () => {
    render(`
      <input id="a" type="checkbox" class="clear" data-rect="0,0,20,20"><label for="a" data-rect="30,0,60,20">Agree</label>
      <span data-rect="0,40,40,40"><input type="checkbox" aria-label="Switch" class="clear" data-rect="0,40,40,40"><svg data-rect="10,50,20,20"></svg></span>
      <div data-rect="0,100,100,30">Upload<input type="file" aria-label="File" class="clear" data-rect="0,100,100,30"></div>`);
    const text = await pageUnderTest({ real: true }).snapshot();
    expect(text).toMatch(/- checkbox "Agree" \[checked=false ref=/);
    expect(text).toMatch(/- checkbox "Switch" \[checked=false ref=/);
    expect(text).toMatch(/- textbox "File" \[ref=/);
  });

  it("accepts such a control for the press", async () => {
    render(
      '<div data-rect="0,0,40,40"><input id="a" type="checkbox" aria-label="Switch" class="clear" data-rect="0,0,40,40" ><svg style="pointer-events:none" data-rect="10,10,20,20"></svg></div>',
    );
    const tab = pageUnderTest({ real: true });
    await expect(tab.press("Switch")).resolves.toMatchObject({ ok: true, pageMade: null });
    expect(tab.pressed).toEqual(["a"]);
    expect(checked("a")).toBe(true);
  });

  it("leaves a control with nothing to see, and transparent text, unlisted", async () => {
    render(`
      <p data-rect="0,0,200,20">Before</p><input aria-label="Honeypot" class="clear" data-rect="0,30,100,20">
      <input id="s" type="checkbox" class="clear" data-rect="0,60,20,20"><label for="s" data-rect="0,60,1,1">Only for readers</label>
      <div class="clear" data-rect="0,90,100,20">Ghost<button data-rect="0,90,50,20">Ghost button</button></div>`);
    const text = await pageUnderTest({ real: true }).snapshot();
    expect(text).toContain("Before");
    expect(text).not.toMatch(/Honeypot|Ghost|ref=/);
  });

  it("keeps the start of a fade-in listed", async () => {
    render('<button data-rect="0,0,50,20">Add</button>');
    const tab = pageUnderTest({ real: true });
    await tab.snapshot();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<div role="dialog" aria-label="New" style="opacity:0;transition-duration:.4s" data-rect="0,30,90,90">Text</div>',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await tab.snapshot()).toContain('- dialog "New" [appearing=true]');
  });
});

describe("controls pressed through their label (A3, A10)", () => {
  const HIDDEN = `<input id="a" type="checkbox" hidden style="display:none"><label id="l" for="a" data-rect="0,0,80,20">Agree</label>`;

  it("puts a control that is not drawn in its label's place", async () => {
    render(
      `${HIDDEN}<input id="b" type="radio" style="display:none" checked disabled><label for="b" data-rect="0,30,80,20">Card</label><label for="b" data-rect="0,60,80,20">Second label</label>`,
    );
    const tab = pageUnderTest({ real: true });
    const text = await tab.snapshot();
    expect(text).toMatch(/- checkbox "Agree" \[checked=false ref=@e\d+\]/);
    expect(text).toContain('- radio "Card" [checked=true disabled=true]');
    expect(text.match(/- radio/g)).toHaveLength(1);
    const found = await tab.engine.find({
      browserId: "b",
      page: tab.page,
      query: { role: "checkbox", name: "Agree", exact: true, pattern: null, limit: 5 },
    });
    expect(found.matches).toMatchObject([{ ref: expect.stringMatching(/^@e/) }]);
  });

  it.each([true, false])("toggles once through the label (real press: %s)", async (real) => {
    render(HIDDEN);
    const tab = pageUnderTest({ real });
    const clicks: string[] = [];
    document.addEventListener("click", (event) => clicks.push((event.target as Element).id), {
      once: false,
    });
    await expect(tab.press("Agree")).resolves.toMatchObject({
      ok: true,
      via: "label",
      note: "pressed its label",
      dispatched: true,
    });
    expect(checked("a")).toBe(true);
    expect(clicks).toEqual(["l", "a"]);
  });

  it("does not press a link inside the label", async () => {
    render(
      `<label data-rect="0,0,200,20"><input id="a" type="checkbox" style="display:none">I agree to <a id="terms" href="#terms" data-rect="40,0,150,20">the terms</a></label>`,
    );
    const tab = pageUnderTest({ real: true });
    expect(await tab.snapshot()).toMatch(/- link "the terms" \[ref=/);
    await tab.press("I agree to the terms");
    expect(tab.pressed).toEqual(["label"]);
    expect(checked("a")).toBe(true);
  });

  it("resolves the ref to the file input itself, for an upload", async () => {
    render(
      '<label data-rect="0,0,80,20">Attach<input id="f" type="file" style="display:none"></label>',
    );
    const target = await pageUnderTest({ real: true }).refTargetOf("Attach");
    expect((0, eval)(target.elementExpression)).toBe(document.getElementById("f"));
  });

  it("presses the label of a checkbox its own styling covers", async () => {
    render(
      '<div data-rect="0,0,200,24"><input id="a" type="checkbox" data-rect="0,0,20,20"><span data-rect="0,0,24,24"></span><label id="l" for="a" data-rect="30,0,60,20">Agree</label></div>',
    );
    const tab = pageUnderTest({ real: true });
    await expect(tab.press("Agree")).resolves.toMatchObject({ ok: true, via: "label" });
    expect(tab.pressed).toEqual(["l"]);
    expect(checked("a")).toBe(true);
  });
});

describe("elements without a box of their own (A4, A5)", () => {
  it("presses the first thing with a box inside a link that has none", async () => {
    render(
      '<a id="x" href="#x"><span id="in" data-rect="10,10,80,20">Open</span></a><a href="#none">Nothing</a>',
    );
    const tab = pageUnderTest({ real: true });
    const text = await tab.snapshot();
    expect(text).toMatch(/- link "Open" \[ref=/);
    expect(text).not.toContain('- link "Nothing"');
    const pressed = await tab.press("Open");
    expect(pressed).toMatchObject({ ok: true, target: { point: { x: 50, y: 20 } } });
    expect(tab.pressed).toEqual(["in"]);
  });

  it("presses an area inside its shape on the picture", async () => {
    render(`<img usemap="#m" data-rect="100,100,300,200">
      <map name="m"><area id="ring" shape="poly" coords="0,0,200,0,200,200,180,200,180,20,0,20" href="#r" alt="Ring"><area shape="circle" coords="50,100,20" href="#c" alt="Dot"><area alt="No link" coords="0,0,1,1"></map>`);
    const tab = pageUnderTest({ real: false });
    const text = await tab.snapshot();
    expect(text.match(/ref=/g)).toHaveLength(2);
    // The hit test names the area in Chromium.
    document.elementFromPoint = (x, y) =>
      (x - 100 >= 180 || y - 100 <= 20
        ? document.getElementById("ring")
        : document.body) as Element;
    const pressed = await tab.look(await tab.refTargetOf("Ring"));
    if (!pressed.ok) throw new Error(pressed.detail);
    const { x, y } = pressed.target.point;
    expect(x - 100 > 180 || y - 100 < 20).toBe(true);
    document.elementFromPoint = () => document.querySelectorAll("area")[1] as Element;
    await expect(tab.look(await tab.refTargetOf("Dot"))).resolves.toMatchObject({
      target: { point: { x: 150, y: 200 } },
    });
  });
});

describe("inert (A8)", () => {
  const BEHIND = '<main id="m"><button id="x" data-rect="0,0,80,20">Behind</button></main>';

  it("lists an inert control without a ref", async () => {
    render(BEHIND.replace("<main", "<main inert"));
    const text = await pageUnderTest({ real: true }).snapshot();
    expect(text).toContain('- button "Behind" [inert=true]');
    expect(text).not.toContain("ref=");
  });

  it("refuses an old ref and names the reason", async () => {
    render(BEHIND);
    const tab = pageUnderTest({ real: true });
    const target = await tab.refTargetOf("Behind");
    document.getElementById("m")?.setAttribute("inert", "");
    await expect(tab.look(target)).resolves.toEqual({
      ok: false,
      reason: "timeout",
      detail: "inert: a dialog or the page blocks it, so nobody can press it",
    });
  });

  it("counts everything outside the open modal dialog as inert", async () => {
    render(
      `${BEHIND}<dialog open style="display:block" data-rect="0,30,90,90"><button data-rect="0,40,50,20">Front</button></dialog>`,
    );
    // jsdom has no showModal and does not know :modal.
    const all = document.querySelectorAll.bind(document);
    vi.spyOn(document, "querySelectorAll").mockImplementation((selector: string) =>
      all(selector === "dialog:modal" ? "dialog[open]" : selector),
    );
    const text = await pageUnderTest({ real: true }).snapshot();
    expect(text).toContain('- button "Behind" [inert=true]');
    expect(text).toMatch(/- button "Front" \[ref=/);
  });
});

describe("other points of the element (A9)", () => {
  it("presses a line of a wrapped link whose middle is somebody else's", async () => {
    render(
      '<p data-rect="0,0,200,40"><a id="x" href="#x" data-rect="0,0,200,40" data-lines="150,0,50,20;0,20,40,20">Wrapped</a><b data-rect="60,0,80,40">other</b></p>',
    );
    const tab = pageUnderTest({ real: true });
    await expect(tab.press("Wrapped")).resolves.toMatchObject({
      ok: true,
      via: "point",
      target: { point: { x: 175, y: 10 } },
    });
    expect(tab.pressed).toEqual(["x"]);
  });

  it("presses beside a bubble over the middle, and still refuses a covered element", async () => {
    render(
      '<button id="x" data-rect="0,0,400,60">Partly</button><div id="bubble" data-rect="150,0,120,90">Chat</div><button data-rect="0,200,80,20">Whole</button><div data-rect="0,190,100,40">Notice</div>',
    );
    const tab = pageUnderTest({ real: true });
    await expect(tab.press("Partly")).resolves.toMatchObject({ ok: true, via: "point" });
    expect(tab.pressed).toEqual(["x"]);
    await expect(tab.press("Whole")).resolves.toMatchObject({
      ok: false,
      detail: 'covered by <div "Notice">',
    });
  });
});

describe("an element that never stops moving (A11)", () => {
  function keepMoving(id: string): void {
    const element = document.getElementById(id) as HTMLElement;
    let left = 0;
    element.getBoundingClientRect = () => {
      left += 1;
      element.setAttribute("data-rect", `${left % 50},0,80,20`);
      return boxOf(element);
    };
  }

  it("gets page events after the wait, and the result says so", async () => {
    render('<button id="x" data-rect="0,0,80,20">Mover</button>');
    keepMoving("x");
    let clicks = 0;
    document.getElementById("x")?.addEventListener("click", () => (clicks += 1));
    const tab = pageUnderTest({ real: true });
    const result = await tab.press("Mover");
    expect(result).toMatchObject({
      ok: true,
      via: "page-made",
      note: "page-made click because the element never stops moving",
      pageMade: "moving",
    });
    expect([clicks, tab.pressed]).toEqual([1, []]);
    expect(describePageMadeClick("moving", { kind: "text" })).toBeNull();
    // The note gave the reason already.
    expect(describePageMadeClick("moving", { kind: "none" })).toBe(
      "a control that takes only real input ignores a page-made click",
    );
  });

  it("stays refused when something covers it too, or when the pointer has to be there", async () => {
    render(
      '<button id="x" data-rect="0,0,80,20">Mover</button><div data-rect="0,0,300,90">Notice</div>',
    );
    keepMoving("x");
    const tab = pageUnderTest({ real: true });
    await expect(tab.press("Mover")).resolves.toMatchObject({
      ok: false,
      detail: 'moving, and covered by <div "Notice">',
    });
    document.querySelector("div")?.remove();
    await expect(
      waitForActionableRefTarget({
        tab: tab.page,
        refTarget: await tab.refTargetOf("Mover"),
        pointerDelivered: true,
        timeoutMs: 100,
      }),
    ).resolves.toMatchObject({ ok: false, detail: "moving" });
  });
});
