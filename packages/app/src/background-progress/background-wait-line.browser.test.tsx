import React, { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  AgentBackgroundWaitItemPayload,
  AgentBackgroundWaitsPayload,
} from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => undefined }));
vi.mock("@/components/message", () => ({ STREAM_METADATA_FONT_SIZE: 13 }));

import { BackgroundWaits } from "./background-wait-line";
import { WORK_LIST_MAX_HEIGHT, WORK_LIST_STACKED_MAX_HEIGHT } from "./list-layout";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

function countNamesCutInHalf(list: HTMLElement): number {
  const cut = list.getBoundingClientRect().bottom;
  const names = [...list.querySelectorAll('[data-testid="background-wait-name"]')];
  return names.filter((name) => {
    const box = name.getBoundingClientRect();
    return Math.abs((box.top + box.bottom) / 2 - cut) <= 2;
  }).length;
}

function Waits({ items }: { items: AgentBackgroundWaitItemPayload[] }) {
  const waits = useMemo<AgentBackgroundWaitsPayload>(
    () => ({
      pending: items.length,
      labels: items.map((entry) => entry.label),
      items,
      observedAt: Date.now(),
    }),
    [items],
  );
  return <BackgroundWaits waits={waits} hostConnected />;
}

/** The real browser lays the line out: what is cut depends on widths that jsdom does not have. */
describe("background wait line at real widths", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  const item = (
    id: string,
    overrides: Partial<AgentBackgroundWaitItemPayload>,
  ): AgentBackgroundWaitItemPayload => {
    const now = Date.now();
    return {
      id,
      label: id,
      startedAt: now - 125_000,
      changedAt: now - 8_000,
      outputAt: now - 8_000,
      activeAt: now - 8_000,
      line: "BUILDING hym-office",
      ...overrides,
    };
  };

  async function open(width: number, items: AgentBackgroundWaitItemPayload[]) {
    container = document.createElement("div");
    container.style.width = `${width}px`;
    container.style.display = "flex";
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root?.render(<Waits items={items} />));
    const byId = (id: string) => container?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await vi.waitFor(() => expect(byId("turn-background-wait-toggle")).toBeTruthy());
    act(() => byId("turn-background-wait-toggle")?.click());
    return byId;
  }

  it.each([304, 312, 350, 358])("keeps the name beside a long stage at %i px", async (width) => {
    const byId = await open(width, [
      item("phone app install", { stage: "building android release apk for the fold phone" }),
    ]);
    await vi.waitFor(() =>
      expect(byId("background-wait-name")?.offsetWidth).toBeGreaterThanOrEqual(width * 0.4 - 1),
    );
  });

  it.each([836, 1392])("shows a short stage whole at %i px", async (width) => {
    const byId = await open(width, [item("deploy", { stage: "no deployment yet" })]);
    await vi.waitFor(() => {
      const stage = byId("background-wait-progress");
      // The wide row has its detail beside the name; before the width is known it is below it.
      const top = (id: string) => byId(id)?.getBoundingClientRect().top ?? 0;
      expect(
        Math.abs(top("background-wait-detail-moving") - top("background-wait-name")),
      ).toBeLessThan(6);
      expect(stage?.textContent).toBe("no deployment yet");
      expect(stage?.scrollWidth).toBeLessThanOrEqual(stage?.clientWidth ?? 0);
    });
  });

  it.each([
    [304, WORK_LIST_STACKED_MAX_HEIGHT],
    [312, WORK_LIST_STACKED_MAX_HEIGHT],
    [358, WORK_LIST_STACKED_MAX_HEIGHT],
    [516, WORK_LIST_STACKED_MAX_HEIGHT],
    [836, WORK_LIST_MAX_HEIGHT],
    [1392, WORK_LIST_MAX_HEIGHT],
  ])("cuts a long list through the middle of a name at %i px", async (width, maxHeight) => {
    const line = "office-typecheck passed in 41s, mktg-typecheck passed in 38s, and more to come";
    const byId = await open(
      width,
      // Every third row has facts of two lines on a phone, so the rows differ in height.
      Array.from({ length: 16 }, (_, index) =>
        item(`wait ${index}`, index % 3 === 0 ? { line } : {}),
      ),
    );
    await vi.waitFor(() => {
      const list = byId("turn-background-wait-list");
      if (!list) throw new Error("expected the list");
      expect(list.offsetHeight).toBeLessThanOrEqual(maxHeight);
      expect(list.offsetHeight).toBeGreaterThan(maxHeight - 80);
      expect(countNamesCutInHalf(list)).toBe(1);
    });
  });

  it("shows a list that fits whole", async () => {
    const byId = await open(836, [item("a", {}), item("b", {}), item("c", {})]);
    await vi.waitFor(() => {
      const list = byId("turn-background-wait-list");
      expect(list?.offsetHeight).toBe(48);
      expect(list?.scrollHeight).toBe(48);
    });
  });
});
