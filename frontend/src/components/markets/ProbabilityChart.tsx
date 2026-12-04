/**
 * Probability over time, for prediction markets. One y-axis (0–100%), 2px lines,
 * a recessive grid, direct labels at the line ends (value + name), an optional 50%
 * midline and event markers (e.g. election morning), and a crosshair tooltip that
 * reads every series at the hovered time.
 */
import { useEffect, useMemo, useRef, useState } from 'react'

export type Series = { id: string; label: string; color: string; points: [number, number][] }

/** Categorical slots 1–4 of the validated reference palette (fixed order, never cycled). */
export const SERIES_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100']
/** Party identity: validated pair (CVD ΔE 21.6, both ≥ 3:1 on the light surface). */
export const PARTY_COLOR: Record<string, string> = { D: '#2a78d6', R: '#e34948', I: '#8b8b8f' }

const pct = (p: number) => (p >= 0.995 ? '>99%' : p <= 0.005 ? '<1%' : `${Math.round(p * 100)}%`)

function fmtDate(t: number, span: number) {
  const d = new Date(t * 1000)
  if (span < 3 * 86400) return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric' })
  if (span < 120 * 86400) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' })
}

export function ProbabilityChart({
  series,
  height = 240,
  midline = false,
  markers = [],
  endLabels = true,
}: {
  series: Series[]
  height?: number
  midline?: boolean
  markers?: { t: number; label: string }[]
  endLabels?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  const [hover, setHover] = useState<number | null>(null)

  useEffect(() => {
    if (!box.current) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, e.contentRect.width)))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])

  const live = series.filter((s) => s.points.length > 1)
  const all = live.flatMap((s) => s.points)
  const t0 = all.length ? Math.min(...all.map((p) => p[0])) : 0
  const t1 = all.length ? Math.max(...all.map((p) => p[0])) : 1
  const labelW = endLabels ? 128 : 8
  const pad = { l: 40, r: labelW, t: 12, b: 24 }
  const W = width
  const H = height
  const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r)
  const y = (p: number) => pad.t + (1 - p) * (H - pad.t - pad.b)

  const paths = useMemo(
    () =>
      live.map((s) => ({
        ...s,
        d: s.points.map(([t, p], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(p).toFixed(1)}`).join(''),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live, W, H, t0, t1],
  )

  // Direct labels at the right edge, nudged apart so they never collide.
  const ends = live
    .map((s) => ({ s, p: s.points[s.points.length - 1][1], y: y(s.points[s.points.length - 1][1]) }))
    .sort((a, b) => a.y - b.y)
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 26) ends[i].y = ends[i - 1].y + 26
  const overflow = ends.length ? ends[ends.length - 1].y - (H - pad.b) : 0
  if (overflow > 0) ends.forEach((e) => (e.y -= overflow))

  const nTicks = Math.max(2, Math.min(6, Math.floor((W - pad.l - pad.r) / 110)))
  const ticks = Array.from({ length: nTicks }, (_, i) => t0 + ((t1 - t0) * i) / (nTicks - 1))

  const at = (s: Series, t: number) => {
    let best = s.points[0]
    for (const p of s.points) {
      if (p[0] > t) break
      best = p
    }
    return best
  }

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    if (px < pad.l || px > W - pad.r) return setHover(null)
    setHover(t0 + ((px - pad.l) / (W - pad.l - pad.r)) * (t1 - t0))
  }

  if (!live.length) {
    return (
      <div ref={box} className="flex items-center justify-center text-[12.5px] text-ink-3" style={{ height }}>
        No price history yet
      </div>
    )
  }

  const tipRows = hover != null ? live.map((s) => ({ s, p: at(s, hover)[1] })).sort((a, b) => b.p - a.p) : []
  const hx = hover != null ? x(hover) : 0

  return (
    <div ref={box} className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`Probability over time: ${live.map((s) => `${s.label} ${pct(s.points[s.points.length - 1][1])}`).join(', ')}`}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} stroke="#ebebed" strokeWidth={1} />
            <text x={pad.l - 6} y={y(g) + 3.5} textAnchor="end" className="fill-ink-3 text-[10.5px] tnum">
              {g * 100}%
            </text>
          </g>
        ))}
        {midline && (
          <line x1={pad.l} x2={W - pad.r} y1={y(0.5)} y2={y(0.5)} stroke="#8b8b8f" strokeWidth={1} strokeDasharray="3 4" />
        )}
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={H - 6} textAnchor="middle" className="fill-ink-3 text-[10.5px]">
            {fmtDate(t, t1 - t0)}
          </text>
        ))}
        {markers
          .filter((m) => m.t >= t0 && m.t <= t1)
          .map((m) => (
            <g key={m.t}>
              <line x1={x(m.t)} x2={x(m.t)} y1={pad.t} y2={H - pad.b} stroke="#1b1b1b" strokeWidth={1} strokeDasharray="2 3" />
              <text x={x(m.t) - 5} y={pad.t + 10} textAnchor="end" className="fill-ink-2 text-[10.5px] font-[500]">
                {m.label}
              </text>
            </g>
          ))}
        {paths.map((s) => (
          <path key={s.id} d={s.d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {endLabels &&
          ends.map((e) => (
            <g key={e.s.id}>
              <circle cx={x(e.s.points[e.s.points.length - 1][0])} cy={y(e.p)} r={4} fill={e.s.color} stroke="#fff" strokeWidth={2} />
              <text x={W - pad.r + 10} y={e.y - 1} className="fill-ink text-[12.5px] font-[600] tnum">
                {pct(e.p)}
              </text>
              <text x={W - pad.r + 10} y={e.y + 11} className="fill-ink-3 text-[10.5px]">
                {e.s.label.length > 18 ? `${e.s.label.slice(0, 17)}…` : e.s.label}
              </text>
              <rect x={W - pad.r + 2} y={e.y - 9} width={3} height={22} rx={1.5} fill={e.s.color} />
            </g>
          ))}
        {hover != null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={pad.t} y2={H - pad.b} stroke="#5c5c5e" strokeWidth={1} />
            {tipRows.map(({ s, p }) => (
              <circle key={s.id} cx={hx} cy={y(p)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {hover != null && (
        <div
          className="pointer-events-none absolute top-2 z-10 min-w-[150px] rounded-xl bg-panel px-3 py-2 text-[12px] shadow-[0_8px_24px_-8px_rgba(0,0,0,.25)] ring-1 ring-line"
          style={{ left: hx > W / 2 ? undefined : `${(hx / W) * 100 + 2}%`, right: hx > W / 2 ? `${100 - (hx / W) * 100 + 2}%` : undefined }}
        >
          <div className="mb-1 text-[11px] text-ink-3">
            {new Date(hover * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </div>
          {tipRows.map(({ s, p }) => (
            <div key={s.id} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
              <span className="font-[600] tnum">{pct(p)}</span>
              <span className="truncate text-ink-2">{s.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** A card-size line: 0–100% domain, no axes, last point marked. */
export function ProbSpark({ points, color, width = 120, height = 36 }: { points: [number, number][]; color: string; width?: number; height?: number }) {
  if (points.length < 2) return <div style={{ width, height }} />
  const t0 = points[0][0]
  const t1 = points[points.length - 1][0]
  const px = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (width - 4) + 2
  const py = (p: number) => 3 + (1 - p) * (height - 6)
  const d = points.map(([t, p], i) => `${i ? 'L' : 'M'}${px(t).toFixed(1)},${py(p).toFixed(1)}`).join('')
  const [lt, lp] = points[points.length - 1]
  return (
    <svg width={width} height={height} className="overflow-visible" aria-hidden>
      <line x1={0} x2={width} y1={py(0.5)} y2={py(0.5)} stroke="#ebebed" strokeDasharray="2 3" />
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={px(lt)} cy={py(lp)} r={3} fill={color} stroke="#fff" strokeWidth={1.5} />
    </svg>
  )
}
