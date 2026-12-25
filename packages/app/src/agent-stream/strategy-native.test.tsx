/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import { createNativeStreamStrategy } from "./strategy-native";
import type { StreamRenderInput } from "./strategy";

vi.stubGlobal("React", React);
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("./older-history-error-row", () => ({ OlderHistoryErrorRow: () => null }));
vi.mock("./scroll-keyboard-dismiss/use-scroll-keyboard-dismiss", () => ({
  useScrollKeyboardDismiss: () => ({
    onScroll: () => {},
    onScrollBeginDrag: () => {},
    onScrollEndDrag: () => {},
  }),
}));

function row(kind: "user_message" | "assistant_message", id: string): StreamItem {
  return { kind, id, text: id, timestamp: new Date(0) };
}

describe("the live rows of the phone chat", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
  });

  function drawLiveRows(liveHead: StreamItem[]): HTMLElement[] {
    const strategy = createNativeStreamStrategy();
    const renderRow = (item: StreamItem) => (
      // A row hands over its footer first, as `frameChildOrder` asks.
      <>
        <span data-row={`${item.id} footer`} />
        <span data-row={item.id} />
      </>
    );
    const input: StreamRenderInput = {
      agentId: "agent",
      segments: {
        historyVirtualized: [],
        historyMounted: [],
        liveHead: strategy.orderHead(liveHead),
      },
      boundary: { hasVirtualizedHistory: false, hasMountedHistory: false, hasLiveHead: true },
      renderers: {
        renderHistoryVirtualizedRow: renderRow,
        renderHistoryMountedRow: renderRow,
        renderLiveHeadRow: renderRow,
        renderLiveAuxiliary: () => <span data-row="turn footer" />,
      },
      listEmptyComponent: null,
      viewportRef: React.createRef(),
      routeBottomAnchorRequest: null,
      isAuthoritativeHistoryReady: true,
      onNearBottomChange: () => {},
      onNearHistoryStart: () => false,
      isLoadingOlderHistory: false,
      hasOlderHistory: false,
      olderHistoryProgressKey: null,
      scrollEnabled: true,
      listStyle: null,
      baseListContentContainerStyle: null,
      forwardListContentContainerStyle: null,
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(strategy.render(input)));
    return [...container.querySelectorAll<HTMLElement>("[data-row]")];
  }

  it("draws a message he sends below the paragraph that is still being written", () => {
    const drawn = drawLiveRows([row("assistant_message", "text"), row("user_message", "sent")]);
    const content = drawn.map((node) => node.dataset.row).filter((id) => !id?.endsWith("footer"));
    expect(content).toEqual(["text", "sent"]);
    expect(drawn.at(-1)?.dataset.row).toBe("turn footer");
  });

  it("stacks a row's footer below its text", () => {
    const [footer] = drawLiveRows([row("assistant_message", "text")]);
    expect(footer?.dataset.row).toBe("text footer");
    expect(window.getComputedStyle(footer!.parentElement!).flexDirection).toBe("column-reverse");
  });
});
