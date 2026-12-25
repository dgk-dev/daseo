/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  }),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? (factory as (theme: Record<string, unknown>) => unknown)({
            spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
            fontFamily: { ui: "system-ui", mono: "monospace" },
            colors: {
              foregroundMuted: "#aaa",
              foregroundExtraMuted: "#888",
              palette: { amber: { 500: "#f0b429", 700: "#b7791f" } },
            },
          })
        : factory,
  },
  useUnistyles: () => ({ rt: { breakpoint: "md" } }),
  withUnistyles: <T,>(component: T) => component,
}));

vi.mock("@/components/message", () => ({
  AssistantTurnFooter: ({ durationMs }: { durationMs?: number | null }) => (
    <span data-testid="turn-duration">{durationMs ?? "none"}</span>
  ),
  LiveElapsed: () => <span data-testid="running-turn-timestamp" />,
  STREAM_METADATA_FONT_SIZE: 11,
}));

vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: () => <button data-testid="running-turn-fork" type="button" />,
}));

vi.mock("@/components/braille-spinner", () => ({
  BrailleSpinner: () => <span data-testid="running-turn-loader" />,
}));

vi.mock("@/components/retained-panel", () => ({
  useRetainedPanelActive: () => true,
}));

vi.mock("@/background-progress/background-wait-line", () => ({
  BackgroundWaitLine: ({ serverId, agentId }: { serverId: string; agentId: string }) => (
    <span data-testid="background-wait-line">{`${serverId} ${agentId}`}</span>
  ),
}));

import { CollapsedWorkProvider, type CollapsedWorkController } from "./collapsed-work-context";
import { TurnFooter } from "./turn-footer";

const unusedRunningTurnStrategy = null as unknown as React.ComponentProps<
  typeof TurnFooter
>["strategy"];

const manualCompaction = {
  startedAt: new Date("2026-09-17T10:00:00.000Z"),
  trigger: "manual",
} as const;

const answeredHost: React.ComponentProps<typeof TurnFooter>["host"] = {
  itemId: "answer",
  items: [{ kind: "assistant_message", id: "answer", text: "Done.", timestamp: new Date(90_000) }],
  timing: { completedAt: new Date(90_000), durationMs: 90_000 },
  startIndex: 0,
};

function createWorkRow(durationMs: number): CollapsedWorkController {
  return {
    getWorkCount: () => 1,
    getWorkActivity: () => undefined,
    getDurationMs: () => durationMs,
    isExpanded: () => false,
    toggle: () => {},
  };
}

describe("TurnFooter", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
    }
    root = null;
    container?.remove();
    container = null;
  });

  it("places the running-turn fork between the loader and timestamp", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <TurnFooter
          isRunning
          inFlightTurnStartedAt={new Date("2026-08-01T10:00:00.000Z")}
          host={null}
          strategy={unusedRunningTurnStrategy}
          supportsTimelineCursor
          onForkInFlightTurn={vi.fn()}
        />,
      );
    });

    const footer = container.querySelector('[data-testid="turn-working-indicator"]');
    const controls = Array.from(footer?.querySelectorAll("[data-testid]") ?? []).map((node) =>
      node.getAttribute("data-testid"),
    );

    expect(controls).toEqual([
      "running-turn-loader",
      "running-turn-fork",
      "running-turn-timestamp",
    ]);
  });

  it("shows a compaction with no foreground turn as running status without a fork", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <TurnFooter
          isRunning
          inFlightTurnStartedAt={null}
          activeCompaction={manualCompaction}
          host={null}
          strategy={unusedRunningTurnStrategy}
          supportsTimelineCursor
        />,
      );
    });

    const footer = container.querySelector('[data-testid="turn-working-indicator"]');
    const controls = Array.from(footer?.querySelectorAll("[data-testid]") ?? []).map((node) =>
      node.getAttribute("data-testid"),
    );

    expect(controls).toEqual([
      "running-turn-loader",
      "turn-compacting-label",
      "running-turn-timestamp",
    ]);
  });

  function renderFooter(props: Partial<React.ComponentProps<typeof TurnFooter>>) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <TurnFooter
          isRunning={false}
          inFlightTurnStartedAt={null}
          host={null}
          strategy={unusedRunningTurnStrategy}
          supportsTimelineCursor
          {...props}
        />,
      );
    });
    return container;
  }

  it("shows the wait line for an agent waiting in background, without running-turn controls", () => {
    const footer = renderFooter({ backgroundWait: { serverId: "host", agentId: "agent" } });

    expect(footer.querySelector('[data-testid="background-wait-line"]')?.textContent).toBe(
      "host agent",
    );
    expect(footer.querySelector('[data-testid="running-turn-fork"]')).toBeNull();
    expect(footer.querySelector('[data-testid="running-turn-timestamp"]')).toBeNull();
  });

  it("leaves the wait line out while a turn runs", () => {
    const footer = renderFooter({
      isRunning: true,
      backgroundWait: { serverId: "host", agentId: "agent" },
    });
    expect(footer.querySelector('[data-testid="background-wait-line"]')).toBeNull();
    expect(footer.querySelector('[data-testid="turn-working-indicator"]')).not.toBeNull();
  });

  it("renders nothing for an idle agent without background waits", () => {
    const footer = renderFooter({ backgroundWait: null });

    expect(footer.querySelector('[data-testid="background-wait-line"]')).toBeNull();
    expect(footer.querySelector('[data-testid="turn-working-indicator"]')).toBeNull();
    expect(footer.textContent).toBe("");
  });

  it.each([
    ["leaves the time out when the row above covers the whole turn", 90_000, "none"],
    ["gives the total when the row above covers only the last part", 20_000, "90000"],
  ])("%s", (_name, workRowDurationMs, expected) => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <CollapsedWorkProvider value={createWorkRow(workRowDurationMs)}>
          <TurnFooter
            isRunning={false}
            inFlightTurnStartedAt={null}
            host={answeredHost}
            strategy={unusedRunningTurnStrategy}
            supportsTimelineCursor
          />
        </CollapsedWorkProvider>,
      );
    });
    expect(container.querySelector('[data-testid="turn-duration"]')?.textContent).toBe(expected);
  });
});
