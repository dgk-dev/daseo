import { useCallback, useLayoutEffect, useReducer, useRef } from "react";
import type { ActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import {
  areWorkspaceSelectionListsEqual,
  areWorkspaceSelectionsEqual,
  pruneMountedWorkspaceSelections,
} from "./workspace-deck-retention";

/**
 * The workspaces the deck keeps mounted, most recent first. The list lives in a ref committed with
 * the render that computed it: holding it in state rendered the whole deck a second time on every
 * switch.
 */
export function useMountedWorkspaceSelections(activeSelection: ActiveWorkspaceSelection | null): {
  mountedSelections: ActiveWorkspaceSelection[];
  unmountSelection: (selection: ActiveWorkspaceSelection) => void;
} {
  const committedRef = useRef<ActiveWorkspaceSelection[]>([]);
  const [, renderAgain] = useReducer((revision: number) => revision + 1, 0);

  const committed = committedRef.current;
  const next = pruneMountedWorkspaceSelections({ currentSelections: committed, activeSelection });
  const mountedSelections = areWorkspaceSelectionListsEqual(committed, next) ? committed : next;
  useLayoutEffect(() => {
    committedRef.current = mountedSelections;
  }, [mountedSelections]);

  const unmountSelection = useCallback((selection: ActiveWorkspaceSelection) => {
    committedRef.current = committedRef.current.filter(
      (mounted) => !areWorkspaceSelectionsEqual(mounted, selection),
    );
    renderAgain();
  }, []);

  return { mountedSelections, unmountSelection };
}
