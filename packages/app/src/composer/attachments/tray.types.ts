import type { ReactElement } from "react";
import type { ComposerAttachment } from "@/attachments/types";

export interface AttachmentTrayPill {
  attachment: ComposerAttachment;
  /** Index in the composer's attachment list, whatever place a drag shows it in. */
  index: number;
  imageNumber: number | null;
  /** The pill itself is following the pointer. */
  isLifted: boolean;
  /**
   * Accessibility actions that move this image one place. Null where it cannot go, and on the web,
   * where the tray itself takes Shift+Arrow.
   */
  onMoveEarlier: (() => void) | null;
  onMoveLater: (() => void) | null;
}

export interface AttachmentTrayProps {
  attachments: ComposerAttachment[];
  /** Locked composer: a drag in progress is cancelled and none can start. */
  disabled: boolean;
  /** `position` is a place among the images, counted from 0. */
  onMoveImage: (key: string, position: number) => void;
  renderPill: (pill: AttachmentTrayPill) => ReactElement;
}
