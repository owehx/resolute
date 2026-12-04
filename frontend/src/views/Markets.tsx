/**
 * Prediction markets. What traders with money on the line expect — and the proof of
 * how much to trust them: the 2026 midterms, scored race by race against what the
 * markets said on election morning. Data: Polymarket (Gamma + CLOB), public.
 */
import { ArrowUpRight, Check, ChevronRight, CircleAlert, Landmark, Swords, TrendingUp, Users, Vote, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { PARTY_COLOR, ProbabilityChart, ProbSpark, SERIES_COLORS, type Series } from '../components/markets/ProbabilityChart'
import { ApprovalPanel } from '../components/opinion/ApprovalPanel'
import { USMap3D, type StateDatum } from '../components/opinion/USMap3D'
import { DISTRICT_COLORS, ExchangeFloor, type District } from '../components/exchange/ExchangeFloor'
import { Ticker, type Tick } from '../components/exchange/Ticker'
import { Card, Pill, Segmented, Skeleton, cx } from '../components/ui'
import { STATE_NAMES, getJSON, go } from '../lib/api'

type Outcome = { label: string; p: number; d1: number; d7: number; token: string | null; end: string; volume: number }
export type MarketEvent = {
  id: string
  title: string
  url: string
  image: string | null
  volume: number
  volume24h: number
  end: string
  kind: 'binary' | 'ladder' | 'multi'
  outcomes: Outcome[]
}
type Board = { sections: { id: string; title: string; events: MarketEvent[] }[]; updated: number | null }
type Control = { title: string; winner: string; party: string | null; called: boolean; morning: number | null; series: [number, number][]; volume: number; alternatives: string[]; url: string }
type Race = { where: string; office: 'Senate' | 'Governor' | 'House'; winner: string; party: string | null; runner_up: string | null; runner_party: string | null; morning: number; month_before: number | null; called: boolean; volume: number; url: string; series: [number, number][] }
type Midterms = {
  election_day: string
  morning_ts: number
  house: Control | null
  senate: Control | null
  balance: Control | null
  races: Race[]
  score: {
    races: number
    called_right: number
    brier: number | null
    upsets: { where: string; office: string; winner: string; morning: number }[]
    calibration: { band: string; races: number; favourite_won: number }[]
  }
}

const SECTION_ICON: Record<string, React.ReactNode> = {
  war: <Swords size={15} strokeWidth={1.75} />,
  economy: <TrendingUp size={15} strokeWidth={1.75} />,
  administration: <Landmark size={15} strokeWidth={1.75} />,
  elections: <Vote size={15} strokeWidth={1.75} />,
}

export const pct = (p: number | null | undefined) =>
  p == null ? '—' : p >= 0.995 ? '>99%' : p <= 0.005 ? '<1%' : `${Math.round(p * 100)}%`
export const money = (v: number) =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}K` : `$${v}`
const partyName = (p: string | null) => (p === 'D' ? 'Democrat' : p === 'R' ? 'Republican' : p === 'I' ? 'Independent' : '')
const stripParty = (n: string) => n.replace(/\s*\((D|R|I)\)\s*/, '').trim()

export function Markets({ active }: { active: boolean }) {
  const [board, setBoard] = useState<Board | null>(null)
  const [mid, setMid] = useState<Midterms | null>(null)
  const [midError, setMidError] = useState(false)
  const [open, setOpen] = useState<MarketEvent | null>(null)

  useEffect(() => {
    if (!active) return
    if (!board) getJSON<Board>('/api/markets').then(setBoard).catch(() => setBoard({ sections: [], updated: null }))
    if (!mid) getJSON<Midterms>('/api/markets/midterms').then(setMid).catch(() => setMidError(true))
    const t = setInterval(() => getJSON<Board>('/api/markets').then(setBoard).catch(() => {}), 5 * 60_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const districts = useMemo<District[]>(
    () =>
      (board?.sections ?? []).map((s, i) => ({
        id: s.id,
        title: s.title.replace(/^The /, ''),
        color: DISTRICT_COLORS[i % 4],
        events: s.events.map((e) => ({
          id: e.id,
          title: e.title,
          towers: (e.kind === 'binary' ? e.outcomes.slice(0, 1) : e.outcomes.slice(0, 4)).map((o, k) => ({
            key: `${e.id}:${k}`,
            p: o.p,
            d7: o.d7,
            label: e.kind === 'binary' ? 'Yes' : e.kind === 'ladder' ? `By ${o.label}` : o.label,
            eventId: e.id,
            eventTitle: e.title,
          })),
        })),
      })),
    [board],
  )
  const allEvents = useMemo(() => (board?.sections ?? []).flatMap((s) => s.events), [board])
  const ticks = useMemo<Tick[]>(
    () =>
      allEvents
        .flatMap((e) =>
          e.outcomes.map((o) => ({
            id: `${e.id}:${o.label}`,
            name: e.title.replace(/\.\.\.\?$|…\?$|\?$/, '').slice(0, 34),
            outcome: e.kind === 'binary' ? undefined : e.kind === 'ladder' ? `by ${o.label}` : o.label,
            p: o.p,
            d7: o.d7,
            onClick: () => setOpen(e),
          })),
        )
        .filter((t) => Math.abs(t.d7) >= 0.02)
        .sort((a, b) => Math.abs(b.d7) - Math.abs(a.d7))
        .slice(0, 16),
    [allEvents],
  )
  const pickEvent = (id: string) => {
    const e = allEvents.find((x) => x.id === id)
    if (e) setOpen(e)
  }

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 pb-10">
      {ticks.length > 0 && <Ticker items={ticks} lead={{ label: 'Movers · 7d', value: String(ticks.length) }} />}

      <ApprovalPanel active={active} />
      {districts.length > 0 && (
        <div className="relative overflow-hidden rounded-[22px] bg-[#05080f] ring-1 ring-line">
          <ExchangeFloor districts={districts} active={active} focusEvent={null} onPick={pickEvent} height={540} />
          <div className="pointer-events-none absolute top-5 left-5 text-white">
            <div className="font-mono text-[11px] font-[600] tracking-[0.16em] text-white/50 uppercase">The exchange floor</div>
            <div className="mt-1 text-[22px] font-[560] tracking-[-0.03em]">What's priced in</div>
            <div className="mt-0.5 font-mono text-[11px] text-white/40">Height = odds · Frame = last week</div>
          </div>
        </div>
      )}
      {mid ? <MidtermsHero m={mid} /> : midError ? null : <Skeleton className="h-[420px] rounded-2xl" />}
      {mid && <MidtermsMap races={mid.races} active={active} />}
      {mid && <RaceBoard races={mid.races} />}
      <Field2028 active={active} />

      <div>
        <div className="mb-3 flex items-baseline justify-between gap-3 px-1">
          <h2 className="text-[18px] font-[560] tracking-[-0.02em]">What's priced in</h2>
          <span className="text-[12px] text-ink-3">Live · refreshes every 5 minutes</span>
        </div>
        {!board ? (
          <div className="grid gap-3 md:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-48 rounded-2xl" />
            ))}
          </div>
        ) : (
          <div className="space-y-6">
            {board.sections.map((s) =>
              s.events.length ? (
                <section key={s.id}>
                  <div className="mb-2.5 flex items-center gap-2 px-1 text-[13px] font-[540] text-ink-2">
                    {SECTION_ICON[s.id]} {s.title}
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    {s.events.map((e) => (
                      <MarketCard key={e.id} e={e} onOpen={() => setOpen(e)} />
                    ))}
                  </div>
                </section>
              ) : null,
            )}
          </div>
        )}
      </div>
      <p className="px-1 text-[11.5px] text-ink-3">Source: Polymarket</p>
      {open && <MarketDrawer e={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

/* ── The midterms, scored ──────────────────────────────────────────────────── */

function MidtermsHero({ m }: { m: Midterms }) {
  const s = m.score
  const rate = s.races ? s.called_right / s.races : 0
  const upTo = (pts: [number, number][]) => pts.filter((p) => p[0] <= m.morning_ts + 3600)
  const series: Series[] = [
    m.house && { id: 'house', label: `House · ${m.house.party === 'D' ? 'Dem' : m.house.party === 'R' ? 'GOP' : m.house.winner}`, color: SERIES_COLORS[0], points: upTo(m.house.series) },
    m.senate && { id: 'senate', label: `Senate · ${m.senate.party === 'D' ? 'Dem' : m.senate.party === 'R' ? 'GOP' : m.senate.winner}`, color: SERIES_COLORS[1], points: upTo(m.senate.series) },
    m.balance && { id: 'balance', label: m.balance.winner, color: SERIES_COLORS[2], points: upTo(m.balance.series) },
  ].filter(Boolean) as Series[]

  const upsets = m.races.filter((r) => r.morning <= 0.5)
  const byParty: Record<string, number> = {}
  upsets.forEach((r) => r.party && (byParty[r.party] = (byParty[r.party] ?? 0) + 1))
  const [leadParty, leadCount] = Object.entries(byParty).sort((a, b) => b[1] - a[1])[0] ?? [null, 0]
  const sure = s.calibration.find((c) => c.band.startsWith('90'))
  const both = m.house?.party && m.house.party === m.senate?.party
  const headline = both
    ? `${partyName(m.house!.party)}s took the House and the Senate — and the markets saw it coming.`
    : 'The midterms, against the markets.'
  const insight = [
    sure && sure.races ? `Where the money was sure, it was right: favourites priced above 90% won ${sure.favourite_won} of ${sure.races}.` : '',
    leadParty && upsets.length >= 3 && leadCount / upsets.length >= 0.75
      ? `The misses came in the close races, and ${leadCount === upsets.length ? 'all' : leadCount} of ${upsets.length} upsets went to the ${partyName(leadParty)}s: the wave was bigger than the money priced.`
      : 'The misses came in the close races.',
  ].join(' ')

  return (
    <Card className="overflow-hidden">
      <div className="grid gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="p-6">
          <div className="text-[12.5px] font-[500] text-accent">2026 midterms · Tuesday, November 3</div>
          <h2 className="mt-1 max-w-[620px] text-[24px] leading-tight font-[560] tracking-[-0.03em]">{headline}</h2>
          <div className="mt-4">
            <ProbabilityChart series={series} height={330} midline markers={[{ t: m.morning_ts, label: 'Election morning' }]} />
          </div>
        </div>
        <div className="space-y-4 border-t border-line bg-softer p-6 lg:border-t-0 lg:border-l">
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label="House, election morning" value={pct(m.house?.morning)} sub={m.house ? `${partyName(m.house.party)} · won` : ''} ok={!!m.house && (m.house.morning ?? 0) > 0.5} />
            <Stat label="Senate, election morning" value={pct(m.senate?.morning)} sub={m.senate ? `${partyName(m.senate.party)} · won` : ''} ok={!!m.senate && (m.senate.morning ?? 0) > 0.5} />
            <Stat label="Races called right" value={`${s.called_right}/${s.races}`} sub={`${Math.round(rate * 100)}% · favourite won`} />
            <Stat label="Brier score" value={s.brier?.toFixed(3) ?? '—'} sub="0 perfect · 0.25 coin flip" />
          </div>
          <div>
            <div className="mb-2 text-[12.5px] font-[540]">Calibration</div>
            <div className="space-y-2.5">
              {s.calibration.map((c) => {
                const hit = c.races ? c.favourite_won / c.races : 0
                const [lo, hi] = c.band.replace('%', '').split('–').map(Number)
                const expect = (lo + Math.min(hi, 100)) / 200
                return (
                  <div key={c.band}>
                    <div className="flex items-baseline justify-between text-[12px]">
                      <span className="text-ink-2">Favourite priced {c.band}</span>
                      <span className="tnum">
                        <b className="font-[600]">{c.favourite_won}</b>
                        <span className="text-ink-3"> of {c.races} won</span>
                      </span>
                    </div>
                    <div className="relative mt-1 h-2 rounded-full bg-soft" title={`Won ${Math.round(hit * 100)}%; priced ~${Math.round(expect * 100)}%`}>
                      <div className="h-2 rounded-full" style={{ width: `${hit * 100}%`, background: SERIES_COLORS[0] }} />
                      <div className="absolute top-[-3px] h-[14px] w-[2px] rounded bg-ink" style={{ left: `calc(${expect * 100}% - 1px)` }} />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          <p className="rounded-xl bg-panel px-3 py-2.5 text-[12.5px] leading-relaxed text-ink-2 ring-1 ring-line">{insight}</p>
          {s.upsets.length > 0 && (
            <div>
              <div className="mb-1.5 text-[12.5px] font-[540]">Biggest upsets</div>
              {s.upsets.slice(0, 4).map((u) => (
                <div key={u.where + u.winner} className="flex items-center justify-between gap-2 py-0.5 text-[12.5px]">
                  <span className="min-w-0 truncate">
                    <span className="font-[520]">{u.where}</span> <span className="text-ink-3">{u.office}</span> · {stripParty(u.winner)}
                  </span>
                  <span className="shrink-0 text-ink-2 tnum">had {pct(u.morning)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}

function Stat({ label, value, sub, ok }: { label: string; value: string; sub?: string; ok?: boolean }) {
  return (
    <div className="rounded-xl bg-panel px-3 py-2.5 ring-1 ring-line">
      <div className="text-[11px] leading-tight text-ink-3">{label}</div>
      <div className="mt-1 flex items-center gap-1.5 text-[20px] leading-none font-[560] tracking-[-0.02em] tnum">
        {value}
        {ok && <Check size={14} strokeWidth={2.5} className="text-good" aria-label="called right" />}
      </div>
      {sub && <div className="mt-1 truncate text-[11px] text-ink-3">{sub}</div>}
    </div>
  )
}

/* ── Every race ────────────────────────────────────────────────────────────── */

function RaceBoard({ races }: { races: Race[] }) {
  const [office, setOffice] = useState<'Senate' | 'Governor' | 'House'>('Senate')
  const [order, setOrder] = useState<'close' | 'az'>('close')
  const [focus, setFocus] = useState<string | null>(null)
  const shown = useMemo(() => {
    const list = races.filter((r) => r.office === office)
    return order === 'az'
      ? [...list].sort((a, b) => a.where.localeCompare(b.where))
      : [...list].sort((a, b) => Math.abs(a.morning - 0.5) - Math.abs(b.morning - 0.5))
  }, [races, office, order])
  const counts = { Senate: 0, Governor: 0, House: 0 }
  races.forEach((r) => counts[r.office]++)
  const right = shown.filter((r) => r.morning > 0.5).length

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-[560] tracking-[-0.01em]">Race by race</h3>
          <p className="text-[12.5px] text-ink-3">
            Odds at 6 AM on election day · {right}/{shown.length} called
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Segmented
            value={office}
            onChange={setOffice}
            options={(['Senate', 'Governor', 'House'] as const).map((o) => ({ value: o, label: `${o} ${counts[o]}` }))}
          />
          <Segmented value={order} onChange={setOrder} options={[{ value: 'close', label: 'Closest first' }, { value: 'az', label: 'A–Z' }]} />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 text-[11.5px] text-ink-3">
        {(['D', 'R'] as const).map((p) => (
          <span key={p} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: PARTY_COLOR[p] }} /> {partyName(p)} won
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-[#8b8b8f]" /> Other / nonpartisan
        </span>
        <span className="flex items-center gap-1">
          <CircleAlert size={12} className="text-warn" /> Upset: the market's favourite lost
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {shown.map((r) => {
          const key = r.where + r.office
          const color = PARTY_COLOR[r.party ?? ''] ?? '#8b8b8f'
          const upset = r.morning <= 0.5
          const isOpen = focus === key
          return (
            <button
              key={key}
              onClick={() => setFocus(isOpen ? null : key)}
              className={cx(
                'group relative overflow-hidden rounded-xl bg-panel p-3 text-left ring-1 transition-shadow hover:shadow-[0_6px_18px_-10px_rgba(0,0,0,.25)]',
                upset ? 'ring-[#f2d3a6]' : 'ring-line',
                isOpen && 'ring-2 ring-accent',
              )}
            >
              <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: color }} />
              <div className="flex items-start justify-between gap-1">
                <span className="truncate text-[13px] font-[560]">{r.where}</span>
                {upset ? (
                  <CircleAlert size={14} className="shrink-0 text-warn" aria-label="upset" />
                ) : (
                  <Check size={14} strokeWidth={2.5} className="shrink-0 text-good" aria-label="favourite won" />
                )}
              </div>
              <div className="mt-0.5 truncate text-[12px] text-ink-2">{stripParty(r.winner)}</div>
              <div className="mt-2 flex items-end justify-between gap-2">
                <span className="text-[18px] leading-none font-[560] tnum">{pct(r.morning)}</span>
                {!r.called && <Pill className="h-5 px-1.5 text-[10.5px]">Projected</Pill>}
              </div>
              <div className="mt-1.5 h-1 rounded-full bg-soft">
                <div className="h-1 rounded-full" style={{ width: `${r.morning * 100}%`, background: color }} />
              </div>
              {isOpen && (
                <div className="mt-2.5 border-t border-line pt-2">
                  <ProbSpark points={r.series} color={color} width={150} height={40} />
                  <div className="mt-1 text-[11px] text-ink-3">
                    Last month{r.month_before != null ? ` · from ${pct(r.month_before)}` : ''}
                    {r.runner_up && ` · vs ${stripParty(r.runner_up)}`}
                  </div>
                  <a
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="mt-1 inline-flex items-center gap-0.5 text-[11.5px] font-[500] text-accent hover:underline"
                  >
                    Market <ArrowUpRight size={11} />
                  </a>
                </div>
              )}
            </button>
          )
        })}
      </div>
    </Card>
  )
}

/* ── The board ─────────────────────────────────────────────────────────────── */

function useHistory(tokens: (string | null)[], interval: string) {
  const [data, setData] = useState<Record<string, [number, number][]>>({})
  const key = tokens.join(',') + interval
  useEffect(() => {
    let live = true
    Promise.all(
      tokens.map((t) =>
        t
          ? getJSON<{ history: [number, number][] }>(`/api/markets/history?token=${t}&interval=${interval}`)
              .then((r) => [t, r.history] as const)
              .catch(() => [t, []] as const)
          : Promise.resolve(null),
      ),
    ).then((rows) => {
      if (!live) return
      const out: Record<string, [number, number][]> = {}
      rows.forEach((r) => r && (out[r[0]] = r[1] as [number, number][]))
      setData(out)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return data
}

function Change({ d }: { d: number }) {
  const pts = Math.round(d * 100)
  if (!pts) return <span className="text-[11.5px] text-ink-3">flat</span>
  return (
    <span className="text-[11.5px] text-ink-2 tnum" title="Change over the past 7 days">
      {pts > 0 ? '▲' : '▼'} {Math.abs(pts)} {Math.abs(pts) === 1 ? 'pt' : 'pts'}
    </span>
  )
}

function MarketCard({ e, onOpen }: { e: MarketEvent; onOpen: () => void }) {
  const binary = e.kind === 'binary'
  const yes = e.outcomes[0]
  const hist = useHistory(binary ? [yes?.token ?? null] : [], '1m')
  return (
    <Card className="flex flex-col p-4 transition-shadow hover:shadow-[0_8px_24px_-14px_rgba(0,0,0,.2)]">
      <button onClick={onOpen} className="flex items-start gap-3 text-left">
        {e.image ? (
          <img src={e.image} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover ring-1 ring-line" loading="lazy" />
        ) : (
          <span className="h-9 w-9 shrink-0 rounded-lg bg-soft" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] leading-snug font-[540] tracking-[-0.01em]">{e.title.replace(/\.\.\.\?$|…\?$/, '…')}</span>
          <span className="mt-0.5 block text-[11.5px] text-ink-3">
            {money(e.volume)} traded{e.volume24h ? ` · ${money(e.volume24h)} today` : ''}
          </span>
        </span>
        <ChevronRight size={16} className="mt-1 shrink-0 text-ink-3" />
      </button>

      {binary && yes ? (
        <div className="mt-4 flex items-end justify-between gap-3">
          <div>
            <div className="text-[34px] leading-none font-[560] tracking-[-0.03em] tnum">{pct(yes.p)}</div>
            <div className="mt-1.5 flex items-center gap-2 text-[12px] text-ink-3">
              chance of Yes · <Change d={yes.d7} />
            </div>
          </div>
          <ProbSpark points={hist[yes.token ?? ''] ?? []} color={SERIES_COLORS[0]} width={150} height={48} />
        </div>
      ) : (
        <div className="mt-3.5 space-y-2">
          {e.outcomes.slice(0, 4).map((o, i) => (
            <div key={o.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
              <div className="min-w-0">
                <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span className="truncate">{e.kind === 'ladder' ? `By ${o.label}` : o.label}</span>
                  <span className="shrink-0 font-[600] tnum">{pct(o.p)}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-soft">
                  <div
                    className="h-1.5 rounded-full transition-[width] duration-700"
                    style={{ width: `${Math.max(1.5, o.p * 100)}%`, background: SERIES_COLORS[i] }}
                  />
                </div>
              </div>
              <div className="w-[64px] text-right">
                <Change d={o.d7} />
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

export function MarketDrawer({ e, onClose }: { e: MarketEvent; onClose: () => void }) {
  const [interval, setInterval_] = useState<'1w' | '1m' | '3m' | 'max'>('1m')
  const top = e.outcomes.slice(0, 4)
  const hist = useHistory(top.map((o) => o.token), interval)
  const series: Series[] = top.map((o, i) => ({
    id: o.token ?? o.label,
    label: e.kind === 'binary' ? 'Yes' : e.kind === 'ladder' ? `By ${o.label}` : o.label,
    color: SERIES_COLORS[i],
    points: hist[o.token ?? ''] ?? [],
  }))

  useEffect(() => {
    const k = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const lead = top[0]
  const ask = () => {
    const q =
      e.kind === 'binary'
        ? `Prediction markets (Polymarket) give "${e.title}" a ${pct(lead.p)} chance. What would it mean for the United States, and how should the President prepare?`
        : `On Polymarket, for "${e.title}", traders favour ${e.kind === 'ladder' ? `by ${lead.label}` : `"${lead.label}"`} at ${pct(lead.p)} (then ${top
            .slice(1, 3)
            .map((o) => `${o.label} ${pct(o.p)}`)
            .join(', ')}). What does that mean for the United States, and how should the President prepare?`
    sessionStorage.setItem('resolute:seed', q)
    onClose()
    go('council')
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/15" onClick={onClose}>
      <aside
        onClick={(ev) => ev.stopPropagation()}
        className="scroll-thin m-2 flex w-full max-w-[680px] flex-col overflow-y-auto rounded-[22px] bg-panel p-6 ring-1 ring-line"
      >
        <div className="flex items-start gap-3">
          {e.image && <img src={e.image} alt="" className="h-11 w-11 rounded-xl object-cover ring-1 ring-line" />}
          <div className="min-w-0 flex-1">
            <div className="text-[12px] text-ink-3">
              Polymarket · {money(e.volume)} traded{e.end ? ` · resolves ${new Date(e.end).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}
            </div>
            <h3 className="mt-0.5 text-[19px] leading-tight font-[560] tracking-[-0.02em]">{e.title}</h3>
          </div>
          <button onClick={onClose} aria-label="Close" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-soft">
            <X size={16} />
          </button>
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-[540]">Probability over time</span>
          <Segmented
            value={interval}
            onChange={setInterval_}
            options={[
              { value: '1w', label: '1W' },
              { value: '1m', label: '1M' },
              { value: '3m', label: '3M' },
              { value: 'max', label: 'All' },
            ]}
          />
        </div>
        <div className="mt-2">
          <ProbabilityChart series={series} height={280} midline={e.kind === 'binary'} />
        </div>
        {series.length > 1 && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            {series.map((s) => (
              <span key={s.id} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} /> {s.label}
              </span>
            ))}
          </div>
        )}

        <table className="mt-5 w-full text-[12.5px]">
          <thead>
            <tr className="text-left text-[11.5px] text-ink-3">
              <th className="pb-1.5 font-[500]">Outcome</th>
              <th className="pb-1.5 text-right font-[500]">Now</th>
              <th className="pb-1.5 text-right font-[500]">24h</th>
              <th className="pb-1.5 text-right font-[500]">7 days</th>
            </tr>
          </thead>
          <tbody>
            {e.outcomes.map((o) => (
              <tr key={o.label} className="border-t border-line">
                <td className="py-1.5 pr-2">{e.kind === 'ladder' ? `By ${o.label}` : o.label}</td>
                <td className="py-1.5 text-right font-[600] tnum">{pct(o.p)}</td>
                <td className="py-1.5 text-right text-ink-2 tnum">{`${o.d1 > 0 ? '+' : ''}${Math.round(o.d1 * 100)}`}</td>
                <td className="py-1.5 text-right text-ink-2 tnum">{`${o.d7 > 0 ? '+' : ''}${Math.round(o.d7 * 100)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-6 flex flex-wrap gap-2">
          <button onClick={ask} className="flex h-10 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white hover:opacity-90">
            <Users size={14} strokeWidth={1.75} /> Ask the council what it means
          </button>
          <a
            href={e.url}
            target="_blank"
            rel="noreferrer"
            className="flex h-10 items-center gap-1 rounded-full bg-soft px-4 text-[13px] text-ink-2 hover:text-ink"
          >
            View on Polymarket <ArrowUpRight size={13} />
          </a>
        </div>
      </aside>
    </div>
  )
}

/* ── The 2028 field: nomination vs presidency, a dumbbell per candidate ─────── */

type Candidate = { name: string; nomination: number; d7: number; presidency: number | null; token: string | null }
type Field = { D: { title: string; volume: number; url: string; candidates: Candidate[] } | null; R: Field['D']; winner_volume?: number }

function Field2028({ active }: { active: boolean }) {
  const [field, setField] = useState<Field | null>(null)
  useEffect(() => {
    if (active && !field) getJSON<Field>('/api/markets/2028').then(setField).catch(() => {})
  }, [active, field])
  if (!field || (!field.D && !field.R)) return null
  const all = [...(field.D?.candidates ?? []), ...(field.R?.candidates ?? [])]
  const max = Math.min(1, Math.ceil((Math.max(0.1, ...all.map((c) => Math.max(c.nomination, c.presidency ?? 0))) + 0.02) * 10) / 10)
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-[560] tracking-[-0.01em]">The 2028 field</h3>
          <p className="text-[12.5px] text-ink-3">
Nomination vs presidency
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11.5px] text-ink-2">
          <span className="flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="4.5" fill="#5c5c5e" /></svg> Nomination
          </span>
          <span className="flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="3.8" fill="#fff" stroke="#5c5c5e" strokeWidth="1.6" /></svg> Presidency
          </span>
        </div>
      </div>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        {(['D', 'R'] as const).map((party) =>
          field[party] ? (
            <div key={party}>
              <div className="mb-2 flex items-baseline justify-between">
                <span className="flex items-center gap-1.5 text-[13px] font-[560]">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: PARTY_COLOR[party] }} />
                  {party === 'D' ? 'Democrats' : 'Republicans'}
                </span>
                <a href={field[party]!.url} target="_blank" rel="noreferrer" className="text-[11.5px] text-ink-3 hover:text-ink">
                  {money(field[party]!.volume)} traded <ArrowUpRight size={11} className="inline" />
                </a>
              </div>
              <div className="space-y-1">
                {field[party]!.candidates.map((c) => (
                  <Dumbbell key={c.name} c={c} color={PARTY_COLOR[party]} max={max} />
                ))}
              </div>
              <div className="relative mt-1 ml-[140px] h-4 text-[10.5px] text-ink-3">
                {[0, 0.25, 0.5, 0.75, 1].filter((t) => t <= max + 1e-9).map((t) => (
                  <span key={t} className="absolute -translate-x-1/2 tnum" style={{ left: `${(t / max) * 100}%` }}>
                    {Math.round(t * 100)}%
                  </span>
                ))}
              </div>
            </div>
          ) : null,
        )}
      </div>
    </Card>
  )
}

function Dumbbell({ c, color, max }: { c: Candidate; color: string; max: number }) {
  const x = (p: number) => `${(Math.min(p, max) / max) * 100}%`
  const pts = Math.round(c.d7 * 100)
  return (
    <div
      className="group grid grid-cols-[140px_minmax(0,1fr)] items-center"
      title={`${c.name}: ${pct(c.nomination)} to win the nomination${c.presidency != null ? `, ${pct(c.presidency)} to win the presidency` : ''}${pts ? ` · ${pts > 0 ? '+' : ''}${pts} pts this week` : ''}`}
    >
      <div className="min-w-0 pr-3">
        <div className="truncate text-[12.5px] font-[520]">{c.name}</div>
        <div className="text-[11px] text-ink-3 tnum">
          {pct(c.nomination)} nom{c.presidency != null ? ` · ${pct(c.presidency)} pres` : ''}
          {pts ? ` · ${pts > 0 ? '▲' : '▼'}${Math.abs(pts)}` : ''}
        </div>
      </div>
      <div className="relative h-7 rounded-md group-hover:bg-soft">
        {[0.25, 0.5, 0.75].filter((t) => t < max).map((t) => (
          <span key={t} className="absolute top-1 bottom-1 w-px bg-line" style={{ left: x(t) }} />
        ))}
        {c.presidency != null && (
          <span
            className="absolute top-1/2 h-[2px] -translate-y-1/2 rounded"
            style={{ left: x(Math.min(c.presidency, c.nomination)), width: `calc(${x(Math.abs(c.nomination - c.presidency))})`, background: color, opacity: 0.45 }}
          />
        )}
        {c.presidency != null && (
          <span
            className="absolute top-1/2 h-[11px] w-[11px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white"
            style={{ left: x(c.presidency), boxShadow: `inset 0 0 0 2px ${color}` }}
          />
        )}
        <span
          className="absolute top-1/2 h-[13px] w-[13px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white"
          style={{ left: x(c.nomination), background: color }}
        />
      </div>
    </div>
  )
}

/* ── The midterms on a 3D map: each state raised by the market's confidence ── */

const NAME_TO_ABBR: Record<string, string> = Object.fromEntries(Object.entries(STATE_NAMES).map(([a, n]) => [n, a]))

function MidtermsMap({ races, active }: { races: Race[]; active: boolean }) {
  const [office, setOffice] = useState<'Senate' | 'Governor'>('Senate')
  const data = useMemo<StateDatum[]>(
    () =>
      races
        .filter((r) => r.office === office && NAME_TO_ABBR[r.where])
        .map((r) => ({
          abbr: NAME_TO_ABBR[r.where],
          value: r.morning,
          color: PARTY_COLOR[r.party ?? ''] ?? '#8b8b8f',
          label: `${r.where} · ${stripParty(r.winner)}`,
          detail: `${pct(r.morning)} on election morning · ${r.morning > 0.5 ? '✓ called' : 'upset'}`,
        })),
    [races, office],
  )
  const upsets = data.filter((d) => d.detail?.endsWith('upset')).length
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-[560] tracking-[-0.01em]">The map, as the money saw it</h3>
          <p className="font-mono text-[11.5px] text-ink-3">
            Height = winner's odds at 6 AM · {data.length} races · {upsets} upsets
          </p>
        </div>
        <Segmented value={office} onChange={setOffice} options={[{ value: 'Senate', label: 'Senate' }, { value: 'Governor', label: 'Governor' }]} />
      </div>
      <div className="mt-2">
        <USMap3D data={data} active={active} height={460} />
      </div>
    </Card>
  )
}
