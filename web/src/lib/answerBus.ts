"use client";

/**
 * Answers coming back from a dispatched agent, for anything that wants to
 * show them.
 *
 * The answer is spoken — that part already works — but speech is gone the
 * moment it lands, and a dispatched answer is usually the one thing in a
 * conversation worth reading twice: a forecast, a version number, a command.
 * This carries the text alongside the voice.
 *
 * A plain event rather than a parked one: unlike a voice command, an answer
 * has no view it needs to reach, and a stale one surfacing later would be
 * worse than not showing it at all.
 */

export type AgentAnswer = {
  id: string;
  agent: string;
  text: string;
  ok: boolean;
};

const EVENT = "momentos:agent-answer";

export function emitAnswer(answer: AgentAnswer) {
  try {
    window.dispatchEvent(new CustomEvent<AgentAnswer>(EVENT, { detail: answer }));
  } catch {
    /* no window — nothing is listening anyway */
  }
}

export function onAnswer(fn: (a: AgentAnswer) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<AgentAnswer>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
