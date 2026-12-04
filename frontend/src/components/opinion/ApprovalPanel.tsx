/**
 * Approval, live. Both Polymarket and Kalshi settle on the same number — the
 * RealClearPolling average — so their settled weekly values are the approval history,
 * confirmed twice, and their live brackets are the market's read of where it is now.
 */
import { ArrowUpRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getJSON } from '../../lib/api'
import { SERIES_COLORS } from '../markets/ProbabilityChart'
import { Card, Segmented, cx } from '../ui'
import { ApprovalChart, type Line } from './ApprovalChart'

type Bracket = { label: string; lo: number | null; hi: number | null; p: number }
type Source = { source: string; title: string; date: string; url: string; expected: number | null; brackets: Bracket[]; basis?: string; volume?: number }
type Outcome = { label: string; p: number }
export type Opinion = {
  approval: { consensus: number | null; spread: number | null; sources: Source[] }
  outlook: { title: string; url: string; outcomes: Outcome[] }[]
  updated: number
}
type Hist = {
  basis: string
  settled: Record<'polymarket' | 'kalshi', [number, number, string][]>
  live: Record<'polymarket' | 'kalshi', [number, number][]>
  updated: number
}

const COLOR: Record<string, string> = { Polymarket: SERIES_COLORS[0], Kalshi: SERIES_COLORS[1] }
const KEY: Record<string, 'polymarket' | 'kalshi'> = { Polymarket: 'polymarket', Kalshi: 'kalshi' }
const pct = (p: number) => (p >= 0.995 ? '>99%' : p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`)
const sign = (d: number) => `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d).toFixed(1)}`

/** Ease a number toward its target, so a live tick reads as motion, not a jump. */
function useTween(target: number | null, ms = 1100) {
  const [v, setV] = useState<number | null>(target == null ? null : target - 3)
  const from = useRef<number | null>(v)
  useEffect(() => {
    if (target == null) return
    const a = from.current ?? target - 3
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / ms)
      const cur = a + (target - a) * (1 - Math.pow(1 - k, 3))
      from.current = cur
      setV(cur)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return v
}

export function ApprovalPanel({ active }: { active: boolean }) {
  const [o, setO] = useState<Opinion | null>(null)
  const [h, setH] = useState<Hist | null>(null)
  const [range, setRange] = useState<'week' | '3m' | '1y'>('1y')

  useEffect(() => {
    if (!active) return
    const load = () => getJSON<Opinion>('/api/opinion').then(setO).catch(() => {})
    const loadH = () => getJSON<Hist>('/api/opinion/history').then(setH).catch(() => {})
    load()
    loadH()
    const t = setInterval(load, 60_000)
    const th = setInterval(loadH, 10 * 60_000)
    return () => {
      clearInterval(t)
      clearInterval(th)
    }
  }, [active])

  const a = o?.approval
  const shown = useTween(a?.consensus ?? null)

  // The settled record, both exchanges merged week by week (average where both settled).
  const record = useMemo(() => {
    if (!h) return [] as [number, number][]
    const byWeek = new Map<number, number[]>()
    for (const k of ['polymarket', 'kalshi'] as const)
      for (const [t, v] of h.settled[k]) {
        const wk = Math.round(t / (7 * 86400))
        byWeek.set(wk, [...(byWeek.get(wk) ?? []), v])
      }
    return [...byWeek.entries()]
      .sort((x, y) => x[0] - y[0])
      .map(([wk, vs]) => [wk * 7 * 86400, vs.reduce((s, v) => s + v, 0) / vs.length] as [number, number])
  }, [h])

  const lines: Line[] = useMemo(() => {
    if (!h || !a) return []
    const now = Date.now() / 1000
    const since = range === '3m' ? now - 92 * 86400 : now - 370 * 86400
    return a.sources.map((s) => {
      const k = KEY[s.source]
      if (range === 'week') return { id: k, label: s.source, color: COLOR[s.source], points: h.live[k] }
      const settled = h.settled[k].filter((r) => r[0] >= since).map((r) => [r[0], r[1]] as [number, number])
      const lastLive = h.live[k][h.live[k].length - 1]
      const nowPt: [number, number] | null = s.expected != null ? [lastLive?.[0] ?? now, s.expected] : null
      const pts = nowPt ? [...settled, nowPt] : settled
      return { id: k, label: s.source, color: COLOR[s.source], points: pts, liveFrom: settled.length }
    })
  }, [h, a, range])

  // This week, the two live lines averaged hour by hour: the hero's spark.
  const spark = useMemo(() => {
    if (!h) return [] as [number, number][]
    const m = new Map<number, number[]>()
    for (const k of ['polymarket', 'kalshi'] as const) for (const [t, v] of h.live[k]) m.set(t, [...(m.get(t) ?? []), v])
    return [...m.entries()].filter(([, vs]) => vs.length === 2).sort((x, y) => x[0] - y[0]).map(([t, vs]) => [t, (vs[0] + vs[1]) / 2] as [number, number])
  }, [h])

  if (!o || !a || a.consensus == null) {
    return <div className="h-[420px] animate-pulse rounded-2xl bg-soft" />
  }

  const lastClose = record[record.length - 1]
  const monthAgo = record.filter((r) => r[0] <= Date.now() / 1000 - 28 * 86400).pop()
  const yearVals = record.map((r) => r[1])
  const yLo = yearVals.length ? Math.min(...yearVals) : null
  const yHi = yearVals.length ? Math.max(...yearVals) : null
  const low = o.outlook.find((x) => /low/i.test(x.title))
  const high = o.outlook.find((x) => /high/i.test(x.title))
  const nearest = (x?: { outcomes: Outcome[] }) => (x ? [...x.outcomes].sort((p, q) => Math.abs(p.p - 0.5) - Math.abs(q.p - 0.5))[0] : undefined)
  const fall = nearest(low)
  const rise = high ? [...high.outcomes].sort((p, q) => q.p - p.p)[0] : undefined

  return (
    <Card className="overflow-hidden">
      <div className="grid lg:grid-cols-[318px_minmax(0,1fr)]">
        {/* The number */}
        <div className="relative overflow-hidden bg-[#0b1120] p-6 text-white">
          <div
            className="pointer-events-none absolute -top-24 -left-20 h-64 w-64 rounded-full opacity-40 blur-3xl"
            style={{ background: 'radial-gradient(circle, #2a78d6 0%, transparent 70%)' }}
          />
          <div className="relative">
            <div className="flex items-center gap-2 text-[12px] font-[500] text-white/55">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              Approval · live
            </div>
            <div className="mt-3 flex items-end gap-1 leading-none">
              <span className="text-[72px] font-[600] tracking-[-0.055em] tnum">{(shown ?? a.consensus).toFixed(1)}</span>
              <span className="mb-2 text-[28px] text-white/55">%</span>
            </div>
            <div className="mt-1 text-[12.5px] text-white/60">
              {a.sources.length > 1 && a.spread != null ? `Two exchanges · ${a.spread.toFixed(2)} pts apart` : `Priced on ${a.sources[0]?.source}`}
            </div>

            <div className="mt-4 flex flex-wrap gap-1.5">
              {lastClose && <Delta label="vs last close" d={a.consensus - lastClose[1]} />}
              {monthAgo && <Delta label="vs 30 days" d={a.consensus - monthAgo[1]} />}
            </div>

            {spark.length > 2 && (
              <div className="mt-4">
                <div className="mb-1 text-[11px] text-white/40">This week</div>
                <WhiteSpark points={spark} />
              </div>
            )}

            {yLo != null && yHi != null && (
              <div className="mt-4">
                <div className="flex justify-between text-[11px] text-white/45 tnum">
                  <span>Year low {yLo.toFixed(1)}</span>
                  <span>high {yHi.toFixed(1)}</span>
                </div>
                <div className="relative mt-1.5 h-1.5 rounded-full bg-white/10">
                  <div
                    className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_4px_rgba(255,255,255,.12)] transition-[left] duration-700"
                    style={{ left: `${Math.max(0, Math.min(100, ((a.consensus - yLo) / Math.max(0.1, yHi - yLo)) * 100))}%` }}
                  />
                </div>
              </div>
            )}

            <div className="mt-5 space-y-1.5 text-[12.5px]">
              {fall && <Outlook label={`Falls to ${fall.label}`} p={fall.p} />}
              {rise && <Outlook label={`Rises to ${rise.label.replace('↑ ', '')}`} p={rise.p} />}
            </div>
          </div>
        </div>

        {/* The trend */}
        <div className="min-w-0 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <span className="text-[15px] font-[560] tracking-[-0.01em]">Approval</span>
              <div className="flex items-center gap-3 text-[12px] text-ink-2">
                {a.sources.map((s) => (
                  <span key={s.source} className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ background: COLOR[s.source] }} /> {s.source}
                  </span>
                ))}
              </div>
            </div>
            <Segmented
              value={range}
              onChange={setRange}
              options={[
                { value: 'week', label: 'Week' },
                { value: '3m', label: '3M' },
                { value: '1y', label: '1Y' },
              ]}
            />
          </div>
          <div className="mt-3">
            {h ? <ApprovalChart lines={lines} height={318} /> : <div className="h-[318px] animate-pulse rounded-xl bg-soft" />}
          </div>
          <div className="mt-1 text-[11px] text-ink-3">{range === 'week' ? 'Live expectation, hourly' : 'Settled weekly · dashed to now'}</div>
        </div>
      </div>

      {/* Where it lands */}
      <div className="border-t border-line px-6 pt-5 pb-5">
        <Distributions sources={a.sources} />
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-3">
          <span>Basis: RCP average</span>
          {a.sources.map((s) => (
            <a key={s.source} href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-ink">
              {s.source} <ArrowUpRight size={11} />
            </a>
          ))}
          <span>· {new Date(o.updated * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
        </div>
      </div>
    </Card>
  )
}

function Delta({ label, d }: { label: string; d: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/8 px-2.5 py-1 text-[11.5px]">
      <span className="font-[600] tnum">{sign(d)}</span>
      <span className="text-white/50">{label}</span>
    </span>
  )
}

function Outlook({ label, p }: { label: string; p: number }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-white/6 px-3 py-2">
      <span className="text-white/65">{label} in 2026</span>
      <span className="font-[600] tnum">{pct(p)}</span>
    </div>
  )
}

function WhiteSpark({ points }: { points: [number, number][] }) {
  const W = 270
  const H = 40
  const t0 = points[0][0]
  const t1 = points[points.length - 1][0]
  const vs = points.map((p) => p[1])
  const lo = Math.min(...vs) - 0.05
  const hi = Math.max(...vs) + 0.05
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (W - 6) + 3
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 8)
  const d = points.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const [lt, lv] = points[points.length - 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} aria-hidden>
      <defs>
        <linearGradient id="appr-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.18" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d}L${x(lt)},${H}L${x(t0)},${H}Z`} fill="url(#appr-fill)" />
      <path d={d} fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={1.6} strokeLinejoin="round" />
      <circle cx={x(lt)} cy={y(lv)} r={3} fill="#fff" />
    </svg>
  )
}

/** Both exchanges' live brackets on one shared approval axis, so the two reads line up. */
function Distributions({ sources }: { sources: Source[] }) {
  const span = (b: Bracket): [number, number] => {
    const lo = b.lo ?? (b.hi != null ? b.hi - 0.6 : 0)
    const hi = b.hi ?? lo + 0.6
    return [lo, hi === lo ? lo + 0.1 : hi]
  }
  const all = sources.flatMap((s) => s.brackets.map(span))
  if (!all.length) return null
  const dmin = Math.min(...all.map((r) => r[0]))
  const dmax = Math.max(...all.map((r) => r[1]))
  const pmax = Math.max(0.01, ...sources.flatMap((s) => s.brackets.map((b) => b.p)))
  const X = (v: number) => ((v - dmin) / (dmax - dmin)) * 100
  const ticks: number[] = []
  for (let v = Math.ceil(dmin * 2) / 2; v <= dmax + 1e-9; v += 0.5) ticks.push(Math.round(v * 10) / 10)
  const settle = sources.map((s) => s.date).filter(Boolean).sort()[0]

  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between">
        <span className="text-[13px] font-[560]">Where it lands</span>
        <span className="text-[11.5px] text-ink-3">
          Settles {settle && new Date(settle + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · 5 PM ET
        </span>
      </div>
      <div className="space-y-3">
        {sources.map((s) => {
          const top = [...s.brackets].sort((x, y) => y.p - x.p)[0]
          return (
            <div key={s.source} className="grid grid-cols-[92px_minmax(0,1fr)_112px] items-end gap-3">
              <div className="pb-0.5 text-[12.5px] font-[540]">{s.source}</div>
              <div className="relative mt-5 h-[60px]">
                {s.brackets.map((b) => {
                  const [lo, hi] = span(b)
                  const isTop = b === top
                  return (
                    <div
                      key={b.label}
                      title={`${b.label}: ${pct(b.p)}`}
                      className={cx('group absolute bottom-0 rounded-t-[4px] transition-[height] duration-700')}
                      style={{
                        left: `calc(${X(lo)}% + 1px)`,
                        width: `calc(${X(hi) - X(lo)}% - 2px)`,
                        height: `${Math.max(3, (b.p / pmax) * 100)}%`,
                        background: COLOR[s.source],
                        opacity: isTop ? 1 : 0.42,
                      }}
                    >
                      {isTop && (
                        <span className="absolute -top-[18px] left-1/2 -translate-x-1/2 text-[11px] font-[600] whitespace-nowrap text-ink tnum">{pct(b.p)}</span>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="pb-0.5 text-right text-[11.5px] leading-tight text-ink-2">
                <div className="font-[560] text-ink tnum">{s.expected?.toFixed(2)}%</div>
                <div className="truncate">{top?.label}</div>
              </div>
            </div>
          )
        })}
        <div className="grid grid-cols-[92px_minmax(0,1fr)_112px] gap-3">
          <span />
          <div className="relative h-4 border-t border-line">
            {ticks.map((t) => (
              <span key={t} className="absolute top-1 -translate-x-1/2 text-[10px] text-ink-3 tnum" style={{ left: `${X(t)}%` }}>
                {t % 1 ? t.toFixed(1) : t}
              </span>
            ))}
          </div>
          <span />
        </div>
      </div>
    </div>
  )
}
