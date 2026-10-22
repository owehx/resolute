import { ArrowRight, ArrowUp, Check, ChevronDown, MessagesSquare, Square, Users } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { AdvisorChat } from '../components/AdvisorChat'
import { Chamber, type Arc, type ChamberSeat, type SeatState } from '../components/Chamber'
import { Card, Meter, Monogram, Pill, STANCE_COLOR, STANCE_TONE, cx } from '../components/ui'
import { stream, type Advisor } from '../lib/api'

type Seat = {
  status: 'queued' | 'writing' | 'done' | 'error'
  text: string
  stance?: string | null
  confidence?: number | null
  error?: string
}

type Rebuttal = { status: 'writing' | 'done' | 'error'; text: string; to?: string | null }

type Phase = 'routing' | 'deliberating' | 'debating' | 'deciding' | 'done' | 'error'

type Session = {
  question: string
  framing?: string
  phase: Phase
  order: string[]
  seats: Record<string, Seat>
  debate: Record<string, Rebuttal>
  memo: string
  tally?: Record<string, number>
  seconds?: number
  engine?: string
  error?: string
}

const EXAMPLES = [
  {
    title: 'Hurricane landfall',
    q: 'A Category 4 hurricane is forecast to make landfall near Tampa in 72 hours. What should the federal government do now?',
  },
  {
    title: 'Chip export controls',
    q: 'Should we tighten export controls on advanced AI chips to China, even if it costs U.S. chipmakers revenue?',
  },
  {
    title: 'Diesel prices',
    q: 'Diesel prices are up 18% this quarter. Should we release fuel from the Northeast reserve?',
  },
  {
    title: 'Grid cyberattack',
    q: 'A ransomware attack has taken down a regional grid operator serving 4 million people. How do we respond, and do we attribute it publicly?',
  },
]

const ENGINE: Record<string, string> = { 'claude-local': 'Claude', 'codex-local': 'GPT via Codex', gemini: 'Gemini' }

export function Council({
  advisors,
  seed,
  onSeedUsed,
  active = true,
}: {
  active?: boolean
  advisors: Advisor[]
  seed: string | null
  onSeedUsed: () => void
}) {
  const roster = useMemo(() => Object.fromEntries(advisors.map((a) => [a.id, a])), [advisors])
  const [session, setSession] = useState<Session | null>(null)
  const [draft, setDraft] = useState('')
  const [debate, setDebate] = useState(true)
  const [chatWith, setChatWith] = useState<Advisor | null>(null)
  const abort = useRef<AbortController | null>(null)
  const running = !!session && !['done', 'error'].includes(session.phase)

  const convene = async (question: string) => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    setDraft('')
    setSession({ question, phase: 'routing', order: [], seats: {}, debate: {}, memo: '' })
    const patch = (fn: (s: Session) => Session) => setSession((s) => (s ? fn(s) : s))
    const seat = (id: string, fn: (x: Seat) => Seat) =>
      patch((s) => ({ ...s, seats: { ...s.seats, [id]: fn(s.seats[id] ?? { status: 'queued', text: '' }) } }))
    const reb = (id: string, fn: (x: Rebuttal) => Rebuttal) =>
      patch((s) => ({ ...s, debate: { ...s.debate, [id]: fn(s.debate[id] ?? { status: 'writing', text: '' }) } }))
    try {
      await stream(
        '/api/council',
        { question, debate },
        (e) => {
          switch (e.type) {
            case 'session':
              patch((s) => ({ ...s, engine: e.provider }))
              break
            case 'routing':
              patch((s) => ({
                ...s,
                framing: e.framing,
                order: e.advisors,
                phase: 'deliberating',
                seats: Object.fromEntries(e.advisors.map((id: string) => [id, { status: 'queued', text: '' }])),
              }))
              break
            case 'phase':
              if (e.phase === 'debating' || e.phase === 'deciding') patch((s) => ({ ...s, phase: e.phase }))
              break
            case 'advisor_start':
              seat(e.id, (x) => ({ ...x, status: 'writing' }))
              break
            case 'advisor_delta':
              seat(e.id, (x) => ({ ...x, text: x.text + e.text }))
              break
            case 'advisor_done':
              seat(e.id, (x) => ({ ...x, status: 'done', stance: e.stance, confidence: e.confidence }))
              break
            case 'advisor_error':
              seat(e.id, (x) => ({ ...x, status: 'error', error: e.error }))
              break
            case 'debate_start':
              reb(e.id, () => ({ status: 'writing', text: '' }))
              break
            case 'debate_delta':
              reb(e.id, (x) => ({ ...x, text: x.text + e.text }))
              break
            case 'debate_done':
              reb(e.id, (x) => ({ ...x, status: 'done', to: e.to }))
              break
            case 'debate_error':
              reb(e.id, (x) => ({ ...x, status: 'error' }))
              break
            case 'memo_delta':
              patch((s) => ({ ...s, memo: s.memo + e.text }))
              break
            case 'done':
              patch((s) => ({ ...s, phase: s.phase === 'error' ? 'error' : 'done', tally: e.tally, seconds: e.seconds, engine: e.provider ?? s.engine }))
              break
            case 'error':
              patch((s) => ({ ...s, phase: 'error', error: e.error }))
              break
          }
        },
        ctrl.signal,
      )
    } catch (err: any) {
      if (err?.name !== 'AbortError') patch((s) => ({ ...s, phase: 'error', error: String(err?.message ?? err) }))
    }
  }

  useEffect(() => {
    if (seed) {
      onSeedUsed()
      convene(seed)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed])

  useEffect(() => () => abort.current?.abort(), [])

  /* What the room shows */
  const chamberSeats: ChamberSeat[] = advisors.map((a) => {
    const s = session?.seats[a.id]
    const r = session?.debate[a.id]
    let state: SeatState = 'idle'
    if (s) {
      state = s.status === 'queued' ? 'waiting' : s.status === 'writing' ? 'speaking' : s.status === 'error' ? 'error' : 'done'
      if (r?.status === 'writing' && r.text) state = 'speaking'
    }
    return { id: a.id, short: a.short, name: a.name, color: a.color, state, stance: s?.stance, confidence: s?.confidence }
  })
  const chief: SeatState = !session
    ? 'idle'
    : session.phase === 'deciding'
      ? session.memo
        ? 'speaking'
        : 'waiting'
      : session.phase === 'done'
        ? 'done'
        : 'waiting'
  const arcs: Arc[] = session
    ? Object.entries(session.debate)
        .filter(([, r]) => r.to)
        .map(([from, r]) => ({ from, to: r.to!, color: roster[from]?.color ?? '#5e6ad2', live: r.status === 'writing' }))
    : []

  const openChat = (id: string) => roster[id] && setChatWith(roster[id])

  if (!session) {
    return (
      <div className="scroll-thin h-full overflow-y-auto">
        <div className="mx-auto max-w-[980px]">
          <div className="relative overflow-hidden rounded-[22px] ring-1 ring-line">
            <Chamber seats={chamberSeats} chief="idle" onSelect={openChat} active={active} className="h-[400px] w-full" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-4">
              <Pill className="bg-panel">Drag to look around · click anyone to speak with them privately</Pill>
            </div>
          </div>
          <div className="mx-auto mt-7 max-w-[760px]">
            <h1 className="text-center text-[30px] leading-tight font-[540] tracking-[-0.035em]">Convene the council</h1>
            <p className="mx-auto mt-2 max-w-[560px] text-center text-[14.5px] text-ink-2">
              Thirteen advisors read the live feeds for their portfolios, argue their case, answer each other, and the
              Chief of Staff hands you a decision memo.
            </p>
            <div className="mt-6">
              <Composer
                value={draft}
                onChange={setDraft}
                debate={debate}
                onDebate={setDebate}
                onSubmit={() => draft.trim() && convene(draft.trim())}
              />
            </div>
            <div className="mt-4 grid gap-3 pb-8 sm:grid-cols-2">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.title}
                  onClick={() => convene(ex.q)}
                  className="rounded-2xl bg-panel p-4 text-left ring-1 ring-line transition-colors hover:bg-softer"
                >
                  <div className="text-[13.5px] font-[520]">{ex.title}</div>
                  <div className="mt-1 line-clamp-2 text-[13px] text-ink-2">{ex.q}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
        {chatWith && <AdvisorChat advisor={chatWith} onClose={() => setChatWith(null)} />}
      </div>
    )
  }

  const done = session.order.filter((id) => session.seats[id]?.status === 'done').length
  const exchange = Object.entries(session.debate).filter(([, r]) => r.text)

  return (
    <div className="grid h-full gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)]">
      {/* The room */}
      <div className="scroll-thin flex min-h-0 flex-col overflow-y-auto pr-1">
        <div className="relative shrink-0 overflow-hidden rounded-[20px] ring-1 ring-line">
          <Chamber seats={chamberSeats} chief={chief} arcs={arcs} onSelect={openChat} active={active} className="h-[330px] w-full" />
          <div className="absolute top-3 left-3 flex gap-1.5">
            <Pill className="bg-panel">{session.engine ? ENGINE[session.engine] ?? session.engine : 'Connecting'}</Pill>
          </div>
        </div>

        <div className="mt-4 self-end rounded-[20px] rounded-br-md bg-ink px-4 py-3 text-[14px] text-white max-w-[88%]">
          {session.question}
        </div>

        <Steps session={session} done={done} />

        <SectionLabel>Positions</SectionLabel>
        <div className="space-y-3">
          {session.order.map((id) => (
            <SeatCard key={id} advisor={roster[id]} seat={session.seats[id]} onTalk={() => openChat(id)} />
          ))}
        </div>

        {exchange.length > 0 && (
          <>
            <SectionLabel>The exchange</SectionLabel>
            <div className="space-y-2.5">
              {exchange.map(([from, r]) => (
                <ExchangeBubble key={from} from={roster[from]} to={r.to ? roster[r.to] : undefined} r={r} />
              ))}
            </div>
          </>
        )}

        <div className="sticky bottom-0 mt-4 bg-[#f7f7f8] pt-2 pb-1">
          <Composer
            value={draft}
            onChange={setDraft}
            debate={debate}
            onDebate={setDebate}
            running={running}
            onStop={() => {
              abort.current?.abort()
              setSession((s) => (s ? { ...s, phase: 'done' } : s))
            }}
            onSubmit={() => draft.trim() && convene(draft.trim())}
            compact
          />
        </div>
      </div>

      {/* The memo */}
      <Card className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2.5">
            <Monogram text="CoS" color="#1b1b1b" size={30} />
            <div>
              <div className="text-[13.5px] font-[520]">Chief of Staff</div>
              <div className="text-[12px] text-ink-3">Decision memo for the President</div>
            </div>
          </div>
          {session.tally && <Tally tally={session.tally} />}
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-8">
          {session.memo ? (
            <div className={cx('prose-memo', session.phase === 'deciding' && 'caret')}>
              <Markdown remarkPlugins={[remarkGfm]}>{session.memo}</Markdown>
            </div>
          ) : (
            <MemoWaiting session={session} done={done} />
          )}
          {session.error && <p className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{session.error}</p>}
          {session.phase === 'done' && session.seconds != null && (
            <p className="mt-6 text-[12px] text-ink-3">
              {session.order.length} advisors · {exchange.length} exchanges · {session.seconds}s ·{' '}
              {session.engine ? ENGINE[session.engine] ?? session.engine : ''}
            </p>
          )}
        </div>
      </Card>

      {chatWith && <AdvisorChat advisor={chatWith} onClose={() => setChatWith(null)} />}
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="mt-6 mb-2.5 px-1 text-[12.5px] font-[500] text-ink-3">{children}</div>
}

function Steps({ session, done }: { session: Session; done: number }) {
  const steps: { key: Phase; label: string }[] = [
    { key: 'routing', label: session.order.length ? `Seated ${session.order.length}` : 'Choosing advisors' },
    { key: 'deliberating', label: session.order.length ? `Positions · ${done}/${session.order.length}` : 'Positions' },
    { key: 'debating', label: 'Debate' },
    { key: 'deciding', label: 'Decision memo' },
  ]
  const rank: Record<Phase, number> = { routing: 0, deliberating: 1, debating: 2, deciding: 3, done: 4, error: 4 }
  const at = rank[session.phase]
  return (
    <div className="mt-4 flex flex-wrap items-center gap-1.5">
      {steps.map((s, i) => (
        <Pill key={s.key} tone={i === at ? 'accent' : 'neutral'} className={cx(i > at && 'opacity-45')}>
          {i < at ? <Check size={12} strokeWidth={2} /> : <span className={cx('h-1.5 w-1.5 rounded-full bg-current', i === at && 'animate-pulse')} />}
          {s.label}
        </Pill>
      ))}
      {session.framing && session.framing !== session.question && (
        <p className="mt-2 w-full px-1 text-[13px] text-ink-2">{session.framing}</p>
      )}
    </div>
  )
}

function SeatCard({ advisor, seat, onTalk }: { advisor?: Advisor; seat?: Seat; onTalk: () => void }) {
  const [open, setOpen] = useState(false)
  if (!advisor || !seat) return null
  const body = seat.text.replace(/\n*\**\s*STANCE:[\s\S]*$/i, '').trim()
  const writing = seat.status === 'writing'
  const label =
    seat.status === 'queued' ? 'Waiting' : seat.status === 'error' ? 'Unavailable' : writing ? 'Speaking…' : 'Filed'
  return (
    <Card className={cx('transition-opacity', seat.status === 'queued' && 'opacity-55')}>
      <div className="flex w-full items-center gap-3 px-4 pt-4 pb-3">
        <button onClick={onTalk} title="Speak privately">
          <Monogram text={advisor.short} color={advisor.color} />
        </button>
        <button onClick={() => setOpen((o) => !o)} className="min-w-0 flex-1 text-left">
          <div className="truncate text-[13.5px] font-[520]">{advisor.name}</div>
          <div className="truncate text-[12px] text-ink-3">{advisor.office}</div>
        </button>
        {seat.stance ? (
          <div className="flex w-36 shrink-0 flex-col items-end gap-1.5">
            <Pill tone={STANCE_TONE[seat.stance]}>
              {seat.stance.charAt(0) + seat.stance.slice(1).toLowerCase()} · {seat.confidence}%
            </Pill>
            <Meter value={seat.confidence ?? 0} color={STANCE_COLOR[seat.stance]} />
          </div>
        ) : (
          <Pill tone={writing ? 'accent' : seat.status === 'error' ? 'bad' : 'neutral'}>{label}</Pill>
        )}
        <button onClick={() => setOpen((o) => !o)} aria-label="Expand">
          <ChevronDown size={16} strokeWidth={1.75} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {(body || seat.error) && (
        <div className="px-4 pb-4">
          <div className={cx('prose-advisor overflow-hidden', writing && 'caret', !open && !writing && 'max-h-[92px]')}>
            {seat.error ? <p className="text-bad">{seat.error}</p> : <Markdown remarkPlugins={[remarkGfm]}>{body}</Markdown>}
          </div>
          {!writing && (
            <div className="mt-2 flex gap-3">
              {!open && body.length > 260 && (
                <button onClick={() => setOpen(true)} className="text-[12.5px] font-[500] text-accent hover:underline">
                  Read full position
                </button>
              )}
              <button onClick={onTalk} className="text-[12.5px] font-[500] text-ink-2 hover:text-ink">
                Press them privately
              </button>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

function ExchangeBubble({ from, to, r }: { from?: Advisor; to?: Advisor; r: Rebuttal }) {
  if (!from) return null
  return (
    <div className="flex gap-3">
      <Monogram text={from.short} color={from.color} size={30} />
      <div className="min-w-0 flex-1 rounded-[18px] rounded-tl-md bg-panel px-4 py-3 ring-1 ring-line">
        <div className="mb-1 flex items-center gap-1.5 text-[12.5px] text-ink-3">
          <span className="font-[520] text-ink">{from.name}</span>
          {to && (
            <>
              <ArrowRight size={12} strokeWidth={1.75} />
              <span style={{ color: to.color }} className="font-[500]">
                {to.name}
              </span>
            </>
          )}
        </div>
        <div className={cx('prose-advisor', r.status === 'writing' && 'caret')}>
          <Markdown remarkPlugins={[remarkGfm]}>{r.text.replace(/^\s*TO:\s*\w+\s*/i, '')}</Markdown>
        </div>
      </div>
    </div>
  )
}

function Tally({ tally }: { tally: Record<string, number> }) {
  return (
    <div className="flex gap-1.5">
      {(['SUPPORT', 'CONDITIONAL', 'OPPOSE'] as const).map((k) =>
        tally[k] ? (
          <Pill key={k} tone={STANCE_TONE[k]}>
            {tally[k]} {k.charAt(0) + k.slice(1).toLowerCase()}
          </Pill>
        ) : null,
      )}
    </div>
  )
}

function MemoWaiting({ session, done }: { session: Session; done: number }) {
  const total = session.order.length
  const line =
    session.phase === 'debating'
      ? 'The council is answering each other'
      : total
        ? `Waiting on the council · ${done} of ${total} in`
        : 'Seating the council'
  return (
    <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-soft text-ink-2">
        <MessagesSquare size={18} strokeWidth={1.75} />
      </span>
      <p className="mt-4 text-[14px] font-[500]">{line}</p>
      <p className="mt-1 max-w-[320px] text-[13px] text-ink-3">
        The memo starts the moment the room is done. It will name the split, not hide it.
      </p>
    </div>
  )
}

function Composer({
  value,
  onChange,
  onSubmit,
  running,
  onStop,
  compact,
  debate,
  onDebate,
}: {
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  running?: boolean
  onStop?: () => void
  compact?: boolean
  debate: boolean
  onDebate: (v: boolean) => void
}) {
  return (
    <div className="rounded-[24px] bg-panel p-2 ring-1 ring-line focus-within:ring-[#cfd3f3]">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            onSubmit()
          }
        }}
        rows={compact ? 1 : 3}
        placeholder={compact ? 'Put another decision to the council…' : 'What decision is in front of the President?'}
        className="block w-full resize-none bg-transparent px-3 pt-2 text-[15px] outline-none placeholder:text-ink-3"
      />
      <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
        <div className="flex gap-1.5">
          <Pill>
            <Users size={12} strokeWidth={1.75} /> Auto-seat advisors
          </Pill>
          <button
            onClick={() => onDebate(!debate)}
            className={cx(
              'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] transition-colors',
              debate ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-3',
            )}
          >
            <MessagesSquare size={12} strokeWidth={1.75} /> Debate round {debate ? 'on' : 'off'}
          </button>
        </div>
        {running ? (
          <button onClick={onStop} aria-label="Stop" className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-white">
            <Square size={13} strokeWidth={2} fill="currentColor" />
          </button>
        ) : (
          <button
            onClick={onSubmit}
            disabled={!value.trim()}
            aria-label="Convene"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-white transition-opacity disabled:opacity-25"
          >
            <ArrowUp size={17} strokeWidth={2} />
          </button>
        )}
      </div>
    </div>
  )
}
