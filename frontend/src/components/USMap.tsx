import { geoAlbersUsa, geoPath } from 'd3-geo'
import { useEffect, useMemo, useState } from 'react'
import { feature, mesh } from 'topojson-client'
import type { Topology } from 'topojson-specification'
import { FIPS_TO_ABBR, STATE_NAMES, type Situation } from '../lib/api'
import { cx } from './ui'

export type Layer = 'weather' | 'disasters' | 'fires' | 'quakes'

const W = 960
const H = 600

// Flat, stepped scales — no gradients.
const WEATHER = ['#f3f3f5', '#e6e8fb', '#c9cef5', '#9aa3ea', '#5e6ad2']
const DISASTER = ['#f3f3f5', '#fde6dc', '#f8b9a2', '#ef8a68', '#e8593a']

let topoCache: Topology | null = null

export function USMap({
  data,
  layer,
  selected,
  onSelect,
}: {
  data: Situation
  layer: Layer
  selected: string | null
  onSelect: (abbr: string | null) => void
}) {
  const [topo, setTopo] = useState<Topology | null>(topoCache)
  const [hover, setHover] = useState<{ abbr: string; x: number; y: number } | null>(null)

  useEffect(() => {
    if (topo) return
    fetch('/states-10m.json')
      .then((r) => r.json())
      .then((t) => {
        topoCache = t
        setTopo(t)
      })
  }, [topo])

  const projection = useMemo(() => geoAlbersUsa().scale(1240).translate([W / 2, H / 2]), [])
  const path = useMemo(() => geoPath(projection), [projection])

  const shapes = useMemo(() => {
    if (!topo) return []
    const fc = feature(topo, topo.objects.states as any) as any
    return fc.features
      .map((f: any) => ({ abbr: FIPS_TO_ABBR[String(f.id).padStart(2, '0')], d: path(f) }))
      .filter((s: any) => s.abbr && s.d)
  }, [topo, path])

  const borders = useMemo(
    () => (topo ? path(mesh(topo, topo.objects.states as any, (a, b) => a !== b) as any) : null),
    [topo, path],
  )

  const fill = (abbr: string) => {
    if (layer === 'weather') {
      const n = data.weather.by_state[abbr] ?? 0
      const worst = data.weather.worst_by_state[abbr] ?? 0
      if (!n) return WEATHER[0]
      return WEATHER[Math.min(4, Math.max(1, worst + (n > 12 ? 1 : 0)))]
    }
    if (layer === 'disasters') {
      const n = data.fema.by_state[abbr] ?? 0
      return DISASTER[Math.min(4, n)]
    }
    return '#f3f3f5'
  }

  const quakes = useMemo(
    () =>
      data.quakes.items
        .map((q) => ({ q, p: projection([q.lon, q.lat]) }))
        .filter((x): x is { q: (typeof data.quakes.items)[number]; p: [number, number] } => !!x.p),
    [data.quakes.items, projection],
  )

  const fires = useMemo(
    () =>
      data.fires.items
        .map((f) => ({ f, p: projection([f.lon, f.lat]) }))
        .filter((x): x is { f: (typeof data.fires.items)[number]; p: [number, number] } => !!x.p),
    [data.fires.items, projection],
  )

  const tip = hover && describe(hover.abbr, layer, data)

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        onMouseLeave={() => setHover(null)}
        role="img"
        aria-label="Map of the United States"
      >
        {shapes.map((s: any) => (
          <path
            key={s.abbr}
            d={s.d}
            fill={fill(s.abbr)}
            className={cx('cursor-pointer transition-[fill,opacity] duration-300', selected && selected !== s.abbr && 'opacity-55')}
            onMouseMove={(e) => {
              const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect()
              setHover({ abbr: s.abbr, x: e.clientX - box.left, y: e.clientY - box.top })
            }}
            onClick={() => onSelect(selected === s.abbr ? null : s.abbr)}
          />
        ))}
        {borders && <path d={borders} fill="none" stroke="#ffffff" strokeWidth={1.1} strokeLinejoin="round" pointerEvents="none" />}
        {selected &&
          shapes
            .filter((s: any) => s.abbr === selected)
            .map((s: any) => (
              <path key="sel" d={s.d} fill="none" stroke="#1b1b1b" strokeWidth={1.6} pointerEvents="none" />
            ))}
        {layer === 'fires' &&
          fires.map(({ f, p }) => (
            <g key={`${f.name}-${f.lon}`} pointerEvents="none">
              <circle cx={p[0]} cy={p[1]} r={2 + Math.sqrt(f.acres) / 22} fill="#f97316" fillOpacity={0.18} />
              <circle cx={p[0]} cy={p[1]} r={2.2} fill={(f.contained ?? 0) >= 50 ? '#f5a35c' : '#ea580c'} />
            </g>
          ))}
        {layer === 'quakes' &&
          quakes.map(({ q, p }) => (
            <g key={q.id} pointerEvents="none">
              <circle cx={p[0]} cy={p[1]} r={3 + (q.mag - 2) * 4.2} fill="#e8593a" fillOpacity={0.16} />
              <circle cx={p[0]} cy={p[1]} r={2.6} fill="#e8593a" />
            </g>
          ))}
      </svg>

      {tip && hover && (
        <div
          className="pointer-events-none absolute z-10 min-w-44 rounded-2xl bg-ink px-3.5 py-2.5 text-white"
          style={{ left: Math.min(hover.x + 14, 9999), top: hover.y + 14 }}
        >
          <div className="text-[13px] font-[540]">{STATE_NAMES[hover.abbr] ?? hover.abbr}</div>
          <div className="mt-0.5 text-[12px] text-white/70">{tip}</div>
        </div>
      )}

      <Legend layer={layer} />
    </div>
  )
}

function describe(abbr: string, layer: Layer, data: Situation): string {
  if (layer === 'weather') {
    const n = data.weather.by_state[abbr] ?? 0
    return n ? `${n} active weather alert${n === 1 ? '' : 's'}` : 'No active alerts'
  }
  if (layer === 'disasters') {
    const n = data.fema.by_state[abbr] ?? 0
    return n ? `${n} FEMA declaration${n === 1 ? '' : 's'} · 120 days` : 'No recent declarations'
  }
  if (layer === 'fires') {
    const list = data.fires.items.filter((f) => f.state === abbr)
    const acres = list.reduce((t, f) => t + f.acres, 0)
    return list.length ? `${list.length} wildfire${list.length === 1 ? '' : 's'} · ${acres.toLocaleString()} acres` : 'No large wildfires'
  }
  const n = data.quakes.items.filter((q) => q.state === abbr).length
  return n ? `${n} earthquake${n === 1 ? '' : 's'} M2.5+ · 24h` : 'No earthquakes M2.5+'
}

function Legend({ layer }: { layer: Layer }) {
  const items =
    layer === 'weather'
      ? { scale: WEATHER, lo: 'None', hi: 'Extreme' }
      : layer === 'disasters'
        ? { scale: DISASTER, lo: 'None', hi: '4+ declarations' }
        : null
  return (
    <div className="absolute right-1 bottom-1 flex items-center gap-2 rounded-full bg-panel/90 px-3 py-1.5 text-[11.5px] text-ink-3">
      {items ? (
        <>
          <span>{items.lo}</span>
          <span className="flex gap-0.5">
            {items.scale.map((c) => (
              <span key={c} className="h-2.5 w-5 rounded-full" style={{ background: c }} />
            ))}
          </span>
          <span>{items.hi}</span>
        </>
      ) : layer === 'fires' ? (
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ea580c]" /> Under half contained
          <span className="ml-2 h-2.5 w-2.5 rounded-full bg-[#f5a35c]" /> Mostly contained · NIFC, 100+ acres
        </span>
      ) : (
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-coral" /> Size shows magnitude · USGS, past 24h
        </span>
      )}
    </div>
  )
}
