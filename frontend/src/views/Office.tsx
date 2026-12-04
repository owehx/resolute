/**
 * An office: one advisor's own room. Not a chat — a desk of signature jobs that
 * return purpose-built documents, the instruments that office actually watches,
 * and a private line for everything else.
 */
import { ArrowLeft, ArrowUpRight, Loader2, Play, Sparkles, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AdvisorChat } from '../components/AdvisorChat'
import { KIND_LABEL, OfficeDocument } from '../components/Documents'
import { OfficeMarkets } from '../components/markets/OfficeMarkets'
import { USMap, type Layer } from '../components/USMap'
import { WorldWatch } from '../components/WorldWatch'
import { Avatar, Card, CardHead, Portrait, Segmented, Spark, cx } from '../components/ui'
import {
  getJSON,
  go,
  send,
  stream,
  surname,
  timeAgo,
  type Advisor,
  type SavedDocument,
  type Situation,
  type Tool,
} from '../lib/api'
import { handle, publish } from '../lib/commands'
import { Congress, Cyber, DebtTicker, ExecutiveOrders, Storms, YieldCurve } from './SituationRoom'

type Run = {
  key: number
  docId?: string
  tool: Tool
  input: string
  status: 'working' | 'done' | 'error'
  chars: number
  kind?: string
  data?: any
  error?: string
  at: string
}

// Documents in flight survive leaving and re-entering an office; finished ones are
// also kept on the server, so they survive a reload too.
const RUNS: Record<string, Run[]> = {}
let nextKey = 1

function fromSaved(d: SavedDocument, tools: Tool[]): Run {
  const tool =
    tools.find((t) => t.id === d.tool) ??
    ({ id: d.tool, label: d.tool, pitch: '', kind: d.kind, placeholder: '', example: '', needs_input: false } as Tool)
  return {
    key: nextKey++,
    docId: d.id,
    tool,
    input: d.input,
    status: 'done',
    chars: 0,
    kind: d.kind,
    data: d.data,
    at: new Date(d.created_at * 1000).toISOString(),
  }
}

export function Office({
  id,
  advisors,
  data,
  onPost,
}: {
  id: string
  advisors: Advisor[]
  data: Situation | null
  onPost: (draft: string) => void
}) {
  const advisor = advisors.find((a) => a.id === id)
  const [tools, setTools] = useState<Tool[]>([])
  const [active, setActive] = useState(0)
  const [input, setInput] = useState('')
  const [runs, setRuns] = useState<Run[]>(RUNS[id] ?? [])
  const autoRan = useRef<string | null>(null)

  useEffect(() => {
    setTools([])
    setActive(0)
    setInput('')
    setRuns(RUNS[id] ?? [])
    let live = true
    Promise.all([
      getJSON<{ tools: Tool[] }>(`/api/offices/${id}`),
      getJSON<{ documents: SavedDocument[] }>(`/api/offices/${id}/documents`).catch(() => ({ documents: [] })),
    ]).then(([o, d]) => {
      if (!live) return
      setTools(o.tools)
      setRuns((current) => {
        const known = new Set(current.map((r) => r.docId).filter(Boolean))
        return [...current, ...d.documents.filter((x) => !known.has(x.id)).map((x) => fromSaved(x, o.tools))]
      })
      // A job handed over from elsewhere (e.g. "Draft the announcement" after a decision).
      const handed = sessionStorage.getItem('resolute:office-run')
      if (handed) {
        try {
          const job = JSON.parse(handed) as { office: string; tool: string; input: string }
          const i = o.tools.findIndex((t) => t.id === job.tool)
          if (job.office === id && i >= 0 && autoRan.current !== handed) {
            sessionStorage.removeItem('resolute:office-run')
            autoRan.current = handed
            setActive(i)
            run(o.tools[i], job.input)
          }
        } catch {
          sessionStorage.removeItem('resolute:office-run')
        }
      }
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    RUNS[id] = runs
  }, [runs, id])

  const run = async (t: Tool, text: string) => {
    const key = nextKey++
    const entry: Run = { key, tool: t, input: text, status: 'working', chars: 0, at: new Date().toISOString() }
    setRuns((r) => [entry, ...r])
    const patch = (fn: (r: Run) => Run) => setRuns((all) => all.map((r) => (r.key === key ? fn(r) : r)))
    try {
      await stream(`/api/offices/${id}/run`, { tool: t.id, input: text }, (e) => {
        if (e.type === 'progress') patch((r) => ({ ...r, chars: e.chars }))
        if (e.type === 'result') patch((r) => ({ ...r, status: 'done', kind: e.kind, data: e.data, docId: e.id }))
        if (e.type === 'error') patch((r) => ({ ...r, status: 'error', error: e.error }))
      })
    } catch (err: any) {
      patch((r) => ({ ...r, status: 'error', error: String(err?.message ?? err) }))
    }
  }

  const discard = (r: Run) => {
    setRuns((all) => all.filter((x) => x.key !== r.key))
    if (r.docId) send(`/api/documents/${r.docId}`, 'DELETE').catch(() => {})
  }

  /* ── Voice / command bus: run a desk job in this office ── */
  const latest = useRef({ id, tools, run })
  latest.current = { id, tools, run }
  useEffect(() => {
    publish({ office: id })
    return () => publish({ office: null })
  }, [id])
  useEffect(() => {
    if (!tools.length) return
    return handle('run_office_tool', async (c) => {
      const want = (c.office || '').toLowerCase()
      // The route may be switching to another office: give it a moment to mount and load its desk.
      for (let i = 0; i < 50 && (latest.current.id !== want || !latest.current.tools.length); i++) {
        if (!window.location.hash.startsWith(`#office/${want}`)) break
        await new Promise((r) => setTimeout(r, 100))
      }
      const { id: here, tools: desk, run: runTool } = latest.current
      if (here !== want) return { ok: false, message: `Open the ${want} office first.` }
      const q = (c.tool || '').toLowerCase().trim()
      const t =
        desk.find((x) => x.id === q) ??
        desk.find((x) => x.label.toLowerCase() === q) ??
        desk.find((x) => x.label.toLowerCase().includes(q) || (q && q.includes(x.id))) ??
        bestTool(desk, q)
      if (!t) return { ok: false, message: `This office's desk has: ${desk.map((x) => `${x.id} (${x.label})`).join(', ')}.` }
      const input = (c.input ?? '').trim() || (t.needs_input ? t.example : '')
      setActive(desk.indexOf(t))
      runTool(t, input)
      return { ok: true, message: `Running ${t.label}${input ? ` on "${input.slice(0, 80)}"` : ''}…`, data: { tool: t.id, input } }
    })
  }, [id, tools])

  if (!advisor) return null
  const tool = tools[active]
  const first = surname(advisor.person)

  const submit = () => {
    if (!tool) return
    if (tool.needs_input && !input.trim()) return
    run(tool, input.trim())
    setInput('')
  }

  return (
    <div className="space-y-4 pb-6">
      {/* Hero */}
      <section
        className="relative overflow-hidden rounded-[22px]"
        style={{ background: `color-mix(in srgb, ${advisor.color} 11%, #fbfaf8)` }}
      >
        <button
          onClick={() => go('advisors')}
          className="absolute top-4 right-4 z-10 flex h-8 items-center gap-1.5 rounded-full bg-white/80 px-3 text-[12.5px] text-ink-2 hover:text-ink"
        >
          <ArrowLeft size={14} strokeWidth={1.75} /> All offices
        </button>
        <div className="grid items-center gap-2 md:grid-cols-[250px_1fr]">
          <div className="p-5 md:p-6 md:pr-0">
            <Portrait id={advisor.id} color={advisor.color} label={advisor.person} className="mx-auto aspect-[4/5] w-[220px] overflow-hidden rounded-[18px] md:w-full" />
          </div>
          <div className="px-6 pt-2 pb-7 md:pt-14 md:pl-6">
            <div className="text-[12.5px] font-[500]" style={{ color: advisor.color }}>
              {advisor.office}
            </div>
            <h1 className="mt-1 text-[34px] leading-[1.05] font-[560] tracking-[-0.035em]">{advisor.person}</h1>
            <div className="mt-1 text-[15px] text-ink-2">{advisor.name}</div>
            <p className="mt-3 max-w-[620px] text-[14px] text-ink">{advisor.mandate}</p>
            {data && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {statusChips(advisor.id, data).map((c) => (
                  <span key={c} className="rounded-full bg-white/85 px-3 py-1 text-[12.5px] font-[500] text-ink">
                    {c}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        {/* The desk */}
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHead title="The desk" hint={`Jobs ${first}'s office does for you`} />
            <div className="grid gap-2 px-4 sm:grid-cols-2">
              {tools.map((t, i) => (
                <button
                  key={t.id}
                  onClick={() => setActive(i)}
                  className={cx(
                    'rounded-2xl px-4 py-3 text-left transition-colors',
                    i === active ? 'bg-ink text-white' : 'bg-soft hover:bg-[#ededef]',
                  )}
                >
                  <div className="text-[14px] font-[540]">{t.label}</div>
                  <div className={cx('mt-0.5 text-[12.5px]', i === active ? 'text-white/65' : 'text-ink-3')}>{t.pitch}</div>
                </button>
              ))}
            </div>
            {tool && (
              <div className="p-4">
                {tool.needs_input ? (
                  <div className="rounded-[22px] bg-soft p-2 focus-within:ring-1 focus-within:ring-[#cfd3f3]">
                    <textarea
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault()
                          submit()
                        }
                      }}
                      rows={2}
                      placeholder={tool.placeholder}
                      className="block w-full resize-none bg-transparent px-3 pt-2 text-[15px] outline-none placeholder:text-ink-3"
                    />
                    <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
                      {tool.example ? (
                        <button
                          onClick={() => run(tool, tool.example)}
                          className="flex min-w-0 items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[12px] text-ink-2 hover:text-ink"
                        >
                          <Sparkles size={12} strokeWidth={1.75} className="shrink-0" />
                          <span className="truncate">Try: {tool.example}</span>
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        onClick={submit}
                        disabled={!input.trim()}
                        className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white disabled:opacity-25"
                      >
                        <Play size={13} strokeWidth={2} fill="currentColor" /> {tool.label}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => run(tool, '')}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-ink text-[14px] font-[500] text-white hover:opacity-90"
                  >
                    <Play size={14} strokeWidth={2} fill="currentColor" /> {tool.label} — from today's live data
                  </button>
                )}
              </div>
            )}
          </Card>

          {runs.map((r) => (
            <RunCard
              key={r.key}
              run={r}
              advisor={advisor}
              onClose={() => discard(r)}
              onCheckPost={onPost}
            />
          ))}

          {runs.length === 0 && (
            <div className="rounded-2xl px-2 text-[13px] text-ink-3">
              Pick a job above. The office reads its live feeds and hands back a document, not a chat reply.
            </div>
          )}
        </div>

        {/* Instruments + private line */}
        <div className="min-w-0 space-y-4">
          {data && <Instruments id={advisor.id} data={data} />}
          <OfficeMarkets office={advisor.id} name={surname(advisor.person)} />
          <AdvisorChat advisor={advisor} inline />
        </div>
      </div>
    </div>
  )
}

function RunCard({
  run,
  advisor,
  onClose,
  onCheckPost,
}: {
  run: Run
  advisor: Advisor
  onClose: () => void
  onCheckPost: (t: string) => void
}) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center gap-3 px-5 pt-4 pb-3">
        <Avatar id={advisor.id} color={advisor.color} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-[540]">
            {KIND_LABEL[run.kind ?? run.tool.kind] ?? run.tool.label}
            {run.input && <span className="font-[420] text-ink-3"> · {run.input}</span>}
          </div>
          <div className="text-[12px] text-ink-3">
            {run.status === 'working'
              ? `${surname(advisor.person)}'s office is working · ${run.chars ? `${run.chars.toLocaleString()} characters drafted` : 'reading the live feeds'}`
              : run.status === 'error'
                ? 'Could not finish'
                : `Filed ${timeAgo(run.at)}`}
          </div>
        </div>
        {run.status === 'working' ? (
          <Loader2 size={16} className="animate-spin text-ink-3" />
        ) : (
          <button onClick={onClose} aria-label="Discard" title="Discard this document" className="flex h-8 w-8 items-center justify-center rounded-full text-ink-3 hover:bg-soft">
            <X size={15} strokeWidth={1.75} />
          </button>
        )}
      </div>
      <div className="px-5 pb-5">
        {run.status === 'working' && (
          <div className="space-y-2">
            {[88, 72, 94, 60].map((w, i) => (
              <div key={i} className="h-3 animate-pulse rounded-full bg-soft" style={{ width: `${w}%`, animationDelay: `${i * 120}ms` }} />
            ))}
          </div>
        )}
        {run.status === 'error' && <p className="rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{run.error}</p>}
        {run.status === 'done' && run.data && <OfficeDocument kind={run.kind!} data={run.data} onCheckPost={onCheckPost} />}
      </div>
    </Card>
  )
}

/* ── What each office watches ─────────────────────────────────────────────── */

function statusChips(id: string, d: Situation): string[] {
  const k = (label: string) => d.labor?.kitchen?.find((x) => x.label === label)?.yoy
  const pct = (v: number | null | undefined) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`)
  const tn = (x: number) => `$${(x / 1e12).toFixed(2)}T`
  const topCountry = topCountries(d)[0]
  switch (id) {
    case 'treasury':
      return [
        d.debt ? `Debt +$${((d.debt.per_second * 86400) / 1e9).toFixed(1)}B a day` : '',
        d.yields ? `10-year ${d.yields.ten_year.toFixed(2)}%` : '',
        d.deficit ? `${d.deficit.fiscal_year} deficit ${tn(d.deficit.deficit)}` : '',
      ]
    case 'nec':
      return [
        d.labor ? `Unemployment ${d.labor.unemployment.value}%` : '',
        d.labor ? `CPI ${d.labor.inflation.value}%` : '',
        `Gasoline ${pct(k('Gasoline'))} a year`,
        `Groceries ${pct(k('Groceries'))}`,
      ]
    case 'dhs':
      return [
        `${d.weather.severe} severe alerts`,
        `${d.fema.last_30d} FEMA declarations in 30 days`,
        `${d.fires.uncontained} fires under half contained`,
        `${d.storms.count} tropical cyclones`,
      ]
    case 'hhs':
      return [
        `${healthAlerts(d).length} heat, cold or air-quality alerts`,
        `Medical care ${pct(k('Medical care'))} a year`,
        `${d.fires.uncontained} uncontained fires`,
      ]
    case 'energy':
      return [
        d.space_weather ? `Kp ${d.space_weather.kp.toFixed(1)}${d.space_weather.storm ? ` · ${d.space_weather.storm}` : ' · quiet'}` : '',
        `Gasoline ${pct(k('Gasoline'))}`,
        `Electricity ${pct(k('Electricity'))}`,
        `${(d.fires.acres / 1e6).toFixed(2)}M acres burning`,
      ]
    case 'dni':
    case 'ostp':
      return [
        `${d.cyber.last_30d} newly exploited vulnerabilities`,
        `${d.cyber.ransomware_30d} tied to ransomware`,
        topCountry ? `Most in the news: ${topCountry[0]}` : '',
      ]
    case 'counsel':
      return [
        d.executive_orders[0] ? `Latest: EO ${d.executive_orders[0].number ?? ''} · ${d.executive_orders[0].date}` : '',
        `${d.congress.length} bills moving`,
      ]
    case 'omb':
      return [
        d.deficit ? `${d.deficit.fiscal_year} deficit ${tn(d.deficit.deficit)}` : '',
        d.deficit ? `Outlays ${tn(d.deficit.outlays)}` : '',
        d.debt ? `Debt ${tn(d.debt.latest.total)}` : '',
      ]
    case 'comms':
      return [`${Object.values(d.news).flat().length} stories on the wire`, topCountry ? `Abroad: ${topCountry[0]}` : '']
    default:
      return topCountries(d)
        .slice(0, 3)
        .map(([c, n]) => `${c} · ${n} ${n === 1 ? 'story' : 'stories'}`)
  }
}

const COUNTRIES = ['Ukraine', 'Russia', 'China', 'Israel', 'Iran', 'Gaza', 'Taiwan', 'Venezuela', 'Mexico', 'Canada', 'India', 'North Korea', 'Japan', 'Syria', 'Saudi', 'Lebanon', 'Yemen', 'Cuba', 'Greenland', 'Panama']

function topCountries(d: Situation): [string, number][] {
  const titles = Object.values(d.news)
    .flat()
    .map((n) => n.title)
  return COUNTRIES.map((c) => [c, titles.filter((t) => t.includes(c)).length] as [string, number])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
}

function healthAlerts(d: Situation) {
  return d.weather.alerts.filter((a) => /heat|cold|freeze|frost|air quality|smoke|wind chill/i.test(a.event))
}

function Instruments({ id, data }: { id: string; data: Situation }) {
  const ask = (q: string) => {
    sessionStorage.setItem('resolute:seed', q)
    go('council')
  }
  switch (id) {
    case 'treasury':
      return (
        <>
          <DebtCard data={data} />
          <DeficitChart data={data} />
          <YieldCurve data={data} />
        </>
      )
    case 'omb':
      return (
        <>
          <DeficitChart data={data} />
          <DebtCard data={data} />
          <Congress data={data} onAsk={ask} />
        </>
      )
    case 'nec':
      return (
        <>
          <KitchenTable data={data} />
          <JobsCard data={data} />
          <Headlines data={data} desks={['economy']} />
        </>
      )
    case 'dhs':
      return (
        <>
          <MapCard data={data} />
          <Storms data={data} onAsk={ask} />
        </>
      )
    case 'hhs':
      return (
        <>
          <HealthAlerts data={data} />
          <Headlines data={data} desks={['health']} />
          <KitchenTable data={data} only={['Medical care', 'Groceries', 'Shelter']} />
        </>
      )
    case 'energy':
      return (
        <>
          <SpaceWeather data={data} />
          <KitchenTable data={data} only={['Gasoline', 'Electricity']} />
          <Storms data={data} onAsk={ask} />
          <Headlines data={data} desks={['energy']} />
        </>
      )
    case 'dni':
      return (
        <>
          <Cyber data={data} onAsk={ask} />
          <WorldWatch data={data} compact />
        </>
      )
    case 'ostp':
      return (
        <>
          <Headlines data={data} desks={['tech']} />
          <Cyber data={data} onAsk={ask} />
          <SpaceWeather data={data} />
        </>
      )
    case 'counsel':
      return (
        <>
          <ExecutiveOrders data={data} />
          <Headlines data={data} desks={['courts']} />
          <Congress data={data} onAsk={ask} />
        </>
      )
    case 'comms':
      return (
        <>
          <PostPrompt />
          <Headlines data={data} desks={['white-house', 'congress']} title="What the press is writing" />
        </>
      )
    case 'defense':
      return (
        <>
          <Headlines data={data} desks={['defense']} />
          <WorldWatch data={data} compact />
        </>
      )
    case 'state':
    case 'nsa':
    default:
      return (
        <>
          <WorldWatch data={data} compact />
          <Headlines data={data} desks={id === 'state' ? ['world'] : ['defense', 'world']} />
        </>
      )
  }
}

function DebtCard({ data }: { data: Situation }) {
  if (!data.debt) return null
  return (
    <Card className="p-5">
      <div className="text-[12.5px] text-ink-3">National debt · live</div>
      <div className="mt-1.5 truncate text-[26px] font-[540] tracking-[-0.03em]">
        <DebtTicker debt={data.debt} />
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="text-[12.5px] text-ink-2">
          +${((data.debt.per_second * 86400) / 1e9).toFixed(1)}B a day · ${Math.round(data.debt.per_second).toLocaleString()} a second
        </div>
        <Spark values={data.debt.series.filter((_, i) => i % 5 === 0).map((r) => r.total)} width={110} height={36} />
      </div>
    </Card>
  )
}

function DeficitChart({ data }: { data: Situation }) {
  const d = data.deficit
  if (!d) return null
  const vals = d.months.map((m) => m.deficit ?? 0)
  const max = Math.max(...vals.map(Math.abs), 1)
  return (
    <Card>
      <CardHead title="The deficit, month by month" hint={`${d.fiscal_year} · Treasury`} />
      <div className="px-5 pb-5">
        <div className="flex h-36 items-center gap-1.5">
          {d.months.map((m) => {
            const v = m.deficit ?? 0
            const h = (Math.abs(v) / max) * 50
            return (
              <div key={m.month} className="flex h-full flex-1 flex-col items-center" title={`${m.month}: ${(v / 1e9).toFixed(0)}B`}>
                <div className="flex h-1/2 w-full items-end">
                  {v > 0 && <div className="w-full rounded-t-md bg-bad/80" style={{ height: `${h * 2}%` }} />}
                </div>
                <div className="flex h-1/2 w-full items-start">
                  {v < 0 && <div className="w-full rounded-b-md bg-good/80" style={{ height: `${h * 2}%` }} />}
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-1 flex gap-1.5">
          {d.months.map((m) => (
            <div key={m.month} className="flex-1 text-center text-[10.5px] text-ink-3">
              {m.month[0]}
            </div>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {[
            ['Took in', d.receipts],
            ['Spent', d.outlays],
            ['Borrowed', d.deficit],
          ].map(([l, v]) => (
            <div key={l as string} className="rounded-xl bg-soft px-3 py-2">
              <div className="text-[11.5px] text-ink-3">{l}</div>
              <div className="tnum text-[16px] font-[540]">${((v as number) / 1e12).toFixed(2)}T</div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  )
}

function KitchenTable({ data, only }: { data: Situation; only?: string[] }) {
  const items = (data.labor?.kitchen ?? []).filter((k) => k.yoy != null && (!only || only.includes(k.label)))
  if (!items.length) return null
  const max = Math.max(...items.map((k) => Math.abs(k.yoy!)), 1)
  return (
    <Card>
      <CardHead title="The kitchen table" hint={`Prices vs a year ago · BLS, ${data.labor?.inflation.period}`} />
      <div className="space-y-2.5 px-5 pb-5">
        {items.map((k) => (
          <div key={k.id} className="grid grid-cols-[110px_1fr_56px] items-center gap-3">
            <span className="text-[13.5px]">{k.label}</span>
            <span className="h-2 overflow-hidden rounded-full bg-soft">
              <span
                className={cx('block h-full rounded-full', k.yoy! > 4 ? 'bg-bad' : k.yoy! > 0 ? 'bg-warn' : 'bg-good')}
                style={{ width: `${(Math.abs(k.yoy!) / max) * 100}%` }}
              />
            </span>
            <span className={cx('tnum text-right text-[13.5px] font-[540]', k.yoy! > 4 ? 'text-bad' : k.yoy! < 0 ? 'text-good' : '')}>
              {k.yoy! > 0 ? '+' : ''}
              {k.yoy}%
            </span>
          </div>
        ))}
      </div>
    </Card>
  )
}

function JobsCard({ data }: { data: Situation }) {
  const l = data.labor
  if (!l) return null
  return (
    <Card className="p-5">
      <div className="flex items-end justify-between gap-4">
        <div>
          <div className="text-[12.5px] text-ink-3">Unemployment · {l.unemployment.period}</div>
          <div className="tnum mt-1.5 text-[30px] font-[540] tracking-[-0.03em]">{l.unemployment.value}%</div>
          <div className="text-[12.5px] text-ink-2">Was {l.unemployment.prev}% · CPI {l.inflation.value}%</div>
        </div>
        <Spark values={l.unemployment.series} width={150} height={48} />
      </div>
    </Card>
  )
}

function SpaceWeather({ data }: { data: Situation }) {
  const w = data.space_weather
  if (!w) return null
  const max = 9
  return (
    <Card>
      <CardHead title="Geomagnetic activity" hint="NOAA · 3-hour Kp, last 72 hours" right={<span className={cx('rounded-full px-2.5 py-1 text-[12px] font-[500]', w.storm ? 'bg-warn-soft text-warn' : 'bg-good-soft text-good')}>{w.storm ? `${w.storm} storm` : 'Quiet'}</span>} />
      <div className="px-5 pb-5">
        <div className="flex h-24 items-end gap-1">
          {w.series.map((kp, i) => (
            <div
              key={i}
              className={cx('flex-1 rounded-t', kp >= 5 ? 'bg-bad' : kp >= 4 ? 'bg-warn' : 'bg-accent/70')}
              style={{ height: `${Math.max(4, (kp / max) * 100)}%` }}
            />
          ))}
        </div>
        <p className="mt-2 text-[12.5px] text-ink-2">
          Kp {w.kp.toFixed(1)} now. At Kp 5+ (G1) grid operators watch transformers; G4–G5 can trip them.
        </p>
      </div>
    </Card>
  )
}

function HealthAlerts({ data }: { data: Situation }) {
  const alerts = healthAlerts(data).slice(0, 7)
  return (
    <Card>
      <CardHead title="Health-relevant weather" hint="Heat, cold and air quality · NWS" />
      <ul className="px-2 pb-3">
        {alerts.length ? (
          alerts.map((a) => (
            <li key={a.id} className="rounded-xl px-3 py-2 hover:bg-softer">
              <div className="text-[13.5px] font-[480]">{a.event}</div>
              <div className="truncate text-[12.5px] text-ink-3">
                {a.states.join(', ')} · {a.area}
              </div>
            </li>
          ))
        ) : (
          <li className="px-3 py-2 text-[13px] text-ink-3">No heat, cold or air-quality alerts right now.</li>
        )}
      </ul>
    </Card>
  )
}

function Headlines({ data, desks, title }: { data: Situation; desks: string[]; title?: string }) {
  const items = useMemo(
    () =>
      desks
        .flatMap((d) => data.news[d] ?? [])
        .sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''))
        .slice(0, 7),
    [data.news, desks],
  )
  return (
    <Card>
      <CardHead title={title ?? `${desks.map((d) => data.desks[d] ?? d).join(' & ')} desk`} hint="Past 48 hours" />
      <ul className="px-2 pb-3">
        {items.map((n) => (
          <li key={n.url}>
            <a href={n.url} target="_blank" rel="noreferrer" className="block rounded-xl px-3 py-2 hover:bg-softer">
              <div className="line-clamp-2 text-[13.5px] font-[460]">{n.title}</div>
              <div className="text-[12px] text-ink-3">
                {n.source} · {timeAgo(n.published)}
              </div>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function MapCard({ data }: { data: Situation }) {
  const [layer, setLayer] = useState<Layer>('weather')
  return (
    <Card>
      <CardHead
        title="Where it's happening"
        right={
          <Segmented
            value={layer}
            onChange={setLayer}
            options={[
              { value: 'weather', label: 'Alerts' },
              { value: 'disasters', label: 'FEMA' },
              { value: 'fires', label: 'Fires' },
            ]}
          />
        }
      />
      <div className="px-3 pb-3">
        <USMap data={data} layer={layer} selected={null} onSelect={() => {}} />
      </div>
    </Card>
  )
}

function PostPrompt() {
  return (
    <Card className="p-5">
      <div className="text-[14px] font-[540]">About to post something?</div>
      <p className="mt-1 text-[13px] text-ink-2">
        Run it past five offices first — press, legal, markets, allies and security — in about twenty seconds.
      </p>
      <button
        onClick={() => go('post')}
        className="mt-3 flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white"
      >
        Before you post <ArrowUpRight size={14} />
      </button>
    </Card>
  )
}

/** The desk job whose label shares the most words with what was asked. */
function bestTool(desk: Tool[], q: string): Tool | undefined {
  const words = new Set(q.match(/[a-z]+/g) ?? [])
  let best: Tool | undefined
  let score = 0
  for (const t of desk) {
    const tw = `${t.label} ${t.pitch}`.toLowerCase().match(/[a-z]{3,}/g) ?? []
    const hits = tw.filter((w) => words.has(w)).length
    if (hits > score) {
      score = hits
      best = t
    }
  }
  return best
}
