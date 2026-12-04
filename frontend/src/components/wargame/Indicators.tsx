/**
 * The war game's instruments: the tension meter, the six indicator tiles with their
 * movement since the last turn, and small-multiple trend charts for the report.
 */
import { ArrowDown, ArrowUp, Minus } from 'lucide-react'
import { Spark, cx } from '../ui'

export type Indicators = {
  approval: number
  markets: number
  tension: number
  casualties: number
  cost_bn: number
  allies: number
}

export type IndicatorKey = keyof Indicators

export const INDICATORS: {
  key: IndicatorKey
  label: string
  up: 'good' | 'bad'
  color: string
  fmt: (v: number) => string
  delta: (d: number) => string
}[] = [
  { key: 'approval', label: 'Approval', up: 'good', color: '#5e6ad2', fmt: (v) => `${Math.round(v)}%`, delta: (d) => `${d > 0 ? '+' : ''}${Math.round(d)} pts` },
  { key: 'markets', label: 'S&P 500', up: 'good', color: '#0f9d58', fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`, delta: (d) => `${d > 0 ? '+' : ''}${d.toFixed(1)} pts` },
  { key: 'allies', label: 'Allied support', up: 'good', color: '#2f80ed', fmt: (v) => `${Math.round(v)}%`, delta: (d) => `${d > 0 ? '+' : ''}${Math.round(d)} pts` },
  { key: 'casualties', label: 'Casualties', up: 'bad', color: '#e5484d', fmt: (v) => Math.round(v).toLocaleString(), delta: (d) => `${d > 0 ? '+' : ''}${Math.round(d).toLocaleString()}` },
  { key: 'cost_bn', label: 'Federal cost', up: 'bad', color: '#d97706', fmt: (v) => `$${v >= 100 ? Math.round(v) : v.toFixed(1)}B`, delta: (d) => `${d > 0 ? '+' : ''}$${Math.abs(d) >= 100 ? Math.round(d) : d.toFixed(1)}B` },
  { key: 'tension', label: 'Tension', up: 'bad', color: '#e8593a', fmt: (v) => `${Math.round(v)}`, delta: (d) => `${d > 0 ? '+' : ''}${Math.round(d)}` },
]

export const BANDS = [
  { at: 0, label: 'Calm', color: '#16a34a' },
  { at: 20, label: 'Elevated', color: '#84cc16' },
  { at: 40, label: 'High', color: '#eab308' },
  { at: 60, label: 'Severe', color: '#f97316' },
  { at: 80, label: 'Critical', color: '#e5484d' },
]

export function band(v: number) {
  return [...BANDS].reverse().find((b) => v >= b.at) ?? BANDS[0]
}

function Delta({ d, up, text }: { d: number; up: 'good' | 'bad'; text: string }) {
  if (Math.abs(d) < 0.05) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11.5px] text-ink-3">
        <Minus size={11} strokeWidth={2.2} /> steady
      </span>
    )
  }
  const good = (d > 0) === (up === 'good')
  return (
    <span className={cx('inline-flex items-center gap-0.5 text-[11.5px] font-[540] tnum', good ? 'text-good' : 'text-bad')}>
      {d > 0 ? <ArrowUp size={11} strokeWidth={2.4} /> : <ArrowDown size={11} strokeWidth={2.4} />}
      {text}
    </span>
  )
}

/** The big one: how close the crisis is to open conflict or collapse. */
export function TensionMeter({ series }: { series: number[] }) {
  const v = series[series.length - 1] ?? 0
  const prev = series.length > 1 ? series[series.length - 2] : v
  const b = band(v)
  return (
    <div>
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-[12px] font-[500] text-ink-3">Escalation risk</div>
          <div className="mt-0.5 flex items-baseline gap-2">
            <span className="text-[34px] leading-none font-[560] tracking-[-0.03em] tnum" style={{ color: b.color }}>
              {Math.round(v)}
            </span>
            <span className="text-[15px] font-[560]" style={{ color: b.color }}>
              {b.label}
            </span>
          </div>
        </div>
        <Delta d={v - prev} up="bad" text={`${v - prev > 0 ? '+' : ''}${Math.round(v - prev)}`} />
      </div>
      <div className="relative mt-3">
        <div className="flex h-2.5 overflow-hidden rounded-full">
          {BANDS.map((x) => (
            <div key={x.label} className="h-full flex-1" style={{ background: x.color, opacity: v >= x.at ? 1 : 0.22 }} />
          ))}
        </div>
        <div
          className="absolute -top-1 h-[18px] w-[4px] rounded-full bg-ink shadow-[0_0_0_2px_#fff] transition-[left] duration-700 ease-out"
          style={{ left: `calc(${Math.max(0, Math.min(100, v))}% - 2px)` }}
        />
      </div>
      <div className="mt-1.5 flex text-[10.5px] text-ink-3">
        {BANDS.map((x) => (
          <span key={x.label} className={cx('flex-1', band(v).label === x.label && 'font-[600] text-ink')}>
            {x.label}
          </span>
        ))}
      </div>
    </div>
  )
}

export function IndicatorTiles({ history }: { history: Indicators[] }) {
  const now = history[history.length - 1]
  const prev = history.length > 1 ? history[history.length - 2] : now
  if (!now) return null
  return (
    <div className="grid grid-cols-2 gap-2">
      {INDICATORS.filter((i) => i.key !== 'tension').map((i, n, all) => {
        const series = history.map((h) => h[i.key])
        const d = now[i.key] - prev[i.key]
        const wide = n === all.length - 1 && all.length % 2 === 1
        return (
          <div key={i.key} className={cx('rounded-xl bg-soft px-3 py-2.5', wide && 'col-span-2')}>
            <div className="text-[11.5px] text-ink-3">{i.label}</div>
            <div className="mt-0.5 text-[19px] leading-tight font-[560] tracking-[-0.02em] tnum">{i.fmt(now[i.key])}</div>
            <div className="mt-1 flex items-end justify-between gap-2">
              <Delta d={d} up={i.up} text={i.delta(d)} />
              <Spark values={series} width={wide ? 140 : 56} height={20} color={i.color} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** One indicator across every turn, with the turns labelled. */
export function TrendChart({ values, color, label, fmt }: { values: number[]; color: string; label: string; fmt: (v: number) => string }) {
  const W = 240
  const H = 92
  const pad = { l: 6, r: 6, t: 10, b: 18 }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const x = (i: number) => pad.l + (values.length === 1 ? (W - pad.l - pad.r) / 2 : (i / (values.length - 1)) * (W - pad.l - pad.r))
  const y = (v: number) => pad.t + (1 - (v - min) / span) * (H - pad.t - pad.b)
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const area = `${d} L${x(values.length - 1).toFixed(1)},${H - pad.b} L${x(0).toFixed(1)},${H - pad.b} Z`
  return (
    <div className="rounded-xl bg-soft p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-[500] text-ink-2">{label}</span>
        <span className="text-[13px] font-[560] tnum">
          {fmt(values[0])} → {fmt(values[values.length - 1])}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 h-auto w-full overflow-visible">
        <path d={area} fill={color} opacity={0.1} />
        <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {values.map((v, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(v)} r={3} fill="#fff" stroke={color} strokeWidth={1.8} />
            <text x={x(i)} y={H - 4} textAnchor="middle" fontSize={9.5} fill="#8b8b8f">
              T{i + 1}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
