import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  closestCenter,
  DndContext,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AttachmentDropSlot } from "@/components/attachment-pill";
import { getDragActivationConstraints } from "@/components/drag-reorder";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { getImageNumbers, getReorderableImageKeys, moveImageEntry } from "./image-order";
import type { TraySlot } from "./tray-geometry";
import type { AttachmentTrayProps } from "./tray.types";

const ACTIVATION = getDragActivationConstraints(true, {
  movementDistance: 6,
  touchHoldDelayMs: 180,
  touchHoldTolerance: 8,
});

// The pill's own label carries its number, so the drag library stays silent: its messages would
// read out attachment ids.
const SILENT_ANNOUNCEMENTS: Announcements = {
  onDragStart: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
};
const ACCESSIBILITY = {
  announcements: SILENT_ANNOUNCEMENTS,
  screenReaderInstructions: { draggable: "" },
};

interface TrayDrag {
  activeKey: string;
  overKey: string;
  slot: TraySlot;
}

interface SortableImageProps {
  sortKey: string;
  position: number;
  disabled: boolean;
  onNode: (key: string, node: HTMLElement | null) => void;
  onMoveImage: AttachmentTrayProps["onMoveImage"];
  children: ReactElement;
}

function SortableImage({
  sortKey,
  position,
  disabled,
  onNode,
  onMoveImage,
  children,
}: SortableImageProps) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortKey,
    disabled,
  });
  const handleRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      onNode(sortKey, node);
    },
    [onNode, setNodeRef, sortKey],
  );
  // Shift+Arrow moves the focused image. dnd-kit's keyboard sensor is not used: it starts on
  // Enter and Space, which open the image.
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;
      onMoveImage(sortKey, event.key === "ArrowLeft" ? position - 1 : position + 1);
    },
    [disabled, onMoveImage, position, sortKey],
  );
  const style = useMemo(
    () => ({
      transform: CSS.Translate.toString(transform),
      transition,
      zIndex: isDragging ? 2 : undefined,
    }),
    [isDragging, transform, transition],
  );
  return (
    <div ref={handleRef} style={style} onKeyDown={handleKeyDown} {...listeners}>
      {children}
    </div>
  );
}

/**
 * Daseo delta 181: the composer's attachments, wrapping over rows, with images that reorder by
 * drag. Only images are sortable and they are all the same size, so the others never move. The
 * list stays as it is until the drop; the numbers show the order the drop would give.
 */
export function AttachmentTray({
  attachments,
  disabled,
  onMoveImage,
  renderPill,
}: AttachmentTrayProps) {
  const [dragState, setDrag] = useState<TrayDrag | null>(null);
  const [contextGeneration, setContextGeneration] = useState(0);
  const nodesRef = useRef(new Map<string, HTMLElement>());
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: ACTIVATION.mouse }),
    useSensor(TouchSensor, { activationConstraint: ACTIVATION.touch }),
  );

  const keys = useMemo(() => getReorderableImageKeys(attachments), [attachments]);
  const imageKeys = useMemo(() => keys.filter((key) => key !== null), [keys]);
  // An image removed or replaced under the pointer ends its drag.
  const drag = dragState && imageKeys.includes(dragState.activeKey) ? dragState : null;

  // dnd-kit cannot cancel a drag from outside; a new context drops the one in progress.
  const isDraggingRef = useRef(false);
  isDraggingRef.current = dragState !== null;
  useEffect(() => {
    if (!disabled || !isDraggingRef.current) return;
    setDrag(null);
    setContextGeneration((generation) => generation + 1);
  }, [disabled]);

  const handleNode = useCallback((key: string, node: HTMLElement | null) => {
    if (node) nodesRef.current.set(key, node);
    else nodesRef.current.delete(key);
  }, []);

  const trackDrag = useCallback((event: DragStartEvent | DragOverEvent) => {
    const activeKey = String(event.active.id);
    const overKey = "over" in event && event.over ? String(event.over.id) : activeKey;
    // Offsets ignore the transforms of a drag, so this is the place in the settled layout.
    const node = nodesRef.current.get(overKey);
    if (!node) return;
    setDrag({
      activeKey,
      overKey,
      slot: {
        x: node.offsetLeft,
        y: node.offsetTop,
        width: node.offsetWidth,
        height: node.offsetHeight,
      },
    });
  }, []);
  const clearDrag = useCallback(() => setDrag(null), []);
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDrag(null);
      const position = event.over ? imageKeys.indexOf(String(event.over.id)) : -1;
      if (!disabled && position >= 0) onMoveImage(String(event.active.id), position);
    },
    [disabled, imageKeys, onMoveImage],
  );

  const numberByKey = useMemo(() => {
    const position = drag ? imageKeys.indexOf(drag.overKey) : -1;
    const isMoved = drag !== null && position >= 0;
    const shown = isMoved
      ? moveImageEntry(attachments, keys, drag.activeKey, position)
      : attachments;
    const shownKeys = isMoved ? moveImageEntry(keys, keys, drag.activeKey, position) : keys;
    const numbers = getImageNumbers(shown);
    // Non-image attachments keep their index, so they are looked up by it.
    return new Map(shownKeys.map((key, index) => [key ?? index, numbers[index]] as const));
  }, [attachments, drag, imageKeys, keys]);

  return (
    <DndContext
      key={contextGeneration}
      sensors={sensors}
      collisionDetection={closestCenter}
      autoScroll={false}
      accessibility={ACCESSIBILITY}
      onDragStart={trackDrag}
      onDragOver={trackDrag}
      onDragCancel={clearDrag}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={imageKeys} strategy={rectSortingStrategy}>
        <View style={styles.tray} testID="composer-attachment-tray">
          {drag ? (
            <View
              style={[
                styles.slot,
                inlineUnistylesStyle({
                  left: drag.slot.x,
                  top: drag.slot.y,
                  width: drag.slot.width,
                  height: drag.slot.height,
                }),
              ]}
              pointerEvents="none"
            >
              <AttachmentDropSlot />
            </View>
          ) : null}
          {attachments.map((attachment, index) => {
            const key = keys[index];
            const pill = renderPill({
              attachment,
              index,
              imageNumber: numberByKey.get(key ?? index) ?? null,
              isLifted: key !== null && drag?.activeKey === key,
              onMoveEarlier: null,
              onMoveLater: null,
            });
            if (key === null) return pill;
            return (
              <SortableImage
                key={`image:${key}`}
                sortKey={key}
                position={imageKeys.indexOf(key)}
                disabled={disabled || imageKeys.length < 2}
                onNode={handleNode}
                onMoveImage={onMoveImage}
              >
                {pill}
              </SortableImage>
            );
          })}
        </View>
      </SortableContext>
    </DndContext>
  );
}

const styles = StyleSheet.create((theme) => ({
  tray: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  slot: {
    position: "absolute",
  },
}));
