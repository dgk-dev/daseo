import type { ImageAttachment } from "@/composer/types";
import type { WorkspaceFileDragPayload } from "@/attachments/workspace-file-drag";

export interface DroppedFileItem {
  kind: "web-file";
  file: File;
}
export interface DroppedPathItem {
  kind: "desktop-path";
  path: string;
}
export type DroppedItem = DroppedFileItem | DroppedPathItem;

/** The images of one drop that could be imported, in drop order. */
export interface DroppedImages {
  images: ImageAttachment[];
  /** Why the others are missing; null when none is. */
  error: AggregateError | null;
}

/**
 * What a consumer (e.g. a composer) registers to receive files dropped onto the
 * surrounding FileDropZone. Raster images arrive via `onImages`, called at the drop with
 * the import still running, so the consumer can keep its place and hold Send meanwhile;
 * everything else arrives raw via `onGenericFiles`.
 */
export interface FileDropSink {
  onImages: (batch: Promise<DroppedImages>) => void;
  onGenericFiles?: (items: DroppedItem[]) => void;
  onWorkspaceFile?: (payload: WorkspaceFileDragPayload) => void;
}
