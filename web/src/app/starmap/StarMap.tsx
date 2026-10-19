"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CHART } from "@/lib/mood";

type Node = {
  id: string;
  name: string;
  kind: string;
  n: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
};
type Edge = { a: string; b: string; w: number };

const KIND_COLOR: Record<string, string> = {
  project: CHART.amber,
  person: CHART.cyan,
  idea: CHART.violet,
  theme: CHART.violet,
  place: CHART.green,
};
const FALLBACK = "#8A93A6"; // other / emotion — de-emphasized, legend-labeled

export default function StarMap() {
  const router = useRouter();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<Node[]>([]);
  const edgesRef = useRef<Edge[]>([]);
  const hoverRef = useRef<Node | null>(null);
  const [empty, setEmpty] = useState(false);
  // What the canvas shows, for screen readers: it is otherwise a blank image.
  const [summary, setSummary] = useState("Memory starmap");

  useEffect(() => {
    let raf = 0;
    let disposed = false;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const dpr = Math.min(devicePixelRatio || 1, 2);

    const size = () => {
      const r = canvas.parentElement!.getBoundingClientRect();
      canvas.width = r.width * dpr;
      canvas.height = r.height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size); // draw() refits the layout every frame
    ro.observe(canvas.parentElement!);

    (async () => {
      const res = await fetch("/api/constellation");
      const data = await res.json();
      if (disposed) return;
      if (!data.nodes.length) {
        setEmpty(true);
        return;
      }
      (window as unknown as { __stars?: React.RefObject<Node[]> }).__stars = nodesRef;
      nodesRef.current = data.nodes.map((n: Node) => ({ ...n, x: 0, y: 0, vx: 0, vy: 0 }));
      edgesRef.current = data.edges;
      layout(nodesRef.current, edgesRef.current);
      const top = [...nodesRef.current].sort((a, b) => b.n - a.n).slice(0, 5).map((n) => n.name);
      setSummary(
        `Memory starmap: ${nodesRef.current.length} topics, ${data.edges.length} links between ` +
          `topics that share an entry. Brightest: ${top.join(", ")}. The same topics are listed in the Catalog.`
      );
    })();

    const byId = () => new Map(nodesRef.current.map((n) => [n.id, n]));

    // Layout coordinates live in lx/ly, in a space of their own; every frame
    // maps them onto the canvas with fit(), so the map fills the frame at any
    // size and survives a resize. x/y are the on-screen positions.
    const lay = new Map<string, { lx: number; ly: number }>();

    /**
     * Fruchterman–Reingold, run once with a cooling schedule.
     *
     * The previous layout pushed every pair apart with a force that barely
     * fell off with distance, so with a hundred stars the repulsion beat the
     * pull to the centre and everything piled against the clamp at the
     * frame's edges: a rectangle of dots. Here repulsion is k²/d and pull
     * along a filament d²/k, with k from the area per star, so they balance;
     * a gentle gravity keeps unconnected clusters from drifting off.
     */
    function layout(nodes: Node[], edges: Edge[]) {
      const N = nodes.length;
      const k = Math.sqrt(1 / N) * 0.9; // unit-square layout space
      const pos = nodes.map((n, i) => {
        const a = i * 2.39996; // golden-angle spiral seed: stable per node set
        const r = 0.45 * Math.sqrt((i + 0.5) / N);
        return { x: r * Math.cos(a), y: r * Math.sin(a), dx: 0, dy: 0 };
      });
      const idx = new Map(nodes.map((n, i) => [n.id, i]));
      const ITER = 400;
      for (let it = 0; it < ITER; it++) {
        const temp = 0.08 * (1 - it / ITER) + 0.002;
        for (const p of pos) { p.dx = 0; p.dy = 0; }
        for (let i = 0; i < N; i++) {
          for (let j = i + 1; j < N; j++) {
            const a = pos[i], b = pos[j];
            const dx = a.x - b.x, dy = a.y - b.y;
            const d = Math.max(Math.hypot(dx, dy), 1e-3);
            const f = (k * k) / d / d;
            a.dx += dx * f; a.dy += dy * f;
            b.dx -= dx * f; b.dy -= dy * f;
          }
        }
        for (const e of edges) {
          const i = idx.get(e.a), j = idx.get(e.b);
          if (i == null || j == null) continue;
          const a = pos[i], b = pos[j];
          const dx = a.x - b.x, dy = a.y - b.y;
          const d = Math.max(Math.hypot(dx, dy), 1e-3);
          const f = (d / k) * (0.6 + 0.2 * Math.min(e.w, 4));
          a.dx -= dx * f; a.dy -= dy * f;
          b.dx += dx * f; b.dy += dy * f;
        }
        for (const p of pos) {
          p.dx -= p.x * 1.2 * k * 10;
          p.dy -= p.y * 1.2 * k * 10;
          const d = Math.max(Math.hypot(p.dx, p.dy), 1e-9);
          const step = Math.min(d, temp);
          p.x += (p.dx / d) * step;
          p.y += (p.dy / d) * step;
        }
      }
      nodes.forEach((n, i) => lay.set(n.id, { lx: pos[i].x, ly: pos[i].y }));
    }

    /** Map layout space onto the canvas, leaving room for labels. */
    function fit(W: number, H: number) {
      const ls = [...lay.values()];
      if (!ls.length) return;
      const xs = ls.map((l) => l.lx), ys = ls.map((l) => l.ly);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const padX = Math.min(70, W * 0.12), padTop = 30, padBottom = 18;
      const sx = (W - 2 * padX) / Math.max(x1 - x0, 1e-6);
      const sy = (H - padTop - padBottom) / Math.max(y1 - y0, 1e-6);
      for (const n of nodesRef.current) {
        const l = lay.get(n.id);
        if (!l) continue;
        n.x = padX + (l.lx - x0) * sx;
        n.y = padTop + (l.ly - y0) * sy;
      }
    }

    const draw = (t: number) => {
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      ctx.clearRect(0, 0, W, H);
      fit(W, H);
      const map = byId();
      // Ambient twinkle and a small drift, as a drawing offset only: moving
      // the stars themselves walked them off their places over time.
      const at = (n: Node) => ({
        x: n.x + Math.sin(t / 4600 + n.n + n.y * 0.013) * 1.5,
        y: n.y + Math.cos(t / 5200 + n.x * 0.011) * 1.2,
      });

      for (const e of edgesRef.current) {
        const a = map.get(e.a), b = map.get(e.b);
        if (!a || !b) continue;
        const hover = hoverRef.current;
        const lit = hover && (hover.id === e.a || hover.id === e.b);
        ctx.globalAlpha = lit ? 0.5 : Math.min(0.28, 0.07 + e.w * 0.05);
        ctx.strokeStyle = lit ? "#FFB454" : "#59D2DE";
        ctx.lineWidth = lit ? 1.2 : 0.6;
        const pa = at(a), pb = at(b);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      const hover = hoverRef.current;
      const labels: { n: Node; x: number; y: number; r: number }[] = [];
      for (const n of nodesRef.current) {
        const color = KIND_COLOR[n.kind] ?? FALLBACK;
        const r = 3 + Math.sqrt(n.n) * 2.6;
        const p = at(n);
        const tw = 0.75 + 0.25 * Math.sin(t / 900 + n.x);
        ctx.globalAlpha = 0.16 * tw;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 3, 0, 7);
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, 7);
        ctx.fill();
        if (n.n >= 2 || hover?.id === n.id) labels.push({ n, x: p.x, y: p.y, r });
      }

      // Labels: biggest stars first, kept inside the frame, and skipped where
      // they would overlap one already drawn. The hovered star always gets one.
      ctx.font = "11px ui-monospace, monospace";
      ctx.textAlign = "center";
      labels.sort((a, b) => Number(b.n.id === hover?.id) - Number(a.n.id === hover?.id) || b.n.n - a.n.n);
      const placed: [number, number, number, number][] = [];
      for (const l of labels) {
        const w = ctx.measureText(l.n.name).width;
        const cx = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, l.x));
        const isHover = l.n.id === hover?.id;
        const boxAt = (cy: number): [number, number, number, number] => [cx - w / 2 - 5, cy - 11, cx + w / 2 + 5, cy + 4];
        const free = (b: [number, number, number, number]) =>
          !placed.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
        // Above the star if there is room, else below it, else not at all.
        const above = Math.max(12, l.y - l.r - 7);
        const below = Math.min(H - 4, l.y + l.r + 14);
        const cy = isHover || free(boxAt(above)) ? above : free(boxAt(below)) ? below : null;
        if (cy == null) continue;
        placed.push(boxAt(cy));
        // A dark halo keeps a label readable where it crosses other stars.
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#07090D";
        ctx.strokeText(l.n.name, cx, cy);
        ctx.globalAlpha = isHover ? 1 : 0.8;
        ctx.fillStyle = isHover ? "#EAF0F6" : "#8A93A6";
        ctx.fillText(l.n.name, cx, cy);
      }
      ctx.globalAlpha = 1;
    };

    const loop = (t: number) => {
      draw(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const near = (mx: number, my: number) => {
      let best: Node | null = null;
      let bd = 22;
      for (const n of nodesRef.current) {
        const d = Math.hypot(n.x - mx, n.y - my);
        if (d < bd) { bd = d; best = n; }
      }
      return best;
    };
    const onMove = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      hoverRef.current = near(e.clientX - r.left, e.clientY - r.top);
      canvas.style.cursor = hoverRef.current ? "pointer" : "default";
    };
    const onClick = () => {
      if (hoverRef.current) router.push(`/catalog/${hoverRef.current.id}`);
    };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("click", onClick);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("click", onClick);
    };
  }, [router]);

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Memory Starmap</h1>
        <span className="sub">
          every concept a star · shared entries draw the filaments · click to open
        </span>
      </div>
      <div
        className="starfield relative overflow-hidden"
        style={{ height: "68vh", background: "#07090D" }}
      >
        <canvas ref={canvasRef} className="h-full w-full" role="img" aria-label={summary} />
        {empty && (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="label">The sky is empty — concepts appear as entries are indexed.</p>
          </div>
        )}
      </div>
      <div className="cal-legend mt-3">
        <span><span style={{ color: CHART.amber }}>●</span> projects</span>
        <span><span style={{ color: CHART.cyan }}>●</span> people</span>
        <span><span style={{ color: CHART.violet }}>●</span> ideas &amp; themes</span>
        <span><span style={{ color: CHART.green }}>●</span> places</span>
        <span><span style={{ color: FALLBACK }}>●</span> other</span>
        <span className="ml-auto">star size = entries touched</span>
        <Link href="/catalog">as a list →</Link>
      </div>
    </div>
  );
}
