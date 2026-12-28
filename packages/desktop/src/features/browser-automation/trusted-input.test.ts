import { describe, expect, test } from "vitest";
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";
import {
  dispatchTrustedKey,
  isActivationKey,
  planCdpKeySteps,
  readKeyName,
} from "./trusted-input.js";

describe("trusted browser input", () => {
  test.each([
    ["a", "a", ["keyDown", "char", "keyUp"]],
    ["Z", "Z", ["keyDown", "char", "keyUp"]],
    ["ArrowDown", "Down", ["keyDown", "keyUp"]],
  ])(
    "sends %s as Electron key code %s with unhandled redispatch disabled",
    (key, keyCode, types) => {
      const events: IsolatedKeyboardInputEvent[] = [];

      dispatchTrustedKey((event) => {
        events.push(event);
      }, key);

      expect(events).toEqual(
        types.map((type) => ({
          type,
          keyCode,
          skipIfUnhandled: true,
        })),
      );
    },
  );

  test("inserts a named Space keypress", () => {
    const events: IsolatedKeyboardInputEvent[] = [];

    dispatchTrustedKey((event) => {
      events.push(event);
    }, "Space");

    expect(events).toEqual([
      { type: "keyDown", keyCode: "Space", skipIfUnhandled: true },
      { type: "char", keyCode: " ", skipIfUnhandled: true },
      { type: "keyUp", keyCode: "Space", skipIfUnhandled: true },
    ]);
  });

  // Daseo delta 182: the character is what submits a form, presses a button, or breaks a line, and
  // exactly one is sent. Control, Alt, and Meta make a shortcut of the key, which types nothing.
  test.each([
    ["Enter", "Enter", ["keyDown", "char", "keyUp"], undefined],
    ["Return", "Enter", ["keyDown", "char", "keyUp"], undefined],
    ["NumpadEnter", "Enter", ["keyDown", "char", "keyUp"], ["iskeypad"]],
    ["Shift+Enter", "Enter", ["keyDown", "char", "keyUp"], ["shift"]],
    ["Control+Enter", "Enter", ["keyDown", "keyUp"], ["control"]],
    ["Cmd+Shift+Enter", "Enter", ["keyDown", "keyUp"], ["meta", "shift"]],
    ["Shift+Tab", "Tab", ["keyDown", "keyUp"], ["shift"]],
    ["Tab", "Tab", ["keyDown", "keyUp"], undefined],
  ])("sends %s as a person's key", (key, keyCode, types, modifiers) => {
    const events: IsolatedKeyboardInputEvent[] = [];

    dispatchTrustedKey((event) => {
      events.push(event);
    }, key);

    expect(events).toEqual(
      types.map((type) => ({
        type,
        keyCode,
        skipIfUnhandled: true,
        ...(modifiers ? { modifiers } : {}),
      })),
    );
  });

  test("plans Enter variants for a frame like for the tab (delta 182)", () => {
    const down = (key: string) => planCdpKeySteps(key)?.[0]?.params;
    expect(down("NumpadEnter")).toMatchObject({
      type: "keyDown",
      key: "Enter",
      code: "NumpadEnter",
      windowsVirtualKeyCode: 13,
      text: "\r",
      isKeypad: true,
      location: 3,
    });
    expect(down("Shift+Enter")).toMatchObject({ type: "keyDown", text: "\r", modifiers: 8 });
    expect(down("Shift+a")).toMatchObject({ key: "A", code: "KeyA", text: "A", modifiers: 8 });
    expect(down("Control+Enter")).toMatchObject({ type: "rawKeyDown", modifiers: 2 });
    expect(down("Control+Enter")).not.toHaveProperty("text");
  });

  test("only an unmodified Enter or Space presses the focused control (delta 182)", () => {
    expect(["Enter", "Return", "NumpadEnter", "Space", " "].every(isActivationKey)).toBe(true);
    expect(["Control+Enter", "Tab", "a", "+"].some(isActivationKey)).toBe(false);
  });

  // Daseo delta 110: keys for an out-of-process frame, as Input.dispatchKeyEvent.
  test.each([
    ["4", { type: "keyDown", key: "4", code: "Digit4", windowsVirtualKeyCode: 52, text: "4" }],
    ["b", { type: "keyDown", key: "b", code: "KeyB", windowsVirtualKeyCode: 66, text: "b" }],
    [
      "Enter",
      { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
    ],
    ["Tab", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }],
    [
      "Down",
      { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
    ],
    ["F5", { type: "rawKeyDown", key: "F5", code: "F5", windowsVirtualKeyCode: 116 }],
  ])("plans %s for a frame's DevTools target", (key, down) => {
    const steps = planCdpKeySteps(key);
    expect(steps?.map((step) => step.command)).toEqual([
      "Input.dispatchKeyEvent",
      "Input.dispatchKeyEvent",
    ]);
    expect(steps?.[0]?.params).toMatchObject(down);
    expect(steps?.[1]?.params).toMatchObject({ type: "keyUp", key: down.key, code: down.code });
    expect(steps?.[1]?.params).not.toHaveProperty("text");
  });

  test("has no plan for a key name it does not know", () => {
    expect(planCdpKeySteps("Hyper+A")).toBeNull();
  });

  test.each([
    ["esc", { kind: "key", name: "Esc" }],
    ["cmd+a", { kind: "key", name: "Meta+a" }],
    ["Shift+arrowdown", { kind: "key", name: "Shift+ArrowDown" }],
    ["Control++", { kind: "key", name: "Control++" }],
    ["+", { kind: "key", name: "+" }],
    ["ㅁ", { kind: "text", text: "ㅁ" }],
    ["👨‍👩‍👧", { kind: "text", text: "👨‍👩‍👧" }],
    ["Foo", { kind: "unknown" }],
    ["Hyper+A", { kind: "unknown" }],
    ["Control+ㅁ", { kind: "unknown" }],
  ])("reads the key name %s (delta 190)", (name, read) => {
    expect(readKeyName(name)).toEqual(read);
  });
});
