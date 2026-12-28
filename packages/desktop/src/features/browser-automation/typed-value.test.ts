import { JSDOM } from "jsdom";
import { describe, expect, test } from "vitest";
import {
  armTypedValueScript,
  characterWithoutKey,
  FOCUS_WITHOUT_TEXT_SCRIPT,
  readEditorScript,
  readTypedOutcome,
  takesTextScript,
} from "./typed-value.js";

function page(body: string) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: "outside-only" });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  const executeJavaScript = async (code: string) => window.eval(code) as unknown;
  const box = window.document.querySelector<HTMLInputElement>("#box")!;
  const arm = () => executeJavaScript(armTypedValueScript("document.querySelector('#box')"));
  const takesText = () => executeJavaScript(takesTextScript("document.querySelector('#box')"));
  return {
    document: window.document,
    box,
    arm,
    takesText,
    read: () => readTypedOutcome({ executeJavaScript }, { waitMs: 200, settled: true }),
  };
}

describe("what an editor made of a fill (delta 190)", () => {
  async function outcome(holds: string, text: string, before = "old text"): Promise<unknown> {
    const dom = new JSDOM(`<div id="ed"></div>`, { runScripts: "outside-only" });
    // jsdom has no layout, so no innerText.
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", {
      get(this: HTMLElement) {
        return this.textContent;
      },
    });
    dom.window.document.querySelector("#ed")!.textContent = holds;
    const script = readEditorScript("document.querySelector('#ed')", { text, before, waitMs: 20 });
    return ((await dom.window.eval(script)) as { took: boolean }).took;
  }

  test.each([
    ["the same text, spaced its own way", "첫 줄  둘째 줄", "첫 줄\n둘째 줄", true],
    ["the text beside a placeholder", "Write here… hello", "hello", true],
    ["its old text", "old text", "new", false],
    ["the text added to its old text", "old textnew", "new", false],
    ["nothing after an emptying fill", "", "", true],
    ["a picture in place of an emoji", "[img]", "👍", true],
  ])("%s", async (_label, holds, text, took) => {
    expect(await outcome(holds, text)).toBe(took);
  });
});

describe("text without a ref (delta 190)", () => {
  const focusIn = (body: string, focus: string) => {
    const { window } = new JSDOM(`<body>${body}</body>`, { runScripts: "outside-only" });
    window.eval(focus);
    return window.eval(FOCUS_WITHOUT_TEXT_SCRIPT) as unknown;
  };
  const byId = "document.getElementById('box').focus()";

  test.each([
    ["a text field", "<input id=box>", byId, null],
    ["a textarea", "<textarea id=box></textarea>", byId, null],
    ["a button", "<div id=box tabindex=0 role=button>Go  on</div>", byId, 'button "Go on"'],
    ["a checkbox", "<input id=box type=checkbox aria-label=Agree>", byId, 'checkbox "Agree"'],
    ["a date box", "<input id=box type=date>", byId, { dateType: "date" }],
    ["nothing", "<textarea>one</textarea>", "", ""],
    [
      "a field in a shadow root",
      "<x-field id=host></x-field>",
      "(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' }); root.innerHTML = '<input>'; root.firstChild.focus(); })()",
      null,
    ],
    [
      "a button in a frame",
      "<iframe id=frame></iframe>",
      "(() => { const frame = document.getElementById('frame'); frame.contentDocument.body.innerHTML = '<button>In</button>'; frame.focus(); frame.contentDocument.querySelector('button').focus(); })()",
      'button "In"',
    ],
  ])("%s", (_label, body, focus, expected) => {
    expect(focusIn(body, focus)).toEqual(expected);
  });

  test.each([
    ["select", "<select id=box></select>", false],
    ["date box", "<input id=box type=date>", "date"],
    ["text field", "<input id=box>", true],
  ])("with a ref, a %s says what it takes", async (_label, body, expected) => {
    expect(await page(body).takesText()).toBe(expected);
  });

  test("names the first character no key types", () => {
    expect(characterWithoutKey("Ab 1!\n")).toBeNull();
    expect(characterWithoutKey("a한b")).toBe("한");
    expect(characterWithoutKey("👍")).toBe("👍");
  });
});

describe("typed value", () => {
  test("a box that kept its old value refused the text", async () => {
    const { arm, read } = page('<input id="box" value="2026-01-01">');
    expect(await arm()).toBe(true);
    expect(await read()).toBe("refused");
    // Read once; without a watch nothing is claimed.
    expect(await read()).toBe("taken");
  });

  test("text the page shows late is taken, whole", async () => {
    const { box, arm, read } = page('<input id="box">');
    await arm();
    for (const [index, value] of ["1", "12", "123"].entries()) {
      setTimeout(() => (box.value = value), 20 + index * 15);
    }
    expect(await read()).toBe("taken");
    expect(box.value).toBe("123");
  });

  test("a formatted value, text moved on to other boxes, and a chip all count as taken", async () => {
    const formatted = page('<input id="box">');
    await formatted.arm();
    formatted.box.value = "010-12";
    expect(await formatted.read()).toBe("taken");

    const spread = page('<input id="box" value="1"><input id="next">');
    await spread.arm();
    spread.document.querySelector<HTMLInputElement>("#next")!.value = "2";
    expect(await spread.read()).toBe("taken");

    const chips = page('<ul></ul><input id="box">');
    await chips.arm();
    chips.document.querySelector("ul")!.append("tag");
    expect(await chips.read()).toBe("taken");
  });

  test.each([
    '<input id="box" type="date">',
    '<div id="box" contenteditable></div>',
    '<textarea id="box" style="opacity:0"></textarea>',
  ])("does not judge %s", async (body) => {
    expect(await page(body).arm()).toBe(false);
  });

  test("a focusable box that is no text input gets keys", async () => {
    expect(await page('<div id="box" tabindex="0"></div>').takesText()).toBe(false);
    expect(await page('<input id="box">').takesText()).toBe(true);
    expect(await page('<div id="box"></div>').takesText()).toBe(true);
  });
});
