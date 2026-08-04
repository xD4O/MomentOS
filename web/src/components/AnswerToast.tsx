"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { onAnswer, type AgentAnswer } from "@/lib/answerBus";
import { heldLevels } from "@/app/live/LiveConsole";

/**
 * The text of a dispatched answer, while it is being spoken.
 *
 * It leaves five seconds after the voice stops rather than on a fixed timer,
 * because the whole point is to be readable *alongside* the speech — a
 * two-sentence forecast and a paragraph of build output take very different
 * amounts of time to say, and a fixed timer gets one of them wrong.
 *
 * Speech is detected from the agent's own output level. There is no reliable
 * "finished speaking" event across both providers, and the level is the same
 * signal the console already visualises, so it cannot disagree with what is
 * audible.
 */

/**
 * Split for the reveal: each word fades up out of its own blur, a beat after
 * the one before it.
 *
 * Whitespace is kept as its own token rather than trimmed, so the paragraph
 * still breaks and indents the way it was written — an agent's answer is
 * often a list or a command, and reflowing it into prose would lose that.
 */
function words(text: string) {
  let i = 0;
  return text.split(/(\s+)/).map((tok, k) => {
    if (!tok) return null;
    if (/^\s+$/.test(tok)) return <span key={k}>{tok}</span>;
    // Cap the stagger: a long answer should still finish arriving promptly.
    const delay = Math.min(i++ * 16, 620);
    return (
      <span
        className="w"
        key={k}
        style={{ "--d": `${delay}ms` } as React.CSSProperties}
      >
        {tok}
      </span>
    );
  });
}

const POLL_MS = 120;
/** Output level above which the agent is considered to be talking. */
const SPEAKING = 0.008;
/** Quiet for this long ends the utterance — long enough to ride out a pause. */
const SETTLE_MS = 900;
/** Linger after the voice stops. */
const AFTER_MS = 5000;
/** If it never speaks at all, do not hang about forever. */
const SILENT_MS = 12_000;
/** A long answer still has to end sometime. */
const MAX_MS = 120_000;

export default function AnswerToast() {
  const [answer, setAnswer] = useState<AgentAnswer | null>(null);
  const [shown, setShown] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const clear = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    if (poll.current) clearInterval(poll.current);
    poll.current = null;
  }, []);

  /** Fade, then unmount once the transition has actually run. */
  const dismiss = useCallback(() => {
    clear();
    setShown(false);
    timers.current.push(setTimeout(() => setAnswer(null), 420));
  }, [clear]);

  useEffect(() => {
    return onAnswer((a) => {
      clear();
      setAnswer(a);
      // Paint hidden first so the transition has somewhere to travel from.
      requestAnimationFrame(() => setShown(true));

      const opened = Date.now();
      let spoke = false;
      let quietSince = 0;

      poll.current = setInterval(() => {
        const level = heldLevels().agent;
        const t = Date.now();

        if (level > SPEAKING) {
          spoke = true;
          quietSince = 0;
        } else if (spoke && !quietSince) {
          quietSince = t;
        }

        const done =
          (spoke && quietSince && t - quietSince > SETTLE_MS) ||
          (!spoke && t - opened > SILENT_MS) ||
          t - opened > MAX_MS;

        if (!done) return;
        if (poll.current) clearInterval(poll.current);
        poll.current = null;
        timers.current.push(setTimeout(dismiss, AFTER_MS));
      }, POLL_MS);
    });
  }, [clear, dismiss]);

  useEffect(() => clear, [clear]);

  if (!answer) return null;

  return (
    <div
      className="answer-toast"
      data-shown={shown ? "1" : "0"}
      data-ok={answer.ok ? "1" : "0"}
      role="status"
      aria-live="polite"
      onClick={dismiss}
      title="Dismiss"
    >
      <div className="answer-toast-hd">
        <span className="label">{answer.agent}</span>
        <span className="answer-toast-x" aria-hidden="true">
          ✕
        </span>
      </div>
      <div className="answer-toast-body">{words(answer.text)}</div>
    </div>
  );
}
