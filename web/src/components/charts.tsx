"use client";

import { Fragment, useState } from "react";
import { VALENCE_COLOR, valence } from "@/lib/mood";

type Tip = { x: number; y: number; lines: string[] } | null;

function Tooltip({ tip }: { tip: Tip }) {
  if (!tip) return null;
  return (
    <div
      className="mono pointer-events-none absolute z-10 px-2.5 py-1.5 text-xs"
      style={{
        left: tip.x,
        top: tip.y,
        transform: "translate(-50%, -110%)",
        background: "rgba(7,9,13,.95)",
        border: "1px solid var(--line)",
        color: "var(--text-bright)",
        whiteSpace: "nowrap",
      }}
    >
      {tip.lines.map((l, i) => (
        <div key={i} style={i > 0 ? { color: "var(--dim)" } : undefined}>{l}</div>
      ))}
    </div>
  );
}

export function DayBars({
  data,
  color,
  unit,
}: {
  data: { day: string; value: number }[];
  color: string;
  unit: string;
}) {
  const [tip, setTip] = useState<Tip>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const maxIdx = data.findIndex((d) => d.value === max);

  return (
    <div className="relative">
      <Tooltip tip={tip} />
      <div
        className="flex h-28 items-end gap-[2px] border-b pb-px"
        style={{ borderColor: "var(--line-dim)" }}
        onMouseLeave={() => setTip(null)}
      >
        {data.map((d, i) => (
          <div
            key={d.day}
            className="relative flex-1"
            style={{ height: "100%", display: "flex", alignItems: "flex-end" }}
            onMouseMove={(e) => {
              const r = e.currentTarget.parentElement!.getBoundingClientRect();
              setTip({
                x: e.clientX - r.left,
                y: e.clientY - r.top,
                lines: [`${d.value} ${unit}`, d.day],
              });
            }}
          >
            <div
              className="w-full"
              style={{
                height: `${(d.value / max) * 100}%`,
                minHeight: d.value > 0 ? 3 : 0,
                background: color,
                borderRadius: "4px 4px 0 0",
              }}
            />
            {i === maxIdx && d.value > 0 && (
              <span
                className="mono absolute -top-4 left-1/2 -translate-x-1/2 text-[0.6rem]"
                style={{ color: "var(--dim)" }}
              >
                {d.value}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="label mt-1 flex justify-between" style={{ fontSize: ".58rem" }}>
        <span>{data[0]?.day.slice(5)}</span>
        <span>{data[data.length - 1]?.day.slice(5)}</span>
      </div>
    </div>
  );
}

export function MoodStrip({
  data,
}: {
  data: { day: string; mood: string | null; provisional?: boolean }[];
}) {
  const [tip, setTip] = useState<Tip>(null);
  return (
    <div className="relative">
      <Tooltip tip={tip} />
      <div className="flex items-center gap-[3px]" onMouseLeave={() => setTip(null)}>
        {data.map((d) => (
          <span
            key={d.day}
            className="h-3.5 flex-1"
            style={{
              background: d.mood ? VALENCE_COLOR[valence(d.mood)] : "transparent",
              border: d.mood ? "none" : "1px solid var(--line-dim)",
              borderRadius: 2,
              opacity: d.provisional ? 0.55 : 1,
              minWidth: 6,
            }}
            onMouseMove={(e) => {
              const r = e.currentTarget.parentElement!.getBoundingClientRect();
              setTip({
                x: e.clientX - r.left,
                y: e.clientY - r.top - 6,
                lines: [
                  d.mood ? d.mood + (d.provisional ? " (so far)" : "") : "no entry",
                  d.day,
                ],
              });
            }}
          />
        ))}
      </div>
      <div className="label mt-2 flex gap-4" style={{ fontSize: ".58rem" }}>
        <span><span style={{ color: VALENCE_COLOR.positive }}>■</span> positive</span>
        <span><span style={{ color: VALENCE_COLOR.neutral }}>■</span> neutral / reflective</span>
        <span><span style={{ color: VALENCE_COLOR.negative }}>■</span> heavy</span>
        <span>hover for the word</span>
      </div>
    </div>
  );
}

export function HBars({
  data,
  color,
  onClickHref,
}: {
  data: { label: string; value: number; href?: string }[];
  color: string;
  onClickHref?: boolean;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex flex-col gap-1.5">
      {data.map((d) => (
        <a
          key={d.label}
          href={onClickHref ? d.href : undefined}
          className="group flex items-center gap-3"
          style={{ textDecoration: "none", border: "none" }}
        >
          <span
            className="w-36 truncate text-right text-sm"
            style={{ color: "var(--text)" }}
          >
            {d.label}
          </span>
          <span className="relative h-3.5 flex-1">
            <span
              className="absolute left-0 top-0 h-full group-hover:opacity-80"
              style={{
                width: `${(d.value / max) * 100}%`,
                background: color,
                borderRadius: "0 4px 4px 0",
                minWidth: 3,
              }}
            />
          </span>
          <span className="mono w-6 text-xs" style={{ color: "var(--dim)" }}>
            {d.value}
          </span>
        </a>
      ))}
    </div>
  );
}

/** Shade for a count: empty, then three steps up to the busiest cell. */
function shade(n: number, max: number, color: string) {
  if (n <= 0) return "transparent";
  const step = max <= 1 ? 1 : Math.ceil((n / max) * 3) / 3;
  return `color-mix(in srgb, ${color} ${Math.round(35 + step * 65)}%, transparent)`;
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Every day since the journal started, a column per week.
 *
 * Shows rhythm without keeping score: a gap is just an empty square, not a
 * broken streak.
 */
export function CalendarHeat({
  days,
  color,
}: {
  /** Consecutive days, starting on a Monday. */
  days: { day: string; entries: number; minutes: number; future?: boolean }[];
  color: string;
}) {
  const [tip, setTip] = useState<Tip>(null);
  const max = Math.max(1, ...days.map((d) => d.entries));
  const weeks: (typeof days)[] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  const months = weeks.map((w, i) => {
    const m = w[0]?.day.slice(5, 7);
    const prev = weeks[i - 1]?.[0]?.day.slice(5, 7);
    return m !== prev
      ? new Date(`${w[0].day}T12:00:00`).toLocaleString("en", { month: "short" })
      : "";
  });

  return (
    <div className="relative" onMouseLeave={() => setTip(null)}>
      <Tooltip tip={tip} />
      <div className="heat-scroll">
        <div className="heat-cal" style={{ gridTemplateColumns: `20px repeat(${weeks.length}, 16px)` }}>
          <span />
          {months.map((m, i) => (
            <span key={`m${i}`} className="heat-lbl heat-month">{m}</span>
          ))}
          {DOW.map((d, r) => (
            <Fragment key={d}>
              <span className="heat-lbl heat-dow">{r % 2 === 0 ? d.slice(0, 1) : ""}</span>
              {weeks.map((w, c) => {
                const x = w[r];
                if (!x || x.future) return <span key={`${c}-${r}`} />;
                return (
                  <span
                    key={`${c}-${r}`}
                    className="heat-cell"
                    style={{
                      background: shade(x.entries, max, color),
                      borderColor: x.entries ? "transparent" : "var(--line-dim)",
                    }}
                    onMouseMove={(e) => {
                      const r0 = e.currentTarget.closest(".relative")!.getBoundingClientRect();
                      setTip({
                        x: e.clientX - r0.left,
                        y: e.clientY - r0.top - 6,
                        lines: [
                          x.entries
                            ? `${x.entries} entr${x.entries === 1 ? "y" : "ies"} · ${x.minutes} min`
                            : "no entry",
                          new Date(`${x.day}T12:00:00`).toLocaleDateString("en", {
                            weekday: "short",
                            month: "short",
                            day: "numeric",
                          }),
                        ],
                      });
                    }}
                  />
                );
              })}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/** When entries happen: day of week against hour of day, local time. */
export function HourHeat({
  cells,
  color,
}: {
  /** dow 1 = Monday … 7 = Sunday, hour 0–23. */
  cells: { dow: number; hour: number; n: number }[];
  color: string;
}) {
  const [tip, setTip] = useState<Tip>(null);
  const at = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c.n]));
  const max = Math.max(1, ...cells.map((c) => c.n));
  const hourLabel = (h: number) => (h === 0 ? "12a" : h === 12 ? "12p" : h < 12 ? `${h}a` : `${h - 12}p`);

  return (
    <div className="relative" onMouseLeave={() => setTip(null)}>
      <Tooltip tip={tip} />
      <div className="hour-heat">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={`h${h}`} className="heat-lbl hour-lbl">{h % 6 === 0 ? hourLabel(h) : ""}</span>
        ))}
        {DOW.map((d, r) => (
          <Fragment key={d}>
            <span className="heat-lbl heat-dow">{d}</span>
            {Array.from({ length: 24 }, (_, h) => {
              const n = at.get(`${r + 1}-${h}`) ?? 0;
              return (
                <span
                  key={`${r}-${h}`}
                  className="heat-cell"
                  style={{
                    background: shade(n, max, color),
                    borderColor: n ? "transparent" : "var(--line-dim)",
                  }}
                  onMouseMove={(e) => {
                    const r0 = e.currentTarget.closest(".relative")!.getBoundingClientRect();
                    setTip({
                      x: e.clientX - r0.left,
                      y: e.clientY - r0.top - 6,
                      lines: [`${n} entr${n === 1 ? "y" : "ies"}`, `${d} ${hourLabel(h)}–${hourLabel((h + 1) % 24)}`],
                    });
                  }}
                />
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/**
 * One measure over time: a dot per entry and a line through the weekly mean.
 *
 * The dots are kept because the means alone hide how few entries some weeks
 * have — a week of one entry and a week of eight look equally certain as a
 * line.
 */
export function TrendDots({
  points,
  weeks,
  min,
  max,
  color,
  ticks,
}: {
  points: { t: number; v: number; label: string }[];
  weeks: { t: number; v: number; n: number }[];
  min: number;
  max: number;
  color: string;
  /** Value → word, for the axis. */
  ticks: [number, string][];
}) {
  const [tip, setTip] = useState<Tip>(null);
  const W = 560;
  const H = 170;
  const padL = 64;
  const padR = 10;
  const padY = 12;
  const all = [...points.map((p) => p.t), ...weeks.map((w) => w.t)];
  const t0 = Math.min(...all);
  const t1 = Math.max(t0 + 1, ...all);
  const x = (t: number) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);
  const y = (v: number) => padY + ((max - v) / (max - min)) * (H - 2 * padY);
  if (!points.length)
    return <p className="label" style={{ color: "var(--dim)" }}>not scored yet</p>;

  return (
    <div className="relative" onMouseLeave={() => setTip(null)}>
      <Tooltip tip={tip} />
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" style={{ height: "auto" }}>
        {ticks.map(([v, word]) => (
          <g key={v}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--line-dim)" strokeDasharray={v === 0 ? undefined : "2 4"} />
            <text x={padL - 8} y={y(v) + 3} textAnchor="end" fontSize="11" fill="var(--dim)" className="mono">
              {word}
            </text>
          </g>
        ))}
        {weeks.length > 1 && (
          <polyline
            points={weeks.map((w) => `${x(w.t)},${y(w.v)}`).join(" ")}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )}
        {points.map((p, i) => (
          <circle
            key={i}
            cx={x(p.t)}
            cy={y(p.v)}
            r="3.5"
            fill={color}
            fillOpacity="0.45"
            onMouseMove={(e) => {
              const r0 = (e.currentTarget.ownerSVGElement!.parentElement as HTMLElement).getBoundingClientRect();
              setTip({ x: e.clientX - r0.left, y: e.clientY - r0.top - 6, lines: p.label.split("\n") });
            }}
          />
        ))}
      </svg>
    </div>
  );
}
