/**
 * Approval over time on one percentage axis: each exchange as one 2px line, solid
 * through its settled weekly values and dashed into today's live expectation, with
 * direct end labels and a crosshair that reads both exchanges at the hovered date.
 */
import { useEffect, useRef, useState } from 'react'

export type Line = { id: string; label: string; color: string; points: [number, number][]; liveFrom?: number }

function fmtT(t: number, span: number) {
  const d = new Date(t * 1000)
  if (span < 3 * 86400) return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric' })
  if (span < 20 * 86400) return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function ApprovalChart({ lines, height = 260 }: { lines: Line[]; height?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(640)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    if (!box.current) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])

  const live = lines.filter((l) => l.points.length > 1)
  const all = live.flatMap((l) => l.points)
  if (!all.length) {
    return <div ref={box} className="flex items-center justify-center text-[12.5px] text-ink-3" style={{ height }}>No history yet</div>
  }
  const t0 = Math.min(...all.map((p) => p[0]))
  const t1 = Math.max(...all.map((p) => p[0]))
  const vmin = Math.min(...all.map((p) => p[1]))
  const vmax = Math.max(...all.map((p) => p[1]))
  const lo = Math.floor((vmin - 0.4) * 2) / 2
  const hi = Math.ceil((vmax + 0.4) * 2) / 2
  const H = height
  const pad = { l: 40, r: 112, t: 12, b: 24 }
  const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo || 1)) * (H - pad.t - pad.b)
  const step = hi - lo > 6 ? 2 : hi - lo > 3 ? 1 : 0.5
  const grid: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) grid.push(Math.round(v * 10) / 10)
  const nT = Math.max(2, Math.min(6, Math.floor((W - pad.l - pad.r) / 100)))
  const ticks = Array.from({ length: nT }, (_, i) => t0 + ((t1 - t0) * i) / (nT - 1))

  const path = (pts: [number, number][]) => pts.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('')

  // Direct labels, nudged apart.
  const ends = live
    .map((l) => ({ l, v: l.points[l.points.length - 1][1], y: y(l.points[l.points.length - 1][1]) }))
    .sort((a, b) => a.y - b.y)
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 28) ends[i].y = ends[i - 1].y + 28
  const over = ends.length ? ends[ends.length - 1].y - (H - pad.b) : 0
  if (over > 0) ends.forEach((e) => (e.y -= over))

  const at = (l: Line, t: number) => {
    let best: [number, number] | null = null
    for (const p of l.points) {
      if (p[0] > t + 1) break
      best = p
    }
    return best
  }
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    if (px < pad.l || px > W - pad.r + 4) return setHover(null)
    const t = t0 + ((Math.min(px, W - pad.r) - pad.l) / (W - pad.l - pad.r)) * (t1 - t0)
    // Snap to the nearest real observation.
    let snap = t
    let best = Infinity
    for (const p of all) if (Math.abs(p[0] - t) < best) (best = Math.abs(p[0] - t)), (snap = p[0])
    setHover(snap)
  }
  const rows = hover != null ? live.map((l) => ({ l, p: at(l, hover) })).filter((r) => r.p) : []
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
        aria-label={`Approval over time: ${live.map((l) => `${l.label} ${l.points[l.points.length - 1][1].toFixed(1)}%`).join(', ')}`}
      >
        {grid.map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} stroke="#ebebed" />
            <text x={pad.l - 6} y={y(g) + 3.5} textAnchor="end" className="fill-ink-3 text-[10.5px] tnum">
              {g % 1 ? g.toFixed(1) : g}%
            </text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={H - 6} textAnchor="middle" className="fill-ink-3 text-[10.5px]">
            {fmtT(t, t1 - t0)}
          </text>
        ))}
        {live.map((l) => {
          const cut = l.liveFrom ?? l.points.length
          const solid = l.points.slice(0, cut)
          const dash = cut < l.points.length ? l.points.slice(Math.max(0, cut - 1)) : []
          return (
            <g key={l.id}>
              {solid.length > 1 && <path d={path(solid)} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
              {dash.length > 1 && (
                <path d={path(dash)} fill="none" stroke={l.color} strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />
              )}
              {solid.length <= 24 &&
                solid.map(([t, v]) => <circle key={t} cx={x(t)} cy={y(v)} r={2.4} fill={l.color} stroke="#fff" strokeWidth={1} />)}
            </g>
          )
        })}
        {ends.map((e) => {
          const [lt, lv] = e.l.points[e.l.points.length - 1]
          return (
            <g key={e.l.id}>
              <circle cx={x(lt)} cy={y(lv)} r={4.5} fill={e.l.color} stroke="#fff" strokeWidth={2} />
              <rect x={W - pad.r + 8} y={e.y - 10} width={3} height={24} rx={1.5} fill={e.l.color} />
              <text x={W - pad.r + 16} y={e.y + 1} className="fill-ink text-[13px] font-[600] tnum">
                {e.v.toFixed(1)}%
              </text>
              <text x={W - pad.r + 16} y={e.y + 13} className="fill-ink-3 text-[10.5px]">
                {e.l.label}
              </text>
            </g>
          )
        })}
        {hover != null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={pad.t} y2={H - pad.b} stroke="#5c5c5e" />
            {rows.map(({ l, p }) => (
              <circle key={l.id} cx={x(p![0])} cy={y(p![1])} r={4.5} fill={l.color} stroke="#fff" strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {hover != null && rows.length > 0 && (
        <div
          className="pointer-events-none absolute top-1 z-10 min-w-[150px] rounded-xl bg-panel px-3 py-2 text-[12px] shadow-[0_8px_24px_-8px_rgba(0,0,0,.25)] ring-1 ring-line"
          style={hx > W / 2 ? { right: `${100 - (hx / W) * 100 + 2}%` } : { left: `${(hx / W) * 100 + 2}%` }}
        >
          <div className="mb-1 text-[11px] text-ink-3">
            {new Date(hover * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...(t1 - t0 < 10 * 86400 ? { hour: 'numeric' } : {}) })}
          </div>
          {rows
            .sort((a, b) => b.p![1] - a.p![1])
            .map(({ l, p }) => (
              <div key={l.id} className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: l.color }} />
                <span className="font-[600] tnum">{p![1].toFixed(1)}%</span>
                <span className="text-ink-2">{l.label}</span>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}
