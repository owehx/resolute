/**
 * The war game. A crisis lands on the President's desk; the council proposes three
 * courses of action; the President decides; the World (an AI game master grounded in
 * today's live data) answers — adversaries move, markets and approval react, tension
 * rises or falls. After the last turn, a war-college after-action report and a grade.
 */
import {
  ArrowRight,
  Biohazard,
  Building2,
  ChevronDown,
  Clock,
  Flag,
  GitBranch,
  Landmark,
  Lightbulb,
  Loader2,
  MapPin,
  Newspaper,
  Play,
  Radio,
  RotateCcw,
  Send,
  Ship,
  Sparkles,
  Swords,
  Users,
  Wind,
  Zap,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Globe, type Marker } from '../components/globe/Globe'
import { Avatar, Card, Pill, cx } from '../components/ui'
import {
  INDICATORS,
  IndicatorTiles,
  TensionMeter,
  TrendChart,
  band,
  type Indicators,
} from '../components/wargame/Indicators'
import { ENGINE_LABEL, getJSON, go, stream, type Advisor } from '../lib/api'
import { handle, publish } from '../lib/commands'

/* ── Shapes ──────────────────────────────────────────────────────────────── */

type Option = { id: string; label: string; what: string; proposed_by: string; risk: 'low' | 'medium' | 'high' }

type Turn = {
  title: string
  clock: string
  headline: string
  situation: string
  consequence: string
  location: { name: string; lat: number; lon: number }
  events: { actor: string; text: string }[]
  council: { advisor: string; quote: string }[]
  indicators: Indicators
  options: Option[]
  status: 'ongoing' | 'resolved' | 'catastrophe'
  choice?: string
}

type Report = {
  grade: string
  verdict: string
  went_right: string[]
  went_wrong: string[]
  turning_point: string
  counterfactual: string
  lesson: string
}

type Scenario = { id: string; title: string; icon: string; brief: string }

type Phase = 'setup' | 'starting' | 'playing' | 'moving' | 'reporting' | 'over'

type Game = {
  phase: Phase
  scenario: string
  scenarioTitle: string
  custom: string
  turns: number
  history: Turn[]
  report?: Report
  chars: number
  error?: string
  pending?: string
  engine?: string
  retry?: () => void
}

const FRESH: Game = { phase: 'setup', scenario: '', scenarioTitle: '', custom: '', turns: 4, history: [], chars: 0 }

// The game survives switching tabs for the rest of the visit.
let kept: Game = FRESH

const ICONS: Record<string, typeof Ship> = { ship: Ship, zap: Zap, wind: Wind, landmark: Landmark, biohazard: Biohazard, building: Building2 }

const RISK_TONE = { low: 'good', medium: 'warn', high: 'bad' } as const

const TICKER = [
  'Adversaries are weighing their response',
  'Markets are pricing it in',
  'Allied capitals are on the phone',
  'Cable news has the story',
  'The Pentagon is updating options',
  'Congressional leaders want a briefing',
  'Intelligence is revising its estimate',
  'Your order is going out',
]

/** What the server needs to remember of a turn: none of the presentation. */
const slim = (t: Turn) => ({
  title: t.title,
  clock: t.clock,
  headline: t.headline,
  situation: t.situation,
  consequence: t.consequence,
  indicators: t.indicators,
  location: t.location,
  ...(t.choice ? { choice: t.choice } : {}),
})

/* ── The view ────────────────────────────────────────────────────────────── */

export function WarGame({ advisors, active }: { advisors: Advisor[]; active: boolean }) {
  const [g, setG] = useState<Game>(kept)
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const abort = useRef<AbortController | null>(null)
  const roster = useMemo(() => Object.fromEntries(advisors.map((a) => [a.id, a])), [advisors])

  // Module state is updated synchronously, so a move or a retry always reads the game as it is now.
  const set = (fn: (p: Game) => Game) => {
    kept = fn(kept)
    setG(kept)
  }

  useEffect(() => {
    getJSON<{ scenarios: Scenario[] }>('/api/wargame/scenarios')
      .then((r) => setScenarios(r.scenarios))
      .catch(() => {})
  }, [])

  useEffect(() => () => abort.current?.abort(), [])

  /** Run one call to the World; resolves with its result, or null on failure. */
  const ask = async <T,>(path: string, body: unknown, retry: () => void): Promise<T | null> => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    const got: { out: T | null; failure: string | null } = { out: null, failure: null }
    try {
      await stream(
        path,
        body,
        (e) => {
          if (e.type === 'session') set((p) => ({ ...p, engine: e.provider }))
          if (e.type === 'progress') set((p) => ({ ...p, chars: e.chars }))
          if (e.type === 'retry') set((p) => ({ ...p, chars: 0 }))
          if (e.type === 'result') got.out = e.data as T
          if (e.type === 'error') got.failure = e.error
        },
        ctrl.signal,
      )
    } catch (err: any) {
      if (err?.name === 'AbortError') return null
      got.failure = String(err?.message ?? err)
    }
    if (!got.out) set((p) => ({ ...p, error: got.failure ?? 'The World did not answer.', retry }))
    return got.out
  }

  const begin = async (scenario: string, title: string, custom = '') => {
    const turns = kept.turns
    set(() => ({ ...FRESH, phase: 'starting', scenario, scenarioTitle: title, custom, turns }))
    const t = await ask<Turn>('/api/wargame/start', { scenario, custom, turns }, () => begin(scenario, title, custom))
    if (t) set((p) => ({ ...p, phase: 'playing', history: [t], scenarioTitle: t.title || title, error: undefined, retry: undefined }))
  }

  const finish = async (history: Turn[], title: string) => {
    set((p) => ({ ...p, phase: 'reporting', chars: 0, error: undefined }))
    const r = await ask<Report>('/api/wargame/report', { title, history: history.map(slim) }, () => finish(history, title))
    if (r) set((p) => ({ ...p, phase: 'over', report: r, error: undefined, retry: undefined }))
  }

  const decide = async (choice: string) => {
    const before = kept
    if (!before.history.length || before.phase !== 'playing') return
    const title = before.scenarioTitle
    const history = before.history
    set((p) => ({ ...p, phase: 'moving', pending: choice, chars: 0, error: undefined }))
    const t = await ask<Turn>(
      '/api/wargame/turn',
      { title, history: history.map(slim), choice, turns: before.turns },
      () => {
        set((p) => ({ ...p, phase: 'playing' }))
        decide(choice)
      },
    )
    if (!t) return
    const next = [...history.slice(0, -1), { ...history[history.length - 1], choice }, t]
    set((p) => ({ ...p, phase: 'playing', history: next, pending: undefined, error: undefined, retry: undefined }))
    if (next.length >= before.turns || t.status !== 'ongoing') finish(next, title)
  }

  const reset = () => {
    abort.current?.abort()
    set((p) => ({ ...FRESH, turns: p.turns }))
  }

  /* ── Voice / command bus ── */
  const latest = useRef({ begin, scenarios })
  latest.current = { begin, scenarios }

  useEffect(
    () =>
      handle('start_wargame', (c) => {
        const id = (c.scenario || 'news').toLowerCase()
        if (!window.location.hash.startsWith('#wargame')) go('wargame')
        if (id === 'custom') {
          const text = c.custom?.trim()
          if (!text) return { ok: false, message: 'Tell me the crisis you want to play.' }
          set((p) => ({ ...p, custom: text }))
          latest.current.begin('custom', 'Your crisis', text)
          return { ok: true, message: 'Starting your crisis. The World is setting the scene…' }
        }
        if (id === 'news') {
          latest.current.begin('news', "From today's headlines")
          return { ok: true, message: "Building a crisis from today's headlines…" }
        }
        const sc = latest.current.scenarios.find((x) => x.id === id || x.title.toLowerCase().includes(id))
        if (!sc) {
          latest.current.begin('news', "From today's headlines")
          return { ok: true, message: `I don't have "${c.scenario}", so I started one from today's headlines.` }
        }
        latest.current.begin(sc.id, sc.title)
        return { ok: true, message: `Starting ${sc.title}. The World is setting the scene…` }
      }),
    [],
  )

  // Tell the aide what is on screen.
  const last = g.history[g.history.length - 1]
  useEffect(() => {
    publish({
      wargame:
        g.phase === 'setup'
          ? null
          : {
              title: g.scenarioTitle,
              turn: g.history.length,
              headline: last?.headline,
              options: g.phase === 'playing' ? (last?.options ?? []).map((o) => `${o.id}. ${o.label}`) : [],
            },
    })
  }, [g.phase, g.scenarioTitle, g.history.length, last?.headline, last?.options])

  if (g.phase === 'setup' || (g.phase === 'starting' && !g.history.length)) {
    return (
      <Setup
        g={g}
        scenarios={scenarios}
        onTurns={(turns) => set((p) => ({ ...p, turns }))}
        onCustom={(custom) => set((p) => ({ ...p, custom }))}
        onBegin={begin}
        onCancel={reset}
      />
    )
  }

  const turn = g.history[g.history.length - 1]
  const series = g.history.map((t) => t.indicators)
  const final = g.phase === 'reporting' || g.phase === 'over'

  return (
    <div className="mx-auto max-w-[1280px] pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-white">
          <Swords size={16} strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-[560] tracking-[-0.02em]">{g.scenarioTitle}</div>
          <div className="text-[12.5px] text-ink-3">
            {final
              ? turn.status === 'catastrophe'
                ? `Ended in catastrophe after ${g.history.length} turns`
                : turn.status === 'resolved' && g.history.length < g.turns
                  ? `Resolved after ${g.history.length} turns`
                  : `All ${g.history.length} turns played`
              : `Turn ${g.history.length} of ${g.turns}`}
            {g.engine && ` · the World runs on ${ENGINE_LABEL[g.engine] ?? g.engine}`}
          </div>
        </div>
        <TurnDots total={final ? g.history.length : g.turns} done={g.history.length} moving={g.phase === 'moving'} />
        <button onClick={reset} className="flex h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-[12.5px] text-ink-2 ring-1 ring-line hover:text-ink">
          <RotateCcw size={13} strokeWidth={1.75} /> New game
        </button>
      </div>

      {g.phase === 'over' && g.report && (
        <ReportCard report={g.report} history={g.history} title={g.scenarioTitle} onAgain={reset} />
      )}
      {g.phase === 'reporting' && <Working title="The review board is grading your crisis" chars={g.chars} />}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_370px]">
        <div className="min-w-0 space-y-4">
          <TurnCard turn={turn} roster={roster} index={g.history.length} previousChoice={g.history[g.history.length - 2]?.choice} />

          {g.error && (
            <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-bad-soft px-4 py-3 text-[13px] text-bad">
              <span className="min-w-0 flex-1">{g.error}</span>
              {g.retry && (
                <button onClick={g.retry} className="h-8 rounded-full bg-panel px-3 text-[12.5px] font-[500] text-ink ring-1 ring-line">
                  Try again
                </button>
              )}
            </div>
          )}

          {g.phase === 'moving' ? (
            <Working title="The world is moving" chars={g.chars} order={g.pending} />
          ) : (
            !final && g.phase === 'playing' && <Orders turn={turn} roster={roster} onDecide={decide} />
          )}

          {g.history.length > 1 && <Timeline history={g.history} />}
        </div>

        <div className="min-w-0 space-y-4">
          <Card className="p-4">
            <TensionMeter series={series.map((s) => s.tension)} />
            <div className="mt-4">
              <IndicatorTiles history={series} />
            </div>
          </Card>
          <MiniGlobe turn={turn} active={active} />
        </div>
      </div>
    </div>
  )
}

/* ── Setup ───────────────────────────────────────────────────────────────── */

function Setup({
  g,
  scenarios,
  onTurns,
  onCustom,
  onBegin,
  onCancel,
}: {
  g: Game
  scenarios: Scenario[]
  onTurns: (n: number) => void
  onCustom: (s: string) => void
  onBegin: (scenario: string, title: string, custom?: string) => void
  onCancel: () => void
}) {
  const starting = g.phase === 'starting'
  return (
    <div className="mx-auto max-w-[1080px] pb-10">
      <section className="relative overflow-hidden rounded-[24px] bg-[#0b1120] px-7 py-8 text-white md:px-10 md:py-10">
        <div
          className="pointer-events-none absolute inset-0 opacity-60"
          style={{
            background:
              'radial-gradient(600px 260px at 85% 10%, rgba(232,89,58,.28), transparent 60%), radial-gradient(500px 240px at 10% 110%, rgba(94,106,210,.35), transparent 60%)',
          }}
        />
        <div className="relative">
          <div className="flex items-center gap-2 text-[12px] font-[600] tracking-wide text-white/55 uppercase">
            <Swords size={14} /> Crisis simulation
          </div>
          <h1 className="mt-2 text-[34px] leading-[1.05] font-[580] tracking-[-0.035em] md:text-[42px]">Play the next 72 hours</h1>
          <p className="mt-3 max-w-[620px] text-[14.5px] leading-relaxed text-white/70">
            A crisis lands on your desk. The council proposes, you decide, and the World answers: adversaries move,
            markets swing, allies wobble, the public judges. When it's over, a war-college review grades your
            presidency.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <span className="text-[12.5px] text-white/55">Length</span>
            <div className="inline-flex gap-1 rounded-full bg-white/8 p-1">
              {[4, 6, 8].map((n) => (
                <button
                  key={n}
                  onClick={() => onTurns(n)}
                  className={cx(
                    'h-7 rounded-full px-3 text-[12.5px] font-[500] transition-colors',
                    g.turns === n ? 'bg-white text-ink' : 'text-white/70 hover:text-white',
                  )}
                >
                  {n} turns
                </button>
              ))}
            </div>
            <span className="text-[12px] text-white/40">about {Math.round(g.turns * 0.35 + 0.5)} minutes</span>
          </div>
        </div>
      </section>

      {starting ? (
        <div className="mt-5">
          <Working title={`Setting the scene: ${g.scenarioTitle}`} chars={g.chars} />
          {g.error && (
            <div className="mt-3 flex items-center gap-3 rounded-2xl bg-bad-soft px-4 py-3 text-[13px] text-bad">
              <span className="flex-1">{g.error}</span>
              {g.retry && (
                <button onClick={g.retry} className="h-8 rounded-full bg-panel px-3 text-[12.5px] font-[500] text-ink ring-1 ring-line">
                  Try again
                </button>
              )}
              <button onClick={onCancel} className="h-8 rounded-full px-3 text-[12.5px] text-ink-2">
                Back
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          <button
            onClick={() => onBegin('news', "From today's headlines")}
            className="group mt-5 flex w-full items-center gap-4 rounded-[20px] bg-gradient-to-r from-[#eef0fc] to-[#fdf0ec] p-5 text-left ring-1 ring-[#dfe2fa] transition-shadow hover:shadow-[0_10px_30px_-14px_rgba(94,106,210,.45)]"
          >
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-ink text-white">
              <Newspaper size={20} strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-[16px] font-[560] tracking-[-0.01em]">
                From today's headlines <Pill tone="accent">Live</Pill>
              </span>
              <span className="mt-0.5 block text-[13.5px] text-ink-2">
                The World reads this morning's feeds (storms, quakes, markets, the wires) and escalates the most
                consequential story into a crisis.
              </span>
            </span>
            <ArrowRight size={18} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5" />
          </button>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {scenarios.map((s) => {
              const Icon = ICONS[s.icon] ?? Flag
              return (
                <button
                  key={s.id}
                  onClick={() => onBegin(s.id, s.title)}
                  className="group flex flex-col rounded-[18px] bg-panel p-4 text-left ring-1 ring-line transition-shadow hover:shadow-[0_10px_28px_-16px_rgba(0,0,0,.25)]"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-soft text-ink-2 group-hover:bg-ink group-hover:text-white">
                    <Icon size={18} strokeWidth={1.75} />
                  </span>
                  <span className="mt-3 text-[15px] font-[560] tracking-[-0.01em]">{s.title}</span>
                  <span className="mt-1 line-clamp-3 text-[13px] leading-snug text-ink-2">{s.brief}</span>
                  <span className="mt-3 flex items-center gap-1 text-[12.5px] font-[500] text-accent">
                    <Play size={12} fill="currentColor" /> Play
                  </span>
                </button>
              )
            })}
            {!scenarios.length &&
              [0, 1, 2].map((i) => <div key={i} className="h-[172px] animate-pulse rounded-[18px] bg-panel ring-1 ring-line" />)}
          </div>

          <Card className="mt-4 p-4">
            <div className="flex items-center gap-2 text-[14px] font-[540]">
              <Sparkles size={15} strokeWidth={1.75} /> Your own crisis
            </div>
            <textarea
              value={g.custom}
              onChange={(e) => onCustom(e.target.value)}
              rows={3}
              placeholder="e.g. A Russian submarine is detected sitting on the transatlantic cables off Ireland, and two cables just went dark."
              className="mt-2 block w-full resize-none rounded-xl bg-soft px-3 py-2.5 text-[14px] outline-none placeholder:text-ink-3 focus:ring-1 focus:ring-[#cfd3f3]"
            />
            <div className="mt-2 flex justify-end">
              <button
                disabled={g.custom.trim().length < 12}
                onClick={() => onBegin('custom', 'Your crisis', g.custom)}
                className="flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white disabled:opacity-25"
              >
                <Play size={13} fill="currentColor" /> Play this
              </button>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}

/* ── The current turn ─────────────────────────────────────────────────────── */

function TurnDots({ total, done, moving }: { total: number; done: number; moving: boolean }) {
  return (
    <div className="hidden items-center gap-1 sm:flex" aria-label={`Turn ${done} of ${total}`}>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cx(
            'h-1.5 rounded-full transition-all',
            i < done ? 'w-6 bg-ink' : i === done && moving ? 'w-6 animate-pulse bg-accent' : 'w-3 bg-[#dcdce0]',
          )}
        />
      ))}
    </div>
  )
}

function TurnCard({
  turn,
  roster,
  index,
  previousChoice,
}: {
  turn: Turn
  roster: Record<string, Advisor>
  index: number
  previousChoice?: string
}) {
  const b = band(turn.indicators.tension)
  return (
    <section className="relative overflow-hidden rounded-[22px] bg-[#0b1120] text-white ring-1 ring-black/5">
      <div className="h-1 w-full" style={{ background: `linear-gradient(90deg, ${b.color}, transparent)` }} />
      <div className="p-6">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-white/60">
          <span className="flex items-center gap-1 rounded-full bg-white/8 px-2.5 py-1 font-[500] text-white/80">
            <Clock size={12} /> {turn.clock || `Turn ${index}`}
          </span>
          <span className="flex items-center gap-1 rounded-full bg-white/8 px-2.5 py-1">
            <MapPin size={12} /> {turn.location.name}
          </span>
          {turn.status !== 'ongoing' && (
            <span
              className={cx(
                'rounded-full px-2.5 py-1 font-[600]',
                turn.status === 'resolved' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300',
              )}
            >
              {turn.status === 'resolved' ? 'Crisis resolved' : 'Catastrophe'}
            </span>
          )}
        </div>
        <h2 className="mt-3 text-[26px] leading-[1.12] font-[580] tracking-[-0.03em]">{turn.headline}</h2>
        <p className="mt-2.5 text-[14.5px] leading-relaxed text-white/75">{turn.situation}</p>

        {turn.consequence && (
          <div className="mt-4 rounded-2xl bg-amber-400/10 p-4 ring-1 ring-amber-300/25">
            {previousChoice && (
              <div className="text-[12px] text-amber-200/80">
                <span className="font-[600]">Your order:</span> {previousChoice}
              </div>
            )}
            <div className="mt-1 text-[14px] leading-relaxed text-amber-50">{turn.consequence}</div>
          </div>
        )}

        {turn.events.length > 0 && (
          <div className="mt-5">
            <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-[600] tracking-wide text-white/45 uppercase">
              <Radio size={12} /> On the wire
            </div>
            <ul className="space-y-1.5">
              {turn.events.map((e, i) => (
                <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-white/40" />
                  <span>
                    <span className="font-[600] text-white">{e.actor}</span> <span className="text-white/70">{e.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {turn.council.length > 0 && (
          <div className="mt-5">
            <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-[600] tracking-wide text-white/45 uppercase">
              <Users size={12} /> The council
            </div>
            <div className="space-y-2.5">
              {turn.council.map((c, i) => {
                const a = roster[c.advisor]
                return (
                  <div key={i} className="flex gap-3">
                    <Avatar id={c.advisor} color={a?.color ?? '#5e6ad2'} size={34} title={a?.person} />
                    <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-white/6 px-3.5 py-2.5">
                      <div className="text-[11.5px] text-white/50">
                        <span className="font-[600] text-white/85">{a?.person ?? 'Chief of Staff'}</span>
                        {a && ` · ${a.name}`}
                      </div>
                      <div className="mt-0.5 text-[13.5px] leading-snug text-white/85">“{c.quote}”</div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

function Orders({ turn, roster, onDecide }: { turn: Turn; roster: Record<string, Advisor>; onDecide: (choice: string) => void }) {
  const [own, setOwn] = useState('')
  return (
    <section>
      <div className="mb-2.5 flex items-baseline justify-between px-1">
        <h3 className="text-[15px] font-[560] tracking-[-0.01em]">Your orders</h3>
        <span className="text-[12px] text-ink-3">Pick one, or write your own</span>
      </div>
      <div className="grid gap-2.5 md:grid-cols-3">
        {turn.options.map((o) => {
          const a = roster[o.proposed_by]
          return (
            <button
              key={o.id}
              onClick={() => onDecide(`${o.label}: ${o.what}`)}
              className="group flex flex-col rounded-[18px] bg-panel p-4 text-left ring-1 ring-line transition-all hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-16px_rgba(0,0,0,.35)] hover:ring-[#cfd3f3]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-soft text-[12.5px] font-[600] text-ink-2 group-hover:bg-ink group-hover:text-white">
                  {o.id}
                </span>
                <Pill tone={RISK_TONE[o.risk]}>{o.risk} risk</Pill>
              </div>
              <div className="mt-2.5 text-[15px] leading-snug font-[560] tracking-[-0.01em]">{o.label}</div>
              <p className="mt-1 flex-1 text-[13px] leading-snug text-ink-2">{o.what}</p>
              <div className="mt-3 flex items-center gap-2 border-t border-line pt-2.5">
                <Avatar id={o.proposed_by} color={a?.color ?? '#5e6ad2'} size={24} />
                <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
                  Proposed by <span className="font-[500] text-ink-2">{a?.person ?? o.proposed_by}</span>
                </span>
                <ArrowRight size={14} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>
          )
        })}
      </div>
      <div className="mt-2.5 flex items-center gap-2 rounded-[18px] bg-panel p-1.5 pl-4 ring-1 ring-line focus-within:ring-[#cfd3f3]">
        <input
          value={own}
          onChange={(e) => setOwn(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && own.trim().length > 3) {
              onDecide(own.trim())
              setOwn('')
            }
          }}
          placeholder="Write your own order…"
          className="h-9 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-ink-3"
        />
        <button
          disabled={own.trim().length <= 3}
          onClick={() => {
            onDecide(own.trim())
            setOwn('')
          }}
          className="flex h-9 items-center gap-1.5 rounded-full bg-ink px-3.5 text-[13px] font-[500] text-white disabled:opacity-25"
        >
          <Send size={13} /> Issue order
        </button>
      </div>
    </section>
  )
}

function Working({ title, chars, order }: { title: string; chars: number; order?: string }) {
  const [i, setI] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setI((n) => n + 1), 1700)
    return () => clearInterval(t)
  }, [])
  return (
    <section className="mt-4 overflow-hidden rounded-[20px] bg-[#0b1120] p-5 text-white">
      {order && (
        <div className="mb-3 text-[12.5px] text-white/55">
          <span className="font-[600] text-white/80">Order issued:</span> {order}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Loader2 size={18} className="animate-spin text-white/70" />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-[540]">{title}…</div>
          <div className="mt-0.5 text-[13px] text-white/55 transition-opacity">
            {TICKER[i % TICKER.length]}
          </div>
        </div>
        <span className="text-[12px] text-white/40 tnum">{chars ? `${chars.toLocaleString()} chars` : ''}</span>
      </div>
      <div className="mt-4 h-1 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-400 via-amber-300 to-rose-400 transition-[width] duration-500"
          style={{ width: `${Math.min(96, 6 + chars / 40)}%` }}
        />
      </div>
    </section>
  )
}

function Timeline({ history }: { history: Turn[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const past = history.slice(0, -1)
  return (
    <Card>
      <div className="flex items-center gap-2 px-5 pt-4 pb-2 text-[14px] font-[540]">
        <GitBranch size={15} strokeWidth={1.75} /> How you got here
      </div>
      <ol className="px-3 pb-3">
        {past.map((t, i) => (
          <li key={i}>
            <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left hover:bg-soft">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-soft text-[11.5px] font-[600] text-ink-2 tnum">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12px] text-ink-3">{t.clock}</span>
                <span className="block text-[13.5px] font-[520]">{t.headline}</span>
                {t.choice && (
                  <span className="mt-0.5 block text-[12.5px] text-ink-2">
                    <span className="font-[540] text-accent">You ordered:</span> {t.choice}
                  </span>
                )}
                {open === i && <span className="mt-1.5 block text-[13px] leading-relaxed text-ink-2">{t.situation}</span>}
              </span>
              <ChevronDown size={15} className={cx('mt-1 shrink-0 text-ink-3 transition-transform', open === i && 'rotate-180')} />
            </button>
          </li>
        ))}
      </ol>
    </Card>
  )
}

function MiniGlobe({ turn, active }: { turn: Turn; active: boolean }) {
  const { lat, lon, name } = turn.location
  const marker = useMemo<Marker>(
    () => ({ kind: 'event', id: `crisis:${lat},${lon}`, lat, lon, sub: 'heat', label: name, data: {} }),
    [lat, lon, name],
  )
  const focus = useMemo<[number, number]>(() => [lat, lon], [lat, lon])
  return (
    <section className="relative h-[280px] overflow-hidden rounded-[20px] bg-[#05080f] ring-1 ring-line">
      {active && (
        <Globe
          markers={[marker]}
          track={[]}
          layers={{ quakes: false, events: true, hotspots: false, iss: false, night: true }}
          selected={marker}
          focus={focus}
          onSelect={() => {}}
          className="absolute inset-0"
        />
      )}
      <div className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/50 px-2.5 py-1 text-[12px] text-white/85 backdrop-blur">
        <MapPin size={11} className="mr-1 inline" />
        {name}
      </div>
    </section>
  )
}

/* ── The after-action report ─────────────────────────────────────────────── */

const GRADE_COLOR: Record<string, string> = { A: '#16a34a', B: '#65a30d', C: '#d97706', D: '#ea580c', F: '#e5484d' }

function ReportCard({ report, history, title, onAgain }: { report: Report; history: Turn[]; title: string; onAgain: () => void }) {
  const color = GRADE_COLOR[report.grade] ?? '#5e6ad2'
  const toCouncil = () => {
    sessionStorage.setItem(
      'resolute:seed',
      `In a simulated crisis (${title}) the after-action review gave the White House a ${report.grade}. ` +
        `Its lesson: ${report.lesson} Turning point: ${report.turning_point} ` +
        'How should we prepare now so a real version of this goes better?',
    )
    window.location.hash = 'council'
  }
  return (
    <section className="mt-4 overflow-hidden rounded-[22px] bg-panel ring-1 ring-line">
      <div className="grid gap-5 p-6 md:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex items-center gap-4 md:flex-col md:items-start">
          <div
            className="flex h-24 w-24 items-center justify-center rounded-[26px] text-[56px] leading-none font-[640] text-white shadow-[0_14px_30px_-14px_rgba(0,0,0,.4)]"
            style={{ background: color }}
          >
            {report.grade}
          </div>
          <div className="text-[12px] font-[600] tracking-wide text-ink-3 uppercase md:mt-1">After-action grade</div>
        </div>
        <div className="min-w-0">
          <div className="text-[12px] font-[600] tracking-wide text-ink-3 uppercase">The verdict</div>
          <p className="mt-1 text-[19px] leading-snug font-[540] tracking-[-0.015em]">{report.verdict}</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <List title="What went right" items={report.went_right} tone="good" />
            <List title="What went wrong" items={report.went_wrong} tone="bad" />
          </div>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <Note icon={<Flag size={13} />} title="Turning point" text={report.turning_point} />
            <Note icon={<GitBranch size={13} />} title="If you had chosen differently" text={report.counterfactual} />
          </div>
          <div className="mt-3 flex gap-3 rounded-2xl bg-accent-soft p-4">
            <Lightbulb size={18} className="mt-0.5 shrink-0 text-accent" />
            <div>
              <div className="text-[12px] font-[600] text-accent">The lesson</div>
              <div className="mt-0.5 text-[14px] leading-snug">{report.lesson}</div>
            </div>
          </div>
        </div>
      </div>
      <div className="border-t border-line px-6 py-5">
        <div className="mb-3 text-[13px] font-[540]">The crisis, turn by turn</div>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {INDICATORS.map((i) => (
            <TrendChart key={i.key} label={i.label} color={i.color} fmt={i.fmt} values={history.map((t) => t.indicators[i.key])} />
          ))}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button onClick={onAgain} className="flex h-10 items-center gap-1.5 rounded-full bg-ink px-4 text-[13.5px] font-[500] text-white">
            <RotateCcw size={14} /> Play again
          </button>
          <button onClick={toCouncil} className="flex h-10 items-center gap-1.5 rounded-full bg-panel px-4 text-[13.5px] font-[500] text-ink ring-1 ring-line hover:bg-soft">
            <Users size={14} /> Put the lesson to the council
          </button>
        </div>
      </div>
    </section>
  )
}

function List({ title, items, tone }: { title: string; items: string[]; tone: 'good' | 'bad' }) {
  return (
    <div className={cx('rounded-2xl p-4', tone === 'good' ? 'bg-good-soft' : 'bg-bad-soft')}>
      <div className={cx('text-[12px] font-[600]', tone === 'good' ? 'text-good' : 'text-bad')}>{title}</div>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((x, i) => (
          <li key={i} className="flex gap-2 text-[13.5px] leading-snug">
            <span className={cx('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', tone === 'good' ? 'bg-good' : 'bg-bad')} />
            {x}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Note({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="rounded-2xl bg-soft p-4">
      <div className="flex items-center gap-1.5 text-[12px] font-[600] text-ink-2">
        {icon} {title}
      </div>
      <div className="mt-1 text-[13.5px] leading-snug">{text}</div>
    </div>
  )
}
