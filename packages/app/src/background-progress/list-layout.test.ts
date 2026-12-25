import { describe, expect, it } from "vitest";
import { fitListHeight } from "./list-layout";

describe("fitListHeight", () => {
  it("leaves a list that fits alone", () => {
    expect(fitListHeight([24, 24, 24], 200)).toBe(200);
    expect(fitListHeight([100, 100], 200)).toBe(200);
  });

  it("ends a longer list in the middle of a row's first line", () => {
    expect(fitListHeight(Array(16).fill(24), 200)).toBe(7 * 24 + 12);
    expect(fitListHeight([43, 59, 43, 43, 59, 43, 43], 280)).toBe(43 + 59 + 43 + 43 + 59 + 12);
  });
});
