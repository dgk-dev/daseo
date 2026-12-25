/** The waits and the subagents track open to this height, then scroll. */
export const WORK_LIST_MAX_HEIGHT = 200;
/** The same with stacked rows, which are two to three lines tall. */
export const WORK_LIST_STACKED_MAX_HEIGHT = 280;
/** Narrower than this a row's facts go under its name. */
export const WORK_LIST_STACKED_BELOW = 600;

/** A row's first line, the whole row when it is not stacked. */
export const WAIT_LINE_HEIGHT = 24;

/**
 * The height of an opened list: `maxHeight` while its rows fit, otherwise the most that ends in the
 * middle of a row's first line. Half a line of text shows that the list goes on; an edge between
 * two rows, or between a stacked row's name and its facts, looks like its end.
 */
export function fitListHeight(rowHeights: readonly number[], maxHeight: number): number {
  let top = 0;
  let cut = maxHeight;
  for (const height of rowHeights) {
    const middle = top + WAIT_LINE_HEIGHT / 2;
    if (middle <= maxHeight) cut = middle;
    top += height;
  }
  return top <= maxHeight ? maxHeight : cut;
}

// The parts of a wait's line that are not text, for its styles and for what fits beside them.
export const WAIT_LINE_GLYPH_WIDTH = 14;
export const WAIT_LINE_GAP = 8;
/** The count of further waits never gives way to the output line. */
export const WAIT_LINE_TAIL_MIN_WIDTH = 24;
