import { createContext } from "react";

export interface SidebarListOrderGroup {
  key: string;
  folded: boolean;
  rowKeys: readonly string[];
}

/**
 * What decides where a sidebar row is drawn, as one string: groups and rows in order, and which
 * groups are folded. Names, spinners and times are not in it.
 */
export function describeSidebarListOrder(groups: readonly SidebarListOrderGroup[]): string {
  return groups
    .map((group) => [group.key, ...(group.folded ? ["folded"] : group.rowKeys)].join("\t"))
    .join("\n");
}

/** "Show more" is open or closed inside its group, where the list's order string cannot see it. */
export const SidebarRowsWillChangeContext = createContext<() => void>(() => {});
