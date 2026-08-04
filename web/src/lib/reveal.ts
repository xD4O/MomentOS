import type { CSSProperties } from "react";

/**
 * Where a line sits in a list's reveal.
 *
 * Output that arrives in one response still reads as a sequence, so it is
 * dealt out in reading order rather than appearing as a block. Pair with the
 * `reveal` class on the container and `rl` on each line; see globals.css for
 * why it is an animation and not a transition.
 *
 * Positions are meant to be computed from the counts above a line rather than
 * from a running counter, so a render stays pure — the React Compiler rules
 * in this project reject the counter form.
 *
 * The cascade is capped. A search returning forty hits should still finish
 * arriving in about a second; without the cap the last row would wait two and
 * a half seconds, by which time it reads as a bug rather than an effect.
 */
export function rl(n: number, step = 45, cap = 1000): CSSProperties {
  return { "--d": `${Math.min(Math.max(n, 0) * step, cap)}ms` } as CSSProperties;
}
