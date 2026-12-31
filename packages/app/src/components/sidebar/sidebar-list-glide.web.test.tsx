/**
 * @vitest-environment jsdom
 */
import React, { act, createRef, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ScrollView } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarListGlide } from "./sidebar-list-glide.web";
import { describeSidebarListOrder, SidebarRowsWillChangeContext } from "./sidebar-list-order";

const ROW_HEIGHT = 40;
const VIEWPORT_HEIGHT = 400;

interface Group {
  key: string;
  folded?: boolean;
  rows: string[];
}

interface FakeAnimation {
  key: string;
  keyframes: Keyframe[];
  /** How far from its layout place the row is drawn now. */
  offset: number;
  cancel: () => void;
}

let root: Root;
let container: HTMLElement;
let layoutReads = 0;
let reducedMotion = false;
let documentHidden = false;
/** Everything started since the last `render`. */
let started: FakeAnimation[] = [];
const running = new Map<Element, FakeAnimation[]>();
const scrollerRef = createRef<HTMLElement>();

function RowsWillChangeButton() {
  const announce = useContext(SidebarRowsWillChangeContext);
  return <button type="button" onClick={announce} />;
}

function List({ groups, scope, dragging }: { groups: Group[]; scope: string; dragging: boolean }) {
  return (
    <div ref={scrollerRef as React.RefObject<HTMLDivElement>} data-scroller>
      <SidebarListGlide
        scrollerRef={scrollerRef as unknown as React.RefObject<ScrollView | null>}
        scope={scope}
        order={describeSidebarListOrder(
          groups.map((group) => ({
            key: group.key,
            folded: group.folded === true,
            rowKeys: group.rows,
          })),
        )}
      >
        <RowsWillChangeButton />
        {dragging ? <div data-dragging="" /> : null}
        {groups.map((group) => (
          <div key={group.key}>
            <div data-testid={`sidebar-status-group-${group.key}`} />
            <div data-testid={`sidebar-status-group-rows-${group.key}`}>
              {(group.folded ? [] : group.rows).map((row) => (
                <div key={row} data-testid={`sidebar-workspace-row-${row}`} />
              ))}
            </div>
          </div>
        ))}
      </SidebarListGlide>
    </div>
  );
}

function render(groups: Group[], { scope = "", dragging = false } = {}) {
  started = [];
  layoutReads = 0;
  act(() => root.render(<List groups={groups} scope={scope} dragging={dragging} />));
}

function slideOffsets(): Record<string, string> {
  return Object.fromEntries(
    started
      .filter(({ keyframes }) => "transform" in keyframes[0]!)
      .map(({ key, keyframes }) => [key, String(keyframes[0]!.transform)]),
  );
}

function touchKeys(pointerEvents: "auto" | "none"): string[] {
  return started
    .filter(({ keyframes }) => keyframes[0]!.pointerEvents === pointerEvents)
    .map(({ key }) => key);
}

function fadedKeys(): string[] {
  return started.filter(({ keyframes }) => "opacity" in keyframes[0]!).map(({ key }) => key);
}

// jsdom has no DOMRect.
function rect(top: number, height: number): DOMRect {
  return { top, height, bottom: top + height } as DOMRect;
}

/** Rows stand under one another in document order, moved by whatever slide runs on them. */
function fakeRect(this: Element): DOMRect {
  layoutReads += 1;
  if (this.hasAttribute("data-scroller")) return rect(0, VIEWPORT_HEIGHT);
  const rows = Array.from(
    container.querySelectorAll("[data-testid]:not([data-testid*='group-rows'])"),
  );
  const scrolled = this.closest("[data-scroller]")?.scrollTop ?? 0;
  const drawnOffset = (running.get(this) ?? []).reduce((sum, { offset }) => sum + offset, 0);
  return rect(rows.indexOf(this) * ROW_HEIGHT + drawnOffset - scrolled, ROW_HEIGHT);
}

function fakeAnimate(this: HTMLElement, keyframes: Keyframe[]): FakeAnimation {
  const transform = String(keyframes[0]!.transform ?? "");
  const animation: FakeAnimation = {
    key: (this.dataset.testid ?? "").replace(/^sidebar-(workspace-row|status-group)-/, ""),
    keyframes,
    offset: Number(/translateY\((.+)px\)/.exec(transform)?.[1] ?? 0),
    cancel: () => {
      animation.offset = 0;
    },
  };
  started.push(animation);
  running.set(this, [...(running.get(this) ?? []), animation]);
  return animation;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(fakeRect);
  vi.spyOn(document, "hidden", "get").mockImplementation(function hidden() {
    return documentHidden;
  });
  Object.assign(HTMLElement.prototype, { animate: fakeAnimate });
  reducedMotion = false;
  documentHidden = false;
  running.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SidebarListGlide", () => {
  it("reads no layout while the order stays the same", () => {
    render([{ key: "done", rows: ["a", "b"] }]);
    expect(layoutReads).toBe(0);
    render([{ key: "done", rows: ["a", "b"] }]);
    expect(layoutReads).toBe(0);
    expect(started).toEqual([]);
  });

  it("slides moved rows from their old place and leaves the rest alone", () => {
    render([{ key: "done", rows: ["a", "b", "c", "d"] }]);
    render([{ key: "done", rows: ["a", "c", "d"] }]);
    expect(slideOffsets()).toEqual({ c: "translateY(40px)", d: "translateY(40px)" });
    expect(started[0]!.keyframes[1]).toEqual({ transform: "none" });
  });

  it("lets only the rows take a click while they slide, and not one that is still unseen", () => {
    render([{ key: "done", rows: ["a", "b"] }]);
    render([{ key: "done", rows: ["new", "a", "b"] }]);
    expect(touchKeys("none")).toHaveLength(scrollerRef.current!.children.length);
    expect(touchKeys("auto")).toEqual(["done", "a", "b"]);
  });

  it("slides a row into the next group, where it is a new element", () => {
    render([
      { key: "running", rows: ["a", "b"] },
      { key: "done", rows: ["c"] },
    ]);
    render([
      { key: "running", rows: ["a"] },
      { key: "done", rows: ["b", "c"] },
    ]);
    expect(slideOffsets()).toEqual({ done: "translateY(40px)", b: "translateY(-40px)" });
    expect(fadedKeys()).toEqual([]);
  });

  it("fades in a row that jumped past others and slides the rows it passed", () => {
    render([
      { key: "running", rows: ["a"] },
      { key: "done", rows: ["b", "c", "d"] },
    ]);
    render([
      { key: "running", rows: ["d", "a"] },
      { key: "done", rows: ["b", "c"] },
    ]);
    expect(fadedKeys()).toEqual(["d"]);
    expect(slideOffsets()).toEqual({
      a: "translateY(-40px)",
      done: "translateY(-40px)",
      b: "translateY(-40px)",
      c: "translateY(-40px)",
    });
    expect(touchKeys("auto")).not.toContain("d");
  });

  it("slides rows that move far when none passes another", () => {
    const rows = ["a", "b", "c", "d", "e"];
    render([
      { key: "running", rows },
      { key: "done", rows: ["f"] },
    ]);
    render([
      { key: "running", folded: true, rows },
      { key: "done", rows: ["f"] },
    ]);
    expect(slideOffsets()).toEqual({ done: "translateY(200px)", f: "translateY(200px)" });
    expect(fadedKeys()).toEqual([]);
  });

  it("does not scroll after the first row on screen when that one jumps", () => {
    const rows = Array.from({ length: 30 }, (_, index) => `r${index}`);
    render([{ key: "done", rows }]);
    scrollerRef.current!.scrollTop = 200;
    render([{ key: "done", rows: [...rows.filter((row) => row !== "r4"), "r4"] }]);
    expect(scrollerRef.current!.scrollTop).toBe(200);
  });

  it("starts an interrupted slide where the row is drawn, also when its place did not change", () => {
    render([{ key: "done", rows: ["a", "b", "c", "d"] }]);
    render([{ key: "done", rows: ["b", "c", "d"] }]);
    for (const animation of started) {
      if ("transform" in animation.keyframes[0]!) animation.offset = 15;
    }
    render([{ key: "done", rows: ["b", "d"] }]);
    expect(slideOffsets()).toEqual({ b: "translateY(15px)", d: "translateY(55px)" });
  });

  it("holds a new row unseen, then fades it in; a row that leaves gets nothing", () => {
    render([{ key: "done", rows: ["a", "b"] }]);
    render([{ key: "done", rows: ["new", "b"] }]);
    expect(fadedKeys()).toEqual(["new"]);
    expect(started).toHaveLength(1);
    expect(started[0]!.keyframes.map(({ opacity, offset }) => [opacity, offset])).toEqual([
      [0, undefined],
      [0, 0.4],
      [1, undefined],
    ]);
  });

  it("slides the groups under one that folds", () => {
    render([
      { key: "running", rows: ["a", "b"] },
      { key: "done", rows: ["c"] },
    ]);
    render([
      { key: "running", folded: true, rows: ["a", "b"] },
      { key: "done", rows: ["c"] },
    ]);
    expect(slideOffsets()).toEqual({ done: "translateY(80px)", c: "translateY(80px)" });
  });

  it("reads layout when a group announces a change the order does not hold", () => {
    render([{ key: "done", rows: ["a"] }]);
    act(() => container.querySelector("button")!.click());
    expect(layoutReads).toBeGreaterThan(0);
  });

  it("skips rows that are off screen before and after", () => {
    const rows = Array.from({ length: 15 }, (_, index) => `r${index}`);
    render([{ key: "done", rows }]);
    render([{ key: "done", rows: rows.slice(1) }]);
    // The viewport holds the header and nine rows; r9 comes in from below.
    expect(Object.keys(slideOffsets())).toEqual(rows.slice(1, 10));
  });

  it("keeps a scrolled list still when a row above the view leaves", () => {
    const rows = Array.from({ length: 30 }, (_, index) => `r${index}`);
    render([{ key: "done", rows }]);
    const scroller = scrollerRef.current!;
    scroller.scrollTop = 200;
    render([{ key: "done", rows: rows.slice(1) }]);
    expect(scroller.scrollTop).toBe(160);
    expect(started).toEqual([]);
    // One in view leaves: the rows above it stay, the rows below it slide.
    render([{ key: "done", rows: rows.filter((row) => row !== "r0" && row !== "r8") }]);
    expect(scroller.scrollTop).toBe(160);
    expect(Object.keys(slideOffsets())[0]).toBe("r9");
  });

  it("does nothing on the first paint", () => {
    render([{ key: "done", rows: ["a", "b"] }]);
    expect(started).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["reduced motion", () => (reducedMotion = true)],
    ["a hidden document", () => (documentHidden = true)],
  ])("does nothing with %s", (_name, arrange) => {
    render([{ key: "done", rows: ["a", "b"] }]);
    arrange();
    render([{ key: "done", rows: ["b"] }]);
    expect(started).toEqual([]);
  });

  it("does nothing while a row is dragged, nor for the drop", () => {
    render([{ key: "done", rows: ["a", "b", "c"] }], { dragging: true });
    render([{ key: "done", rows: ["b", "c"] }], { dragging: true });
    expect(started).toEqual([]);
    render([{ key: "done", rows: ["c", "b"] }]);
    expect(started).toEqual([]);
    render([{ key: "done", rows: ["b", "c"] }]);
    expect(Object.keys(slideOffsets())).toEqual(["b", "c"]);
  });

  it("does nothing when another list takes its place", () => {
    render([{ key: "done", rows: ["a", "b"] }]);
    render([{ key: "done", rows: ["b"] }], { scope: "host-2" });
    expect(started).toEqual([]);
  });

  it("does nothing when many rows come in at once", () => {
    const many = Array.from({ length: 25 }, (_, index) => `n${index}`);
    render([{ key: "done", rows: ["a"] }]);
    render([{ key: "done", rows: [...many, "a"] }]);
    expect(started).toEqual([]);
  });
});
