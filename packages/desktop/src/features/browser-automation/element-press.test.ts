import { describe, expect, test } from "vitest";
import type { ActionableTarget } from "./actionability.js";
import {
  clickElement,
  describePageMadeClick,
  dragWithRealMouse,
  readyForPress,
} from "./element-press.js";
import type { PressOutcome } from "./press-guard.js";
import type { TabContents } from "./service.js";
import type { BrowserRefTarget } from "./snapshot-engine.js";
import type { CdpInputStep } from "./trusted-input.js";

function target(over: Partial<ActionableTarget> = {}): ActionableTarget {
  return {
    point: { x: 100, y: 50 },
    framePoint: { x: 10, y: 5 },
    rect: { x: 0, y: 0, width: 20, height: 10 },
    ...over,
  };
}

/** A tab whose elements are found where `found` says, call after call (the last one repeats). */
function fakeTab(input: { found?: unknown[]; outcome?: PressOutcome; quietAfterMs?: number }) {
  const log: string[] = [];
  const pressed: Array<{ steps: CdpInputStep[]; frameId: number | undefined }> = [];
  const found = [...(input.found ?? [target()])];
  const contents = {
    executeJavaScript: async (code: string) => {
      if (code.includes("__PASEO_FOCUS_ISOLATED_CLICK__")) {
        log.push("page-made");
        return { ok: true };
      }
      log.push(/const scroll = "(\w+)"/.exec(code)?.[1] ?? "look");
      const next = found.length > 1 ? found.shift() : found[0];
      return next ? { ok: true, target: next } : { ok: false, reason: "timeout", detail: "moving" };
    },
    realPress: {
      waitForQuiet: async () => {
        log.push("wait");
        await new Promise((resolve) => setTimeout(resolve, input.quietAfterMs ?? 0));
        return true;
      },
      run: async (steps: CdpInputStep[], frameId?: number) => {
        log.push("real");
        pressed.push({ steps, frameId });
        return input.outcome ?? { pressed: true };
      },
    },
  } as unknown as TabContents;
  const refTarget = {
    page: contents,
    elementExpression: "element",
    frame: null,
  } as unknown as BrowserRefTarget;
  return { contents, refTarget, log, pressed };
}

const types = (steps: CdpInputStep[] | undefined) => steps?.map((step) => step.params.type);

describe("clickElement", () => {
  test("presses for real at the tab's point", async () => {
    const tab = fakeTab({});
    await expect(clickElement({ ...tab, target: target(), options: {} })).resolves.toEqual({
      dispatched: true,
      pageMade: null,
    });
    expect(tab.log).toEqual(["real"]);
    expect(types(tab.pressed[0]?.steps)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(tab.pressed[0]?.steps[1]?.params).toMatchObject({ x: 100, y: 50, button: "left" });
  });

  test("goes into another process's frame in that frame's coordinates", async () => {
    const tab = fakeTab({});
    const inFrame = target({ pressFrame: { frameId: 9, point: { x: 33, y: 44 } } });
    await clickElement({ ...tab, target: inFrame, options: { doubleClick: true } });
    expect(tab.pressed[0]?.frameId).toBe(9);
    expect(tab.pressed[0]?.steps.map((step) => [step.params.x, step.params.clickCount])).toEqual([
      [33, undefined],
      [33, 1],
      [33, 1],
      [33, 2],
      [33, 2],
    ]);
  });

  test.each(["clipped", "select"] as const)("never presses for real on %s", async (pressMiss) => {
    const tab = fakeTab({});
    await expect(
      clickElement({ ...tab, target: target({ pressMiss }), options: {} }),
    ).resolves.toEqual({ dispatched: true, pageMade: pressMiss });
    expect(tab.log).toEqual(["page-made"]);
  });

  test("falls back to one page-made click when the person got busy", async () => {
    const tab = fakeTab({ outcome: { pressed: false, reason: "composing" } });
    await expect(clickElement({ ...tab, target: target(), options: {} })).resolves.toEqual({
      dispatched: true,
      pageMade: "composing",
    });
    expect(tab.log).toEqual(["real", "page-made"]);
  });
});

describe("readyForPress", () => {
  test("looks again when the wait took time, not when the moment was free", async () => {
    const free = fakeTab({});
    await readyForPress(free);
    expect(free.log).toEqual(["center", "wait"]);

    const moved = target({ point: { x: 300, y: 300 } });
    const busy = fakeTab({ found: [target(), moved], quietAfterMs: 80 });
    await expect(readyForPress(busy)).resolves.toEqual({ ok: true, target: moved });
    expect(busy.log).toEqual(["center", "wait", "center"]);
  });

  test("does not wait for an element a real press would miss", async () => {
    const tab = fakeTab({ found: [target({ pressMiss: "clipped" })] });
    await readyForPress(tab);
    expect(tab.log).toEqual(["center"]);
  });
});

describe("dragWithRealMouse", () => {
  test("reads the source again after the target was scrolled in", async () => {
    const moved = target({ point: { x: 100, y: 20 } });
    const end = target({ point: { x: 200, y: 80 } });
    const tab = fakeTab({ found: [target(), end, moved] });
    await expect(
      dragWithRealMouse({ contents: tab.contents, source: tab.refTarget, target: tab.refTarget }),
    ).resolves.toEqual({ source: moved, target: end });
    expect(tab.log).toEqual(["wait", "nearest", "nearest", "none", "real"]);
    expect(
      tab.pressed[0]?.steps.map((step) => [step.params.type, step.params.x, step.params.y]),
    ).toEqual([
      ["mouseMoved", 100, 20],
      ["mousePressed", 100, 20],
      ["mouseMoved", 150, 50],
      ["mouseMoved", 200, 80],
      ["mouseReleased", 200, 80],
    ]);
  });

  test.each([
    ["the browser's own drag and drop", [target({ dragsNatively: true })]],
    ["ends that are not on screen together", [target(), target(), null]],
    [
      "ends in different frames",
      [target(), target({ pressFrame: { frameId: 1, point: { x: 1, y: 1 } } }), target()],
    ],
  ])("leaves %s to the page-made drag", async (_label, found) => {
    const tab = fakeTab({ found });
    await expect(
      dragWithRealMouse({ contents: tab.contents, source: tab.refTarget, target: tab.refTarget }),
    ).resolves.toBeNull();
    expect(tab.log).not.toContain("real");
  });
});

describe("describePageMadeClick", () => {
  test("says it when the person was the reason, or when nothing came of the click", () => {
    expect(describePageMadeClick(null, { kind: "none" })).toBeNull();
    expect(describePageMadeClick("clipped", { kind: "text" })).toBeNull();
    expect(describePageMadeClick("clipped", { kind: "none" })).toBe(
      "page-made click because a real click there would not reach the element itself; a control that takes only real input ignores it",
    );
    expect(describePageMadeClick("typing", { kind: "text" })).toBe(
      "page-made click because the owner was typing in the app",
    );
    expect(describePageMadeClick("typing", { kind: "none" })).toBe(
      "page-made click because the owner was typing in the app; a control that takes only real input ignores it, so click again in a moment",
    );
  });
});
