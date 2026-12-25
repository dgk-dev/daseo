/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";

vi.mock("@/components/attachment-pill", () => ({
  ATTACHMENT_REMOVE_TEST_ID: "attachment-remove",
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
    <button type="button" data-testid={`pill-${id}`} onClick={onOpen}>
      {pill.imageNumber}
      <span data-testid="attachment-remove">
        <i data-testid={`remove-${id}`} />
      </span>
    </button>
  );
}

let root: Root;
let container: HTMLElement;
const onMoveImage = vi.fn();
const onOpen = vi.fn();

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

function mouse(target: EventTarget, type: string, clientX: number, clientY = 0): void {
  act(() => {
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === "mouseup" || type === "click" ? 0 : 1,
        clientX,
        clientY,
      }),
    );
  });
}

/** Lays the pills out in one row: 50 px wide and 58 px apart, the tray 400 px wide. */
function layOut(ids: string[]): void {
  const place = (element: HTMLElement, x: number, width: number) => {
    const rect = { x, y: 0, left: x, top: 0, width, height: 50, right: x + width, bottom: 50 };
    element.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect });
  };
  ids.forEach((id, index) => place(pill(id).parentElement!, index * 58, 50));
  place(container.querySelector<HTMLElement>('[data-testid="composer-attachment-tray"]')!, 0, 400);
}

/** Drags image `id` from the middle of the first place; the pointer stays down. */
function dragTo(id: string, from: number, x: number, y = 25): void {
  mouse(pill(id), "mousedown", from, 25);
  mouse(document, "mousemove", from + 10, 25);
  mouse(document, "mousemove", x, y);
  mouse(document, "mousemove", x, y);
}

function escape(repeat = false): void {
  act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape", code: "Escape", repeat }),
    );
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
  onOpen.mockReset();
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

  it("moves an image by drag, but not when it is put back or pushed past the end", () => {
    render(["a", "b", "c"].map(image));
    layOut(["a", "b", "c"]);
    dragTo("a", 25, 141);
    mouse(document, "mouseup", 141, 25);
    expect(onMoveImage).toHaveBeenCalledExactlyOnceWith("a", 2);

    onMoveImage.mockReset();
    dragTo("a", 25, 27);
    expect(isDragging()).toBe(true);
    mouse(document, "mouseup", 27, 25);
    act(() => {
      pill("a").dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft", shiftKey: true }),
      );
      pill("c").dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight", shiftKey: true }),
      );
    });
    expect(onMoveImage).not.toHaveBeenCalled();
  });

  it("drops just outside the tray and cancels well outside it", () => {
    render(["a", "b", "c"].map(image));
    layOut(["a", "b", "c"]);
    dragTo("a", 25, 141, 80);
    mouse(document, "mouseup", 141, 80);
    expect(onMoveImage).toHaveBeenCalledExactlyOnceWith("a", 2);

    onMoveImage.mockReset();
    dragTo("a", 25, 141, -300);
    expect(pill("a").textContent).toBe("1");
    mouse(document, "mouseup", 141, -300);
    expect(isDragging()).toBe(false);
    expect(onMoveImage).not.toHaveBeenCalled();
  });

  it("starts no drag from the remove button", () => {
    render(["a", "b"].map(image));
    const remove = container.querySelector('[data-testid="remove-a"]')!;
    mouse(remove, "mousedown", 0);
    mouse(document, "mousemove", 40);
    mouse(document, "mousemove", 60);
    expect(isDragging()).toBe(false);
    mouse(document, "mouseup", 60);
  });

  it("cancels when the window loses focus", () => {
    render(["a", "b"].map(image));
    layOut(["a", "b"]);
    dragTo("a", 25, 83);
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(isDragging()).toBe(false);
    mouse(document, "mousemove", 90, 25);
    mouse(document, "mouseup", 83, 25);
    expect(onMoveImage).not.toHaveBeenCalled();
  });

  it("does not open the image a cancelled drag is released over", () => {
    vi.useFakeTimers();
    try {
      render(["a", "b"].map(image));
      startDrag("a");
      escape();
      expect(isDragging()).toBe(false);
      act(() => void vi.advanceTimersByTime(5000));
      mouse(document, "mouseup", 0);
      mouse(pill("a"), "click", 0);
      expect(onOpen).not.toHaveBeenCalled();

      act(() => void vi.advanceTimersByTime(1000));
      mouse(pill("a"), "mousedown", 0);
      mouse(document, "mouseup", 0);
      mouse(pill("a"), "click", 0);
      expect(onOpen).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
