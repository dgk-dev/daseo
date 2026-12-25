/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";

vi.mock("@/components/attachment-pill", () => ({
  AttachmentDropSlot: () => <div data-testid="slot" />,
}));

import { AttachmentTray } from "./tray.web";
import type { AttachmentTrayPill } from "./tray.types";

function image(id: string): ComposerAttachment {
  return {
    kind: "image",
    metadata: {
      id,
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: id,
      createdAt: 0,
    },
  };
}

function renderPill(pill: AttachmentTrayPill) {
  const id = pill.attachment.kind === "image" ? pill.attachment.metadata.id : "other";
  return (
    <button type="button" data-testid={`pill-${id}`}>
      {pill.imageNumber}
    </button>
  );
}

let root: Root;
let container: HTMLElement;
const onMoveImage = vi.fn();

function render(attachments: ComposerAttachment[], disabled = false): void {
  act(() =>
    root.render(
      <AttachmentTray
        attachments={attachments}
        disabled={disabled}
        onMoveImage={onMoveImage}
        renderPill={renderPill}
      />,
    ),
  );
}

const pill = (id: string) => container.querySelector<HTMLElement>(`[data-testid="pill-${id}"]`)!;
const isDragging = () => container.querySelector('[data-testid="slot"]') !== null;

function mouse(target: EventTarget, type: string, clientX: number): void {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX }));
  });
}

function startDrag(id: string): void {
  mouse(pill(id), "mousedown", 0);
  mouse(document, "mousemove", 40);
  mouse(document, "mousemove", 60);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onMoveImage.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AttachmentTray (web)", () => {
  it("cancels a drag when the composer locks, and starts none while locked", () => {
    const attachments = ["a", "b", "c"].map(image);
    render(attachments);
    startDrag("c");
    expect(isDragging()).toBe(true);

    render(attachments, true);
    expect(isDragging()).toBe(false);
    mouse(document, "mouseup", 60);
    expect(onMoveImage).not.toHaveBeenCalled();

    startDrag("a");
    expect(isDragging()).toBe(false);
    mouse(document, "mouseup", 60);
  });

  it("ends the drag of an image that is removed meanwhile", () => {
    render(["a", "b", "c"].map(image));
    startDrag("c");
    expect(isDragging()).toBe(true);

    render(["a", "b"].map(image));
    expect(isDragging()).toBe(false);
    expect(pill("a").textContent).toBe("1");
    expect(pill("b").textContent).toBe("2");
    mouse(document, "mouseup", 60);
  });

  it("moves an image one place with Shift+Arrow and leaves Enter to the image", () => {
    render(["a", "b"].map(image));
    const press = (init: KeyboardEventInit) =>
      act(() => {
        pill("b").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
      });
    press({ key: "Enter" });
    press({ key: "ArrowLeft" });
    expect(onMoveImage).not.toHaveBeenCalled();
    press({ key: "ArrowLeft", shiftKey: true });
    expect(onMoveImage).toHaveBeenCalledExactlyOnceWith("b", 0);
  });
});
