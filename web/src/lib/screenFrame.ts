/**
 * Turn a captured tmux screen into one frame of terminal output.
 *
 * The subtlety that made every keystroke look like a newline: a line break
 * written *after* the last row scrolls the viewport, because the cursor is
 * already on the bottom line and there is nowhere below it to go. Emitting one
 * break per row means every repaint scrolls by one, and since a repaint
 * follows every keypress, typing appeared to insert a blank line each time.
 *
 * So breaks go *between* rows, never after the last one.
 *
 * Each row is followed by an erase-to-end-of-line, because tmux strips trailing
 * blanks and a shorter row would otherwise leave the tail of whatever was
 * underneath it. The erase-below at the end covers the case where the emulator
 * has more rows than tmux sent.
 */

export type Frame = {
  lines: string[];
  cx: number;
  cy: number;
};

export function buildFrame({ lines, cx, cy }: Frame): string {
  return (
    // hide the cursor for the repaint so it is not seen skating across the grid
    "\x1b[?25l" +
    // home
    "\x1b[H" +
    lines.map((l) => `${l}\x1b[K`).join("\r\n") +
    // clear anything below what tmux sent
    "\x1b[J" +
    // tmux reports where the cursor belongs; the repaint has just moved ours
    `\x1b[${Math.max(1, cy + 1)};${Math.max(1, cx + 1)}H` +
    "\x1b[?25h"
  );
}

/** Line breaks in a frame — one fewer than the number of rows, always. */
export function breaksIn(frame: string): number {
  return (frame.match(/\r\n/g) ?? []).length;
}
