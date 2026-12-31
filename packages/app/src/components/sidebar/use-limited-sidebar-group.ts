import { useCallback, useContext, useMemo, useState } from "react";
import { SidebarRowsWillChangeContext } from "@/components/sidebar/sidebar-list-order";

const INITIAL_VISIBLE_ITEMS = 20;

export function useLimitedSidebarGroup<T>(items: readonly T[]) {
  const [expanded, setExpanded] = useState(false);
  const visibleItems = useMemo(
    () => (expanded ? items.slice() : items.slice(0, INITIAL_VISIBLE_ITEMS)),
    [expanded, items],
  );
  const canToggle = items.length > INITIAL_VISIBLE_ITEMS;
  const announceRowsWillChange = useContext(SidebarRowsWillChangeContext);
  const toggleExpanded = useCallback(() => {
    setExpanded((current) => !current);
    announceRowsWillChange();
  }, [announceRowsWillChange]);

  return { visibleItems, expanded, canToggle, toggleExpanded };
}
