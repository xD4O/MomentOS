import { NextRequest } from "next/server";
import { capture, validId, terminalEnabled } from "@/lib/terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The screen, streamed.
 *
 * Server-sent events rather than a WebSocket, and not by preference: the
 * tailnet proxies only `/` to this application, the worker's HTTP server has
 * no upgrade support, and Next's route handlers cannot upgrade a connection
 * either. Coming through Next is what keeps the terminal behind the same
 * cookie as everything else, which is worth more here than the milliseconds.
 *
 * What is sent is a whole screen, not a diff. tmux has already interpreted the
 * escape sequences into a grid, so a frame is self-describing: a client that
 * connects mid-session sees the current state immediately, and a dropped frame
 * costs nothing because the next one is complete.
 */

/** Poll while something is happening… */
const FAST_MS = 90;
/** …and back off when it is not, so an idle session costs almost nothing. */
const IDLE_MS = 500;
/** How long after the last change to keep polling fast. */
const HOT_MS = 3000;
/** Comment frames keep intermediaries from closing an idle stream. */
const BEAT_MS = 15_000;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await terminalEnabled()))
    return new Response("terminal disabled", { status: 403 });
  const { id } = await params;
  if (!validId(id)) return new Response("bad id", { status: 400 });

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      let lastPaint = "";
      let lastChange = Date.now();
      let lastBeat = Date.now();

      const send = (event: string, payload: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
        );
      };

      const stop = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        try {
          controller.close();
        } catch {
          /* already closed by the client going away */
        }
      };

      req.signal.addEventListener("abort", stop);

      const tick = async () => {
        if (closed) return;
        try {
          const screen = await capture(id);
          if (!screen) {
            send("gone", { id });
            stop();
            return;
          }

          // Cursor is part of the frame's identity: a bare cursor move is the
          // only visible change while someone arrows along a line.
          const paint = `${screen.cx},${screen.cy},${screen.cols},${screen.rows},${screen.alive}\n${screen.lines.join("\n")}`;
          const now = Date.now();

          if (paint !== lastPaint) {
            lastPaint = paint;
            lastChange = now;
            lastBeat = now;
            send("screen", screen);
          } else if (now - lastBeat > BEAT_MS) {
            lastBeat = now;
            controller.enqueue(encoder.encode(": beat\n\n"));
          }

          timer = setTimeout(tick, now - lastChange < HOT_MS ? FAST_MS : IDLE_MS);
        } catch {
          stop();
        }
      };

      void tick();
    },
    cancel() {
      closed = true;
      if (timer) clearTimeout(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx and friends buffer SSE into uselessness without this
      "X-Accel-Buffering": "no",
    },
  });
}
