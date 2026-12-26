// @vitest-environment jsdom
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditingTextInputHandle } from "./types";

// Vitest resolves `./text-input` to the web leaf first (`.web.tsx`); this file tests the native
// one, which TypeScript resolves without a suffix.
const NATIVE_LEAF_PATH = "./text-input.tsx";
const { EditingTextInput } = (await import(
  /* @vite-ignore */ NATIVE_LEAF_PATH
)) as typeof import("./text-input");

interface MockInstance {
  id: number;
  props: Record<string, unknown>;
  focused: boolean;
  replaceText: ReturnType<typeof vi.fn>;
}

const mock = vi.hoisted(() => ({
  instances: [] as MockInstance[],
  nextId: 0,
}));

vi.mock("@gorhom/bottom-sheet", () => ({ BottomSheetTextInput: () => null }));

vi.mock("@mattermost/react-native-paste-input", async () => {
  const ReactModule = await import("react");
  const { vi: vitest } = await import("vitest");
  return {
    default: ReactModule.forwardRef<unknown, Record<string, unknown>>(
      function MockPasteInput(props, ref) {
        const instanceRef = ReactModule.useRef<MockInstance | null>(null);
        if (!instanceRef.current) {
          mock.nextId += 1;
          instanceRef.current = {
            id: mock.nextId,
            props,
            focused: Boolean(props.autoFocus),
            replaceText: vitest.fn(),
          };
          mock.instances.push(instanceRef.current);
        }
        const instance = instanceRef.current;
        instance.props = props;
        ReactModule.useImperativeHandle(ref, () => ({
          focus: () => {
            instance.focused = true;
          },
          blur: () => {
            instance.focused = false;
          },
          isFocused: () => instance.focused,
          replaceText: instance.replaceText,
          setNativeProps: () => {},
          getNativeRef: () => instance,
        }));
        return null;
      },
    ),
  };
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  mock.instances.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function latest(): MockInstance {
  const instance = mock.instances.at(-1);
  if (!instance) throw new Error("no input mounted");
  return instance;
}

function ignorePasteError() {}

function renderInput(
  onChangeText: (text: string) => void,
  options: { initialValue?: string; key?: number; autoFocus?: boolean } = {},
) {
  const handle = createRef<EditingTextInputHandle>();
  act(() => {
    root?.render(
      <EditingTextInput
        key={options.key ?? 0}
        ref={handle}
        initialValue={options.initialValue ?? ""}
        autoFocus={options.autoFocus ?? false}
        onChangeText={onChangeText}
        onPasteError={ignorePasteError}
      />,
    );
  });
  return handle;
}

function type(text: string) {
  act(() => {
    (latest().props.onChangeText as (text: string) => void)(text);
  });
}

describe("native composer input (Daseo delta 159)", () => {
  it("renders again after every edit so the native input carries and measures the current text", () => {
    const onChangeText = vi.fn();
    renderInput(onChangeText);
    const first = latest();

    type("긴 프롬프트\n둘째 줄");

    expect(onChangeText).toHaveBeenCalledWith("긴 프롬프트\n둘째 줄");
    expect(latest()).toBe(first);
    expect(first.props.defaultValue).toBe("긴 프롬프트\n둘째 줄");
  });

  it("carries a replacement as the input's text, so the render before it cannot leave the old one", () => {
    const handle = renderInput(vi.fn(), { initialValue: "맥에서 쓴 앞부분" });
    const first = latest();

    act(() => handle.current?.replaceText("맥에서 쓴 앞부분과 뒷부분"));

    expect(latest()).toBe(first);
    expect(first.replaceText).toHaveBeenCalledWith("맥에서 쓴 앞부분과 뒷부분", 14, 14);
    expect(first.props.defaultValue).toBe("맥에서 쓴 앞부분과 뒷부분");
  });

  it("reset swaps in a new empty input and carries focus to it", () => {
    const onChangeText = vi.fn();
    const handle = renderInput(onChangeText);
    const first = latest();
    type("보낸 프롬프트");
    first.focused = true;

    act(() => handle.current?.reset?.());

    const second = latest();
    expect(second).not.toBe(first);
    expect(first.replaceText).toHaveBeenCalledWith("", 0, 0);
    expect(second.props.defaultValue).toBe("");
    expect(second.props.autoFocus).toBe(true);
    expect(handle.current?.getText()).toBe("");
  });

  it("does not focus the new input when the old one was not focused", () => {
    const handle = renderInput(vi.fn());
    type("text");

    act(() => handle.current?.reset?.());

    expect(latest().props.autoFocus).toBe(false);
  });

  it("drops a late change from the input being replaced", () => {
    const onChangeText = vi.fn();
    const handle = renderInput(onChangeText);
    const first = latest();
    const prompt = "사이드바도 다 디자인 통일되고, 본문 시작 높이도 통일되";
    type(prompt);
    onChangeText.mockClear();

    act(() => {
      handle.current?.reset?.();
      (first.props.onChangeText as (text: string) => void)(`${prompt}고.`);
    });

    expect(onChangeText).not.toHaveBeenCalled();
    expect(latest().props.defaultValue).toBe("");
    expect(handle.current?.getText()).toBe("");
  });

  it("takes typing in the new input after a reset", () => {
    const onChangeText = vi.fn();
    const handle = renderInput(onChangeText);
    type("first");
    act(() => handle.current?.reset?.());

    type("n");

    expect(onChangeText).toHaveBeenLastCalledWith("n");
    expect(latest().props.defaultValue).toBe("n");
  });

  it("passes the sent prompt on when it is pasted into the new input after a reset", () => {
    const onChangeText = vi.fn();
    const handle = renderInput(onChangeText);
    const prompt = "엄청 긴 프롬프트를 붙여넣어서 보낸 다음 같은 글을 다시 붙여넣는다";
    type(prompt);
    act(() => handle.current?.reset?.());
    onChangeText.mockClear();

    type(prompt);

    expect(onChangeText).toHaveBeenCalledWith(prompt);
    expect(latest().props.defaultValue).toBe(prompt);
  });

  it("lets focus and blur requests made before the swap commits reach the new input", () => {
    const handle = renderInput(vi.fn());
    type("text");

    act(() => {
      handle.current?.reset?.();
      handle.current?.focus();
    });
    expect(latest().props.autoFocus).toBe(true);

    act(() => {
      handle.current?.reset?.();
      handle.current?.blur();
    });
    expect(latest().props.autoFocus).toBe(false);
  });

  it("still mounts the dictation transcript when the composer remounts the input after a send", () => {
    const onChangeText = vi.fn();
    const handle = renderInput(onChangeText, { key: 0 });
    type("보낸 프롬프트");
    act(() => handle.current?.reset?.());

    // The composer's dictation path remounts the whole input with the draft as its initial text.
    const remounted = renderInput(onChangeText, { key: 1, initialValue: "받아쓴 문장" });

    expect(latest().props.defaultValue).toBe("받아쓴 문장");
    expect(remounted.current?.getText()).toBe("받아쓴 문장");
  });
});
