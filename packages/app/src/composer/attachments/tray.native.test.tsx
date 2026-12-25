/**
 * @vitest-environment jsdom
 */
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";

// The gesture runs on the UI thread and hands work to the JS thread. Here its callbacks are called
// by hand and the JS queue is a list, so a busy JS thread and a touch during the settle animation
// can be put in any order.

interface Touch {
  x: number;
  y: number;
}
interface PanCallbacks {
  onTouchesDown: (
    event: { numberOfTouches: number; changedTouches: Touch[] },
    manager: { fail: () => void },
  ) => void;
  onStart: () => void;
  onUpdate: (event: Touch) => void;
  onFinalize: (event: Touch, success: boolean) => void;
}

const native = vi.hoisted(() => ({
  pan: {} as Record<string, unknown>,
  jsQueue: [] as Array<() => void>,
  settles: [] as Array<() => void>,
}));

vi.mock("react-native-gesture-handler", () => {
  const pan: Record<string, unknown> = {};
  for (const option of ["enabled", "maxPointers", "activateAfterLongPress"]) {
    pan[option] = () => pan;
  }
  for (const callback of ["onTouchesDown", "onStart", "onUpdate", "onFinalize"]) {
    pan[callback] = (handler: unknown) => {
      native.pan[callback] = handler;
      return pan;
    };
  }
  return {
    Gesture: { Pan: () => pan },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  const { View } = await import("react-native");
  return {
    default: { View },
    LinearTransition: { duration: () => undefined },
    useAnimatedStyle: () => undefined,
    useSharedValue: (initial: unknown) => useState(() => ({ value: initial }))[0],
    withTiming: (value: unknown, _timing: unknown, done?: () => void) => {
      if (done) native.settles.push(done);
      return value;
    },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (callback: (...args: unknown[]) => void, ...args: unknown[]) =>
    native.jsQueue.push(() => callback(...args)),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => undefined }));
vi.mock("react-native", async () => {
  const { useEffect } = await import("react");
  interface ViewProps {
    children?: ReactNode;
    onLayout?: (event: { nativeEvent: { layout: object } }) => void;
    testID?: string;
  }
  let nextPlace = 0;
  return {
    StyleSheet: { create: (styles: unknown) => styles },
    View: ({ children, onLayout, testID }: ViewProps) => {
      useEffect(() => {
        if (!onLayout) return;
        const x = (nextPlace++ % 3) * 58;
        onLayout({ nativeEvent: { layout: { x, y: 0, width: 50, height: 50 } } });
        // One layout per cell: every image keeps its place in these tests.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div data-testid={testID}>{children}</div>;
    },
  };
});
vi.mock("@/components/attachment-pill", () => ({
  AttachmentDropSlot: () => <i data-testid="slot" />,
  AttachmentDragPreview: () => <i data-testid="preview" />,
}));

import { AttachmentTray } from "./tray.native";
import type { AttachmentTrayPill } from "./tray.types";

const pan = native.pan as unknown as PanCallbacks;
const onMoveImage = vi.fn();
const fail = vi.fn();
let root: Root;
let container: HTMLElement;

function image(id: string): ComposerAttachment {
  return {
    kind: "image",
    metadata: {
      id,
      mimeType: "image/png",
      storageType: "native-file",
      storageKey: id,
      createdAt: 0,
    },
  };
}

function renderPill({ index }: AttachmentTrayPill) {
  return <b key={index}>{index}</b>;
}

function runJs(): void {
  act(() => {
    for (const job of native.jsQueue.splice(0)) job();
  });
}

const touchDown = (x: number) =>
  pan.onTouchesDown({ numberOfTouches: 1, changedTouches: [{ x, y: 30 }] }, { fail });
const isShown = (testID: string) => container.querySelector(`[data-testid="${testID}"]`) !== null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.jsQueue.length = 0;
  native.settles.length = 0;
  onMoveImage.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <AttachmentTray
        attachments={["a", "b", "c"].map(image)}
        disabled={false}
        onMoveImage={onMoveImage}
        renderPill={renderPill}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AttachmentTray (native)", () => {
  it("moves the image even when the JS thread was busy from the press to the drop", () => {
    touchDown(30);
    pan.onStart();
    pan.onUpdate({ x: 30 + 116, y: 30 });
    pan.onFinalize({ x: 146, y: 30 }, true);
    runJs();
    expect(onMoveImage).toHaveBeenCalledExactlyOnceWith("a", 2);
    native.settles.forEach((done) => done());
    runJs();
    expect(isShown("preview")).toBe(false);
  });

  it("leaves a finished drag alone when a second touch comes while it settles", () => {
    touchDown(30);
    runJs();
    pan.onStart();
    pan.onUpdate({ x: 30 + 58, y: 30 });
    runJs();
    pan.onFinalize({ x: 88, y: 30 }, true);
    runJs();
    expect(onMoveImage).toHaveBeenCalledExactlyOnceWith("a", 1);
    const order = container.textContent;
    expect(order).toBe("102");
    expect(native.settles).toHaveLength(1);

    touchDown(140);
    expect(fail).toHaveBeenCalled();
    pan.onFinalize({ x: 140, y: 30 }, false);
    runJs();
    // No second settle, and the tray still shows the order of the drop.
    expect(native.settles).toHaveLength(1);
    expect(container.textContent).toBe(order);
    expect(onMoveImage).toHaveBeenCalledOnce();

    native.settles[0]();
    runJs();
    expect(isShown("preview")).toBe(false);
  });

  it("writes nothing when the image is put back in its place", () => {
    touchDown(30);
    runJs();
    pan.onStart();
    pan.onUpdate({ x: 32, y: 30 });
    pan.onFinalize({ x: 32, y: 30 }, true);
    runJs();
    expect(onMoveImage).not.toHaveBeenCalled();
  });
});
