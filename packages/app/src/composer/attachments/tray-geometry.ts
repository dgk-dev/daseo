/** The places images can take in the tray, in image order, relative to the tray. */
export interface TraySlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Half the tray's gap, so a finger between two images picks the nearer one. */
const TOUCH_SLOP = 4;
/** The remove button covers the slot's top-left corner; a press there is never a drag. */
const REMOVE_CORNER = 16;

export function findTouchedSlot(slots: readonly TraySlot[], x: number, y: number): number {
  "worklet";
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index];
    if (!slot) continue;
    const dx = x - slot.x;
    const dy = y - slot.y;
    if (dx < REMOVE_CORNER && dy < REMOVE_CORNER) continue;
    if (
      dx >= -TOUCH_SLOP &&
      dy >= -TOUCH_SLOP &&
      dx <= slot.width + TOUCH_SLOP &&
      dy <= slot.height + TOUCH_SLOP
    ) {
      return index;
    }
  }
  return -1;
}

/** The slot whose top-left corner is nearest to the dragged image's, across rows. */
export function findNearestSlot(slots: readonly TraySlot[], x: number, y: number): number {
  "worklet";
  let nearest = -1;
  let nearestDistance = Infinity;
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index];
    if (!slot) continue;
    const distance = (x - slot.x) ** 2 + (y - slot.y) ** 2;
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
}
