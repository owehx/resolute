import { ArrowUpRight, CloudLightning, FileText, Landmark, MessageSquareText, Waves } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { USMap, type Layer } from '../components/USMap'
import { WorldWatch } from '../components/WorldWatch'
import { Card, CardHead, Segmented, Skeleton, Spark, cx } from '../components/ui'
import { getJSON, STATE_NAMES, tidy, timeAgo, type Situation, type StateDetail } from '../lib/api'

export function SituationRoom({
  data,
  onAsk,
}: {
  data: Situation | null
  onAsk: (q: string) => void
}) {
  const [layer, setLayer] = useState<Layer>('weather')
  const [selected, setSelected] = useState<string | null>(null)

  if (!data) return <Loading />

  return (
    <div className="space-y-4">
      <Kpis data={data} />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card>
          <CardHead
            title="The country right now"
            hint={selected ? STATE_NAMES[selected] : 'Click a state for its briefing'}
            right={
              <Segmented
                value={layer}
                onChange={setLayer}
                options={[
                  { value: 'weather', label: 'Weather alerts' },
                  { value: 'disasters', label: 'FEMA' },
                  { value: 'fires', label: 'Wildfires' },
                  { value: 'quakes', label: 'Earthquakes' },
                ]}
              />
            }
          />
          <div className="px-4 pb-4">
            <USMap data={data} layer={layer} selected={selected} onSelect={setSelected} />
          </div>
        </Card>

        {/* Matches the map card's height on wide screens; scrolls inside. */}
        <div className="relative min-h-[460px]">
          <div className="flex xl:absolute xl:inset-0 [&>section]:min-h-0 [&>section]:flex-1">
            {selected ? (
              <StatePanel abbr={selected} onClose={() => setSelected(null)} onAsk={onAsk} />
            ) : (
              <PriorityAlerts data={data} onPick={setSelected} />
            )}
          </div>
        </div>
      </div>

      <WorldWatch data={data} />

      <div className="grid gap-4 xl:grid-cols-3">
        <YieldCurve data={data} />
        <Cyber data={data} onAsk={onAsk} />
        <Storms data={data} onAsk={onAsk} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <NewsWire data={data} onAsk={onAsk} />
        <ExecutiveOrders data={data} />
      </div>

      <Congress data={data} onAsk={onAsk} />
    </div>
  )
}

/* ── KPI strip ────────────────────────────────────────────────────────────── */

export function DebtTicker({ debt }: { debt: NonNullable<Situation['debt']> }) {
  const base = useMemo(() => new Date(`${debt.latest.date}T20:00:00Z`).getTime(), [debt.latest.date])
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    let raf = 0
    const tick = () => {
      setNow(Date.now())
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  const value = debt.latest.total + debt.per_second * Math.max(0, (now - base) / 1000)
  return <span className="tnum">${Math.floor(value).toLocaleString('en-US')}</span>
}

function Kpis({ data }: { data: Situation }) {
  const debt = data.debt
  const labor = data.labor
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
      <Card className="col-span-2 p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[12.5px] text-ink-3">National debt · live estimate</div>
            <div className="mt-2 truncate text-[22px] leading-none font-[520] tracking-[-0.03em] sm:text-[28px]">
              {debt ? <DebtTicker debt={debt} /> : '—'}
            </div>
            {debt && (
              <div className="mt-2.5 text-[12.5px] text-ink-2">
                +${((debt.per_second * 86400) / 1e9).toFixed(1)}B a day · Treasury, {debt.latest.date}
              </div>
            )}
          </div>
          {debt && (
            <div className="hidden pt-1 2xl:block">
              <Spark values={debt.series.filter((_, i) => i % 5 === 0).map((r) => r.total)} width={96} height={40} />
            </div>
          )}
        </div>
      </Card>
      <Stat
        label="Unemployment"
        value={labor ? `${labor.unemployment.value}%` : '—'}
        foot={labor ? `${short(labor.unemployment.period)} · was ${labor.unemployment.prev}%` : 'BLS unavailable'}
        spark={labor?.unemployment.series}
      />
      <Stat
        label="Inflation, CPI"
        value={labor ? `${labor.inflation.value}%` : '—'}
        foot={labor ? `Year over year · ${short(labor.inflation.period)}` : 'BLS unavailable'}
      />
      <Stat
        label="10-year Treasury"
        value={data.yields ? `${data.yields.ten_year.toFixed(2)}%` : '—'}
        foot={data.yields?.spread != null ? `2s10s ${data.yields.spread > 0 ? '+' : ''}${data.yields.spread} pts` : 'Treasury'}
        spark={data.yields?.ten_series.filter((_, i) => i % 3 === 0)}
      />
      <Stat
        label="Geomagnetic, Kp"
        value={data.space_weather ? data.space_weather.kp.toFixed(1) : '—'}
        foot={data.space_weather ? (data.space_weather.storm ? `${data.space_weather.storm} storm · grid watch` : `Quiet · 72h max ${data.space_weather.max_72h.toFixed(1)}`) : 'NOAA SWPC'}
        tone={data.space_weather?.storm ? 'warn' : undefined}
      />
      <Stat
        label="Weather alerts"
        value={data.weather.total.toLocaleString()}
        foot={`${data.weather.severe} severe or worse`}
        tone={data.weather.severe ? 'warn' : undefined}
      />
      <Stat
        label="Tropical cyclones"
        value={String(data.storms.count)}
        foot={data.storms.items[0] ? `${data.storms.items[0].kind} ${data.storms.items[0].name}` : 'None active'}
        tone={data.storms.items.some((x) => x.kind === 'Hurricane') ? 'warn' : undefined}
      />
      <Stat
        label="Wildfires"
        value={String(data.fires.count)}
        foot={`${(data.fires.acres / 1e6).toFixed(2)}M acres burning`}
      />
      <Stat label="FEMA declarations" value={String(data.fema.last_30d)} foot="Past 30 days" />
      <Stat
        label="Exploited vulns"
        value={String(data.cyber.last_30d)}
        foot={`CISA, 30 days · ${data.cyber.ransomware_30d} ransomware`}
      />
      <Stat
        label="Earthquakes"
        value={String(data.quakes.count)}
        foot={data.quakes.max ? `M2.5+ today · max M${data.quakes.max.toFixed(1)}` : 'M2.5+ today'}
      />
    </div>
  )
}

const short = (period: string) => period.replace(/^(\w{3})\w*/, '$1')

function Stat({
  label,
  value,
  foot,
  spark,
  tone,
}: {
  label: string
  value: string
  foot: string
  spark?: number[]
  tone?: 'warn'
}) {
  return (
    <Card className="p-5">
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div className={cx('tnum text-[26px] leading-none font-[520] tracking-[-0.03em] sm:text-[30px]', tone === 'warn' && 'text-warn')}>
          {value}
        </div>
        {spark && (
          <span className="hidden sm:block">
            <Spark values={spark} width={64} height={28} />
          </span>
        )}
      </div>
      <div className="mt-2.5 truncate text-[12.5px] text-ink-2">{foot}</div>
    </Card>
  )
}

/* ── Right column ─────────────────────────────────────────────────────────── */

export function PriorityAlerts({ data, onPick }: { data: Situation; onPick: (s: string) => void }) {
  const seen = new Set<string>()
  const items = data.weather.alerts
    .filter((a) => a.rank >= 3 && a.states.length > 0)
    .filter((a) => {
      const key = `${a.event}|${a.states.join()}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 7)
  const disasters = data.fema.items.slice(0, 4)
  return (
    <Card className="flex flex-col">
      <CardHead title="Needs attention" hint={`${data.weather.severe} severe alerts`} />
      <div className="scroll-thin flex-1 space-y-1 overflow-y-auto px-2 pb-3">
        {disasters.map((d) => (
          <Row key={d.number} onClick={() => onPick(d.state)} icon={<Landmark size={15} strokeWidth={1.75} />} tone="coral">
            <div className="truncate text-[13.5px] font-[480]">{tidy(d.title)}</div>
            <div className="truncate text-[12.5px] text-ink-3">
              FEMA {d.type === 'DR' ? 'major disaster' : d.type === 'EM' ? 'emergency' : 'declaration'} · {d.state} ·{' '}
              {d.date}
            </div>
          </Row>
        ))}
        {items.map((a) => (
          <Row key={a.id} onClick={() => onPick(a.states[0])} icon={<CloudLightning size={15} strokeWidth={1.75} />}>
            <div className="truncate text-[13.5px] font-[480]">{a.event}</div>
            <div className="truncate text-[12.5px] text-ink-3">
              {a.states.join(', ')} · {a.severity} · {timeAgo(a.sent)}
            </div>
          </Row>
        ))}
      </div>
    </Card>
  )
}

function Row({
  children,
  icon,
  onClick,
  tone,
}: {
  children: React.ReactNode
  icon: React.ReactNode
  onClick?: () => void
  tone?: 'coral'
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-softer"
    >
      <span
        className={cx(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
          tone === 'coral' ? 'bg-[#fdeee9] text-coral' : 'bg-accent-soft text-accent',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  )
}

function StatePanel({ abbr, onClose, onAsk }: { abbr: string; onClose: () => void; onAsk: (q: string) => void }) {
  const [d, setD] = useState<StateDetail | null>(null)
  useEffect(() => {
    setD(null)
    getJSON<StateDetail>(`/api/state/${abbr}`).then(setD)
  }, [abbr])
  const name = STATE_NAMES[abbr] ?? abbr
  return (
    <Card className="flex flex-col">
      <CardHead
        title={name}
        hint="State briefing"
        right={
          <button onClick={onClose} className="h-7 rounded-full px-3 text-[12.5px] text-ink-2 hover:bg-soft">
            Close
          </button>
        }
      />
      {!d ? (
        <div className="space-y-2 px-5 pb-5">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : (
        <div className="scroll-thin flex-1 overflow-y-auto px-5 pb-4">
          <div className="grid grid-cols-3 gap-2">
            <Mini label="Alerts" value={d.alert_count} />
            <Mini label="Disasters" value={d.disasters.length} />
            <Mini label="Quakes" value={d.quakes.length} />
          </div>
          {d.disasters.length > 0 && (
            <Group title="FEMA">
              {d.disasters.map((x) => (
                <li key={x.number} className="text-[13px]">
                  <span className="font-[480]">{tidy(x.title)}</span>
                  <span className="text-ink-3"> · {x.incident} · {x.date}</span>
                </li>
              ))}
            </Group>
          )}
          {d.alerts.length > 0 && (
            <Group title="Weather">
              {d.alerts.slice(0, 6).map((a) => (
                <li key={a.id} className="text-[13px]">
                  <span className="font-[480]">{a.event}</span>
                  <span className="text-ink-3"> · {a.area.split(';').slice(0, 2).join(', ')}</span>
                </li>
              ))}
            </Group>
          )}
          {d.quakes.length > 0 && (
            <Group title="Earthquakes">
              {d.quakes.slice(0, 4).map((q) => (
                <li key={q.id} className="text-[13px]">
                  <span className="tnum font-[480]">M{q.mag.toFixed(1)}</span>
                  <span className="text-ink-3"> · {q.place}</span>
                </li>
              ))}
            </Group>
          )}
          {!d.alert_count && !d.disasters.length && !d.quakes.length && (
            <p className="mt-4 text-[13px] text-ink-3">Quiet. No active alerts, recent declarations or earthquakes.</p>
          )}
        </div>
      )}
      <div className="p-3">
        <button
          onClick={() =>
            onAsk(
              `What should the federal government do right now for ${name}, given its current alerts, disasters and conditions?`,
            )
          }
          className="flex h-10 w-full items-center justify-center gap-2 rounded-full bg-ink text-[13px] font-[500] text-white transition-opacity hover:opacity-90"
        >
          <MessageSquareText size={15} strokeWidth={1.75} /> Ask the council about {name}
        </button>
      </div>
    </Card>
  )
}

function Mini({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-soft px-3 py-2.5">
      <div className="tnum text-[20px] leading-none font-[520]">{value}</div>
      <div className="mt-1 text-[12px] text-ink-3">{label}</div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="mb-1.5 text-[12px] font-[500] text-ink-3">{title}</div>
      <ul className="space-y-1.5">{children}</ul>
    </div>
  )
}

/* ── News + orders ────────────────────────────────────────────────────────── */

export function NewsWire({ data, onAsk }: { data: Situation; onAsk: (q: string) => void }) {
  const desks = Object.keys(data.desks)
  const [desk, setDesk] = useState(desks[0])
  const items = data.news[desk] ?? []
  return (
    <Card>
      <CardHead
        title="Wire"
        hint="Google News, past 48 hours"
        right={
          <Segmented
            value={desk}
            onChange={setDesk}
            options={desks.slice(0, 6).map((d) => ({ value: d, label: data.desks[d] }))}
          />
        }
      />
      <ul className="px-2 pb-3">
        {items.map((n) => (
          <li key={n.url} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-softer">
            <a href={n.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-[460]">{n.title}</div>
              <div className="text-[12.5px] text-ink-3">
                {n.source} · {timeAgo(n.published)}
              </div>
            </a>
            <button
              onClick={() => onAsk(`How should the President respond to this: "${n.title}" (${n.source})?`)}
              className="hidden h-7 shrink-0 items-center gap-1 rounded-full bg-accent-soft px-3 text-[12px] font-[500] text-accent group-hover:inline-flex"
            >
              Brief me <ArrowUpRight size={13} strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function ExecutiveOrders({ data }: { data: Situation }) {
  return (
    <Card>
      <CardHead title="Executive orders" hint="Federal Register" />
      <ul className="px-2 pb-3">
        {data.executive_orders.slice(0, 7).map((e) => (
          <li key={e.url}>
            <a href={e.url} target="_blank" rel="noreferrer" className="flex gap-3 rounded-xl px-3 py-2.5 hover:bg-softer">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-soft text-ink-2">
                <FileText size={15} strokeWidth={1.75} />
              </span>
              <span className="min-w-0">
                <span className="line-clamp-2 text-[13.5px] font-[460]">{e.title}</span>
                <span className="text-[12.5px] text-ink-3">
                  {e.number ? `EO ${e.number} · ` : ''}
                  {e.date}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/* ── Markets, cyber, storms, Congress ─────────────────────────────────────── */

export function YieldCurve({ data }: { data: Situation }) {
  const y = data.yields
  if (!y) return null
  const W = 340
  const H = 150
  const rates = y.curve.map((c) => c.rate)
  const lo = Math.min(...rates) - 0.15
  const hi = Math.max(...rates) + 0.15
  const pts = y.curve.map((c, i) => [24 + (i / (y.curve.length - 1)) * (W - 40), 12 + (1 - (c.rate - lo) / (hi - lo)) * (H - 40)])
  const d = pts.map(([x, yy], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${yy.toFixed(1)}`).join(' ')
  const inverted = (y.spread ?? 0) < 0
  return (
    <Card>
      <CardHead title="Yield curve" hint={`Treasury · ${y.date}`} right={<span className={cx('rounded-full px-2.5 py-1 text-[12px] font-[500]', inverted ? 'bg-bad-soft text-bad' : 'bg-good-soft text-good')}>{inverted ? 'Inverted' : 'Normal'}</span>} />
      <div className="px-5 pb-5">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full">
          <path d={d} fill="none" stroke="var(--color-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {pts.map(([x, yy], i) => (
            <g key={i}>
              <circle cx={x} cy={yy} r={3.2} fill="#ffffff" stroke="var(--color-accent)" strokeWidth={1.6} />
              <text x={x} y={yy - 9} textAnchor="middle" fontSize={10.5} fill="#5c5c5e" className="tnum">
                {y.curve[i].rate.toFixed(2)}
              </text>
              <text x={x} y={H - 6} textAnchor="middle" fontSize={10.5} fill="#8b8b8f">
                {y.curve[i].tenor.replace(' Mo', 'm').replace(' Yr', 'y')}
              </text>
            </g>
          ))}
        </svg>
        <p className="mt-2 text-[12.5px] text-ink-2">
          10-year at {y.ten_year.toFixed(2)}%, 2-year at {y.two_year.toFixed(2)}%. What the government pays to borrow,
          and what the market thinks comes next.
        </p>
      </div>
    </Card>
  )
}

export function Cyber({ data, onAsk }: { data: Situation; onAsk: (q: string) => void }) {
  return (
    <Card className="flex flex-col">
      <CardHead title="Cyber" hint="CISA known exploited vulnerabilities" />
      <ul className="flex-1 px-2 pb-2">
        {data.cyber.items.slice(0, 5).map((v) => (
          <li key={v.cve} className="rounded-xl px-3 py-2 hover:bg-softer">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13.5px] font-[480]">
                {v.vendor} {v.product}
              </span>
              {v.ransomware && <span className="shrink-0 rounded-full bg-bad-soft px-2 py-0.5 text-[11px] font-[500] text-bad">Ransomware</span>}
            </div>
            <div className="truncate text-[12.5px] text-ink-3">
              {v.cve} · added {v.added} · patch by {v.due}
            </div>
          </li>
        ))}
      </ul>
      <div className="p-3 pt-0">
        <button
          onClick={() =>
            onAsk(
              `CISA has added ${data.cyber.last_30d} actively exploited vulnerabilities in the past 30 days, including ${data.cyber.items
                .slice(0, 3)
                .map((v) => `${v.vendor} ${v.product}`)
                .join(', ')}. What should the federal government do about federal and critical-infrastructure exposure?`,
            )
          }
          className="h-9 w-full rounded-full bg-soft text-[13px] font-[500] hover:bg-[#ededef]"
        >
          Ask the council about cyber exposure
        </button>
      </div>
    </Card>
  )
}

export function Storms({ data, onAsk }: { data: Situation; onAsk: (q: string) => void }) {
  const top = [...data.fires.items].filter((f) => (f.contained ?? 0) < 50).slice(0, 3)
  return (
    <Card className="flex flex-col">
      <CardHead title="Hazards" hint="NHC storms and NIFC wildfires" />
      <ul className="flex-1 px-2 pb-2">
        {data.storms.items.map((s) => (
          <li key={s.id}>
            <a href={s.advisory ?? '#'} target="_blank" rel="noreferrer" className="block rounded-xl px-3 py-2 hover:bg-softer">
              <div className="text-[13.5px] font-[480]">
                {s.kind} {s.name}
              </div>
              <div className="text-[12.5px] text-ink-3">
                {s.basin} · {s.wind_mph} mph winds · moving {s.speed_mph} mph · {timeAgo(s.updated)}
              </div>
            </a>
          </li>
        ))}
        {top.map((f) => (
          <li key={f.name + f.lon} className="rounded-xl px-3 py-2 hover:bg-softer">
            <div className="text-[13.5px] font-[480]">{f.name} Fire</div>
            <div className="text-[12.5px] text-ink-3">
              {STATE_NAMES[f.state] ?? f.state} · {f.acres.toLocaleString()} acres · {Math.round(f.contained ?? 0)}% contained
            </div>
          </li>
        ))}
      </ul>
      <div className="p-3 pt-0">
        <button
          onClick={() =>
            onAsk(
              `There are ${data.storms.count} active tropical cyclones and ${data.fires.count} large wildfires burning ${data.fires.acres.toLocaleString()} acres. Where should federal response resources go first?`,
            )
          }
          className="h-9 w-full rounded-full bg-soft text-[13px] font-[500] hover:bg-[#ededef]"
        >
          Ask the council where to send help
        </button>
      </div>
    </Card>
  )
}

export function Congress({ data, onAsk }: { data: Situation; onAsk: (q: string) => void }) {
  return (
    <Card>
      <CardHead title="Congress" hint="Most recently active bills · Congress.gov" />
      <ul className="grid gap-x-2 px-2 pb-3 md:grid-cols-2">
        {data.congress.slice(0, 10).map((b) => (
          <li key={b.id} className="group flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-softer">
            <span className="mt-0.5 shrink-0 rounded-full bg-soft px-2 py-0.5 text-[11.5px] font-[520] text-ink-2 tnum">{b.label}</span>
            <a href={b.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1">
              <div className="line-clamp-1 text-[13.5px] font-[460]">{b.title}</div>
              <div className="line-clamp-1 text-[12.5px] text-ink-3">
                {b.action_date} · {b.action}
              </div>
            </a>
            <button
              onClick={() => onAsk(`Should the President support ${b.label}, the "${b.title}"? Latest action: ${b.action}`)}
              className="hidden h-7 shrink-0 items-center rounded-full bg-accent-soft px-3 text-[12px] font-[500] text-accent group-hover:inline-flex"
            >
              Position?
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Loading() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className={cx('h-[118px] rounded-2xl', i === 0 && 'col-span-2')} />
        ))}
      </div>
      <Skeleton className="h-[560px] rounded-2xl" />
      <div className="flex items-center gap-2 text-[13px] text-ink-3">
        <Waves size={15} strokeWidth={1.75} /> Pulling NWS, FEMA, USGS, Treasury, BLS and the Federal Register…
      </div>
    </div>
  )
}

