import { JSDOM } from "jsdom";
import { describe, expect, test } from "vitest";
import { armTypedValueScript, readTypedOutcome, takesTextScript } from "./typed-value.js";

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
