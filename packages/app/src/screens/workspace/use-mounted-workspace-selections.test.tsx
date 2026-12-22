/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useMountedWorkspaceSelections } from "./use-mounted-workspace-selections";

const workspace = (workspaceId: string): ActiveWorkspaceSelection => ({
  serverId: "server-1",
  workspaceId,
});

function mountDeck(initial: ActiveWorkspaceSelection | null) {
  let renders = 0;
  const hook = renderHook(
    ({ active }: { active: ActiveWorkspaceSelection | null }) => {
      renders += 1;
      return useMountedWorkspaceSelections(active);
    },
    { initialProps: { active: initial } },
  );
  return {
    show: (active: ActiveWorkspaceSelection | null) => hook.rerender({ active }),
    unmount: (workspaceId: string) =>
      act(() => hook.result.current.unmountSelection(workspace(workspaceId))),
    ids: () => hook.result.current.mountedSelections.map((mounted) => mounted.workspaceId),
    list: () => hook.result.current.mountedSelections,
    renders: () => renders,
  };
}

describe("useMountedWorkspaceSelections", () => {
  it("renders once per switch and keeps the three most recent workspaces", () => {
    const deck = mountDeck(workspace("a"));
    for (const id of ["b", "c", "d"]) deck.show(workspace(id));

    expect(deck.ids()).toEqual(["d", "c", "b"]);
    expect(deck.renders()).toBe(4);
  });

  it("keeps the list identity while the active workspace stays the same", () => {
    const deck = mountDeck(workspace("a"));
    const before = deck.list();
    deck.show(workspace("a"));

    expect(deck.list()).toBe(before);
  });

  it("keeps the mounted workspaces while none is active", () => {
    const deck = mountDeck(null);
    expect(deck.ids()).toEqual([]);
    deck.show(workspace("a"));
    deck.show(null);

    expect(deck.ids()).toEqual(["a"]);
  });

  it("drops an unmounted workspace for good", () => {
    const deck = mountDeck(workspace("a"));
    deck.show(workspace("b"));
    deck.unmount("a");
    expect(deck.ids()).toEqual(["b"]);
    deck.show(workspace("c"));

    expect(deck.ids()).toEqual(["c", "b"]);
  });
});
