import { Component } from "react";
import { SidebarRowsWillChangeContext } from "@/components/sidebar/sidebar-list-order";
import { MOTION_DURATION_MS, MOTION_EASING_CSS } from "@/styles/motion";
import type { SidebarListGlideProps } from "./sidebar-list-glide";

// Every line of the sidebar that moves as one piece. None of these is inside another.
const ROW_SELECTOR = [
  '[data-testid^="sidebar-workspace-row-"]',
  '[data-testid^="sidebar-project-row-"]',
  '[data-testid^="sidebar-project-new-workspace-row-"]',
  '[data-testid^="sidebar-status-group-"]:not([data-testid^="sidebar-status-group-rows-"])',
  '[data-testid^="sidebar-project-show-more-"]',
  '[data-testid^="sidebar-status-show-more-"]',
  '[data-testid="sidebar-pinned-show-more"]',
  '[data-testid="sidebar-pinned-section-header"]',
  '[data-testid="sidebar-workspaces-section-header"]',
].join(",");

// Unfolding one group brings 21 rows (20 and "Show more"); more than this is a new list.
const MAX_ENTERING_ROWS = 24;

const TIMING = { duration: MOTION_DURATION_MS.base, easing: MOTION_EASING_CSS };
// Unseen until the rows leaving its place have mostly gone, so two texts never overlap.
const ENTER_KEYFRAMES: Keyframe[] = [
  { opacity: 0 },
  { opacity: 0, offset: 0.4, easing: MOTION_EASING_CSS },
  { opacity: 1 },
];

// While rows slide, the boxes that hold them already stand at the new places and would take a click
// meant for the row drawn there. Pointer events are inherited: off for the list, on for its rows.
const UNTOUCHABLE: Keyframe[] = [{ pointerEvents: "none" }, { pointerEvents: "none" }];
const TOUCHABLE: Keyframe[] = [{ pointerEvents: "auto" }, { pointerEvents: "auto" }];

type Row = [key: string, element: HTMLElement];

interface Snapshot {
  /** Where each row was drawn, a slide still running included. */
  drawn: Map<string, DOMRect>;
  /** The first row on screen and its place without a slide, when the list is scrolled. */
  anchor: { key: string; top: number } | null;
}

interface SidebarListGlideState {
  revision: number;
}

/**
 * When the order changes, rows slide from where they were drawn to their new place (Daseo delta
 * 192). A class, because `getSnapshotBeforeUpdate` is the one place that reads positions right
 * before React changes the DOM; positions kept from earlier go stale.
 */
export class SidebarListGlide extends Component<
  SidebarListGlideProps,
  SidebarListGlideState,
  Snapshot | null
> {
  state: SidebarListGlideState = { revision: 0 };
  private running: Animation[] = [];

  private handleRowsWillChange = () => {
    this.setState(({ revision }) => ({ revision: revision + 1 }));
  };

  getSnapshotBeforeUpdate(
    previousProps: SidebarListGlideProps,
    previousState: SidebarListGlideState,
  ): Snapshot | null {
    const { order, scope } = this.props;
    if (previousProps.order === order && previousState.revision === this.state.revision) {
      return null;
    }
    const scroller = this.getScroller();
    if (!scroller || previousProps.scope !== scope || document.hidden) return null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    // The DOM still shows the state before this update, so this also covers the drop itself.
    if (scroller.querySelector("[data-dragging]")) return null;
    const rows = getRows(scroller);
    const drawn = new Map(rows.map(([key, row]) => [key, row.getBoundingClientRect()]));
    for (const animation of this.running) animation.cancel();
    this.running = [];
    return { drawn, anchor: scroller.scrollTop > 0 ? findAnchor(scroller, rows) : null };
  }

  componentDidUpdate(
    _previousProps: SidebarListGlideProps,
    _previousState: SidebarListGlideState,
    before: Snapshot | null,
  ) {
    const scroller = this.getScroller();
    if (!before || !scroller) return;
    const rows = getRows(scroller);
    if (rows.filter(([key]) => !before.drawn.has(key)).length > MAX_ENTERING_ROWS) return;
    const jumped = findJumpedRows(before.drawn, rows);
    // The browser does not follow a row that went elsewhere either.
    if (before.anchor && !jumped.has(before.anchor.key)) holdAnchor(scroller, rows, before.anchor);
    const viewport = scroller.getBoundingClientRect();
    const drawn = rows.map(([key, row]) => ({
      row,
      from: jumped.has(key) ? undefined : before.drawn.get(key),
      to: row.getBoundingClientRect(),
    }));
    const slides: Animation[] = [];
    for (const { row, from, to } of drawn) {
      if (!from) {
        if (isOnScreen(to, viewport)) row.animate(ENTER_KEYFRAMES, TIMING.duration);
        continue;
      }
      const offset = from.top - to.top;
      if (Math.abs(offset) < 0.5 || !(isOnScreen(from, viewport) || isOnScreen(to, viewport)))
        continue;
      slides.push(
        row.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }], TIMING),
      );
    }
    if (slides.length === 0) return;
    // A new or jumped row is still unseen, so it stays out of the way of the one leaving its place.
    const touchable = drawn.filter(({ from, to }) => from && isOnScreen(to, viewport));
    this.running = [
      ...slides,
      ...touchable.map(({ row }) => row.animate(TOUCHABLE, TIMING.duration)),
      ...Array.from(scroller.children, (list) => list.animate(UNTOUCHABLE, TIMING.duration)),
    ];
  }

  private getScroller(): HTMLElement | null {
    // react-native-web's ScrollView hands out its scrolling element.
    return this.props.scrollerRef.current as unknown as HTMLElement | null;
  }

  render() {
    return (
      <SidebarRowsWillChangeContext.Provider value={this.handleRowsWillChange}>
        {this.props.children}
      </SidebarRowsWillChangeContext.Provider>
    );
  }
}

function getRows(scroller: HTMLElement): Row[] {
  return Array.from(scroller.querySelectorAll<HTMLElement>(ROW_SELECTOR), (row) => [
    row.dataset.testid ?? "",
    row,
  ]);
}

/**
 * Rows that went past others. Sliding there would draw them over the text in between, so they come
 * in like new rows. By rank, not distance: a fold moves rows far without one passing another, and a
 * single jump shifts each row it passes by one.
 */
function findJumpedRows(drawn: Snapshot["drawn"], rows: Row[]): Set<string> {
  const stayed = rows.map(([key]) => key).filter((key) => drawn.has(key));
  const rankAfter = new Map(stayed.map((key, rank) => [key, rank]));
  const before = Array.from(drawn.keys()).filter((key) => rankAfter.has(key));
  return new Set(before.filter((key, rank) => Math.abs(rankAfter.get(key)! - rank) >= 2));
}

function isOnScreen(rect: DOMRect, viewport: DOMRect): boolean {
  return rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom;
}

function findAnchor(scroller: HTMLElement, rows: Row[]): Snapshot["anchor"] {
  const viewport = scroller.getBoundingClientRect();
  for (const [key, row] of rows) {
    const rect = row.getBoundingClientRect();
    if (isOnScreen(rect, viewport)) return { key, top: rect.top };
  }
  return null;
}

/**
 * The browser keeps a scrolled list still when something above the view changes (scroll
 * anchoring), but not while the row it holds on to has a transform. So hold it here, first.
 */
function holdAnchor(
  scroller: HTMLElement,
  rows: Row[],
  anchor: { key: string; top: number },
): void {
  const row = rows.find(([key]) => key === anchor.key)?.[1];
  if (!row) return;
  const moved = row.getBoundingClientRect().top - anchor.top;
  if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved;
}
