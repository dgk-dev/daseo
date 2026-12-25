import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { StyleSheet as RNStyleSheet, View, type LayoutChangeEvent } from "react-native";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { AttachmentDragPreview, AttachmentDropSlot } from "@/components/attachment-pill";
import { useStableEvent } from "@/hooks/use-stable-event";
import { getImageNumbers, getReorderableImageKeys, moveImageEntry } from "./image-order";
import { findNearestSlot, findTouchedSlot, type TraySlot } from "./tray-geometry";
import type { AttachmentTrayProps } from "./tray.types";

const LONG_PRESS_MS = 220;
const SETTLE_MS = 140;
const LIFTED_SCALE = 1.08;
const SLOT_TRANSITION = LinearTransition.duration(SETTLE_MS);

/**
 * `pressed`: a finger is on the image, its preview is mounted unseen so the picture is ready when
 * the hold becomes a drag. `dragging`: the image shows at `position`.
 */
interface TrayDrag {
  phase: "pressed" | "dragging";
  key: string;
  position: number;
}

interface ImageCellProps {
  isAnimated: boolean;
  isDragged: boolean;
  position: number;
  onSlotLayout: (position: number, slot: TraySlot) => void;
  children: ReactElement;
}

function ImageCell({ isAnimated, isDragged, position, onSlotLayout, children }: ImageCellProps) {
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => onSlotLayout(position, event.nativeEvent.layout),
    [onSlotLayout, position],
  );
  return (
    <Animated.View layout={isAnimated ? SLOT_TRANSITION : undefined} onLayout={handleLayout}>
      <View style={isDragged ? staticStyles.hidden : undefined}>{children}</View>
      {isDragged ? <AttachmentDropSlot /> : null}
    </Animated.View>
  );
}

/**
 * Daseo delta 181: the composer's attachments, wrapping over rows, with images that reorder by a
 * long press and a drag. While dragging, the tray itself is laid out in the order the drop would
 * give and a preview follows the finger, so the drop changes nothing on screen. One gesture on the
 * tray, not one per image: an image that moves or goes away cannot take the touch with it.
 */
export function AttachmentTray({
  attachments,
  disabled,
  onMoveImage,
  renderPill,
}: AttachmentTrayProps) {
  const [dragState, setDrag] = useState<TrayDrag | null>(null);
  const keys = useMemo(() => getReorderableImageKeys(attachments), [attachments]);
  const imageKeys = useMemo(() => keys.filter((key) => key !== null), [keys]);
  // An image removed or replaced under the finger ends its drag.
  const drag = dragState && imageKeys.includes(dragState.key) ? dragState : null;
  const isDragging = drag?.phase === "dragging";

  const slotsRef = useRef<TraySlot[]>([]);
  const slots = useSharedValue<TraySlot[]>([]);
  /** The preview is out: from the start of a drag until it has settled in its slot. */
  const isActive = useSharedValue(false);
  /** The current gesture became a drag; one that comes during the settle never does. */
  const isStarted = useSharedValue(false);
  const origin = useSharedValue(-1);
  const target = useSharedValue(-1);
  const grabX = useSharedValue(0);
  const grabY = useSharedValue(0);
  const previewX = useSharedValue(0);
  const previewY = useSharedValue(0);
  const previewScale = useSharedValue(1);
  const previewOpacity = useSharedValue(0);

  const handleSlotLayout = useCallback(
    (position: number, slot: TraySlot) => {
      const next = [...slotsRef.current];
      next[position] = slot;
      slotsRef.current = next;
      slots.value = next;
    },
    [slots],
  );
  useEffect(() => {
    if (slotsRef.current.length <= imageKeys.length) return;
    slotsRef.current = slotsRef.current.slice(0, imageKeys.length);
    slots.value = slotsRef.current;
  }, [imageKeys.length, slots]);

  // The pressed image, not read from the state: after a busy moment on the JS thread everything
  // from the press to the drop arrives at once, before any render.
  const pressedKeyRef = useRef<string | null>(null);
  const showDrag = (phase: TrayDrag["phase"], position: number) => {
    const key = pressedKeyRef.current;
    setDrag(key ? { phase, key, position } : null);
  };
  const press = useStableEvent((position: number) => {
    pressedKeyRef.current = imageKeys[position] ?? null;
    showDrag("pressed", position);
  });
  const pickUp = useStableEvent((position: number) => {
    void Haptics.selectionAsync().catch(() => {});
    showDrag("dragging", position);
  });
  const moveTo = useStableEvent((position: number) => showDrag("dragging", position));
  const drop = useStableEvent((position: number, isDropped: boolean) => {
    showDrag("dragging", position);
    const key = pressedKeyRef.current;
    const current = key ? imageKeys.indexOf(key) : -1;
    if (!key || current < 0 || current === position) return;
    if (isDropped && !disabled) onMoveImage(key, position);
  });
  const clear = useStableEvent(() => {
    pressedKeyRef.current = null;
    setDrag(null);
  });

  const canReorder = !disabled && imageKeys.length > 1;
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        // Turning it off cancels a drag in progress.
        .enabled(canReorder)
        .maxPointers(1)
        .activateAfterLongPress(LONG_PRESS_MS)
        .onTouchesDown((event, manager) => {
          if (event.numberOfTouches > 1) return;
          const touch = event.changedTouches[0];
          const index =
            touch && !isActive.value ? findTouchedSlot(slots.value, touch.x, touch.y) : -1;
          const slot = slots.value[index];
          if (!touch || !slot) {
            manager.fail();
            return;
          }
          origin.value = index;
          target.value = index;
          grabX.value = touch.x - slot.x;
          grabY.value = touch.y - slot.y;
          previewX.value = slot.x;
          previewY.value = slot.y;
          previewOpacity.value = 0;
          scheduleOnRN(press, index);
        })
        .onStart(() => {
          isActive.value = true;
          isStarted.value = true;
          previewOpacity.value = 1;
          previewScale.value = withTiming(LIFTED_SCALE, { duration: SETTLE_MS });
          scheduleOnRN(pickUp, origin.value);
        })
        .onUpdate((event) => {
          previewX.value = event.x - grabX.value;
          previewY.value = event.y - grabY.value;
          const nearest = findNearestSlot(slots.value, previewX.value, previewY.value);
          if (nearest < 0 || nearest === target.value) return;
          target.value = nearest;
          scheduleOnRN(moveTo, nearest);
        })
        .onFinalize((_event, isDropped) => {
          if (!isStarted.value) {
            // A touch during the settle: the drag before it clears itself.
            if (!isActive.value) scheduleOnRN(clear);
            return;
          }
          isStarted.value = false;
          const position = isDropped ? target.value : origin.value;
          scheduleOnRN(drop, position, isDropped);
          const slot = slots.value[position];
          const timing = { duration: SETTLE_MS };
          previewScale.value = withTiming(1, timing);
          previewX.value = withTiming(slot?.x ?? previewX.value, timing);
          previewY.value = withTiming(slot?.y ?? previewY.value, timing, () => {
            isActive.value = false;
            // The preview stays opaque until `clear` unmounts it: the same commit shows the image
            // in its slot, so no frame is without it.
            scheduleOnRN(clear);
          });
        }),
    [
      canReorder,
      clear,
      drop,
      grabX,
      grabY,
      isActive,
      isStarted,
      moveTo,
      origin,
      pickUp,
      press,
      previewOpacity,
      previewScale,
      previewX,
      previewY,
      slots,
      target,
    ],
  );

  const previewStyle = useAnimatedStyle(() => ({
    opacity: previewOpacity.value,
    transform: [
      { translateX: previewX.value },
      { translateY: previewY.value },
      { scale: previewScale.value },
    ],
  }));

  const shown = isDragging
    ? moveImageEntry(attachments, keys, drag.key, drag.position)
    : attachments;
  const shownKeys = isDragging ? moveImageEntry(keys, keys, drag.key, drag.position) : keys;
  const numbers = getImageNumbers(shown);
  const dragged = drag ? attachments[keys.indexOf(drag.key)] : undefined;
  const draggedNumber = drag ? (numbers[shownKeys.indexOf(drag.key)] ?? null) : null;
  let position = -1;

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.tray} collapsable={false} testID="composer-attachment-tray">
        {shown.map((attachment, shownIndex) => {
          const key = shownKeys[shownIndex];
          if (key === null) {
            return renderPill({
              attachment,
              index: shownIndex,
              imageNumber: numbers[shownIndex],
              isLifted: false,
              onMoveEarlier: null,
              onMoveLater: null,
            });
          }
          position += 1;
          const cellPosition = position;
          return (
            <ImageCell
              key={`image:${key}`}
              isAnimated={isDragging && drag.key !== key}
              isDragged={isDragging && drag.key === key}
              position={cellPosition}
              onSlotLayout={handleSlotLayout}
            >
              {renderPill({
                attachment,
                index: keys.indexOf(key),
                imageNumber: numbers[shownIndex],
                isLifted: false,
                onMoveEarlier:
                  canReorder && cellPosition > 0 ? () => onMoveImage(key, cellPosition - 1) : null,
                onMoveLater:
                  canReorder && cellPosition < imageKeys.length - 1
                    ? () => onMoveImage(key, cellPosition + 1)
                    : null,
              })}
            </ImageCell>
          );
        })}
        {dragged?.kind === "image" ? (
          <Animated.View style={[staticStyles.preview, previewStyle]} pointerEvents="none">
            <AttachmentDragPreview metadata={dragged.metadata} imageNumber={draggedNumber} />
          </Animated.View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create((theme) => ({
  tray: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
}));

// Reanimated patches these nodes; themed Unistyles styles stay on the views inside them.
const staticStyles = RNStyleSheet.create({
  hidden: { opacity: 0 },
  preview: { position: "absolute", left: 0, top: 0, zIndex: 2 },
});
