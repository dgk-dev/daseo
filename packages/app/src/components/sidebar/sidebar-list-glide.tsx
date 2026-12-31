import type { ReactNode, RefObject } from "react";
import type { ScrollView } from "react-native";

export interface SidebarListGlideProps {
  scrollerRef: RefObject<ScrollView | null>;
  /** Which list this is. Nothing glides from one scope to another. */
  scope: string;
  /** From `describeSidebarListOrder`. While it stays the same, no layout is read. */
  order: string;
  children: ReactNode;
}

/** Rows glide on web and desktop only (`sidebar-list-glide.web.tsx`). */
export function SidebarListGlide({ children }: SidebarListGlideProps) {
  return children;
}
