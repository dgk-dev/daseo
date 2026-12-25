import { describe, expect, it } from "vitest";
import { findNearestSlot, findTouchedSlot, type TraySlot } from "./tray-geometry";

// Two rows of three 50 px images with an 8 px gap.
const slots: TraySlot[] = [0, 1, 2, 3, 4, 5].map((index) => ({
  x: (index % 3) * 58,
  y: Math.floor(index / 3) * 58,
  width: 50,
  height: 50,
}));

describe("findTouchedSlot", () => {
  it("finds the image under the finger, in any row", () => {
    expect(findTouchedSlot(slots, 30, 30)).toBe(0);
    expect(findTouchedSlot(slots, 58 + 25, 58 + 25)).toBe(4);
  });

  it("leaves the remove button and the space beside the images alone", () => {
    expect(findTouchedSlot(slots, 58 + 4, 4)).toBe(-1);
    expect(findTouchedSlot(slots, 300, 30)).toBe(-1);
  });
});

describe("findNearestSlot", () => {
  it("follows the dragged image across rows", () => {
    expect(findNearestSlot(slots, 110, 62)).toBe(5);
    expect(findNearestSlot(slots, 3, 20)).toBe(0);
  });

  it("clamps to the closest image outside the tray", () => {
    expect(findNearestSlot(slots, 900, 900)).toBe(5);
    expect(findNearestSlot([], 0, 0)).toBe(-1);
  });
});
