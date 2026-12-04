import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  Gavel,
  Megaphone,
  MessagesSquare,
  Mic,
  Plus,
  Square,
  Undo2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { voice } from '../components/audio/engine'
import { CHIEF, RoomCaption, chiefScript, exchangeScript, positionScript } from '../components/audio/room'
import { CabinetRoom as Chamber, type Arc, type ChamberSeat, type SeatState } from '../components/CabinetRoom'
import { MemoActions } from '../components/MemoActions'
import { Avatar, Card, Meter, Pill, STANCE_COLOR, STANCE_TONE, cx } from '../components/ui'
import {
  ENGINE_LABEL,
  getJSON,
  go,
  send,
  stream,
  surname,
  when,
  type Advisor,
  type Decision,
  type SavedSession,
  type ThreadLink,
} from '../lib/api'
import { handle, publish } from '../lib/commands'
import { useDictation } from '../lib/voice'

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
  id?: string
  parentId?: string | null
  createdAt?: number
  saved?: boolean
  options?: string[]
  confidence?: number | null
  decision?: Decision | null
  thread?: ThreadLink[]
  followups?: string[]
  startedAt?: number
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

const ENGINE = ENGINE_LABEL

/** A session from the record, in the shape the live view draws. */
function fromSaved(s: SavedSession, thread: ThreadLink[], followups: string[]): Session {
  const seats: Record<string, Seat> = {}
  for (const id of s.advisors) {
    const p = s.positions?.[id]
    seats[id] = p
      ? { status: 'done', text: p.text, stance: p.stance, confidence: p.confidence }
      : { status: 'error', text: '', error: 'Did not file a position' }
  }
  const debate: Record<string, Rebuttal> = {}
  for (const e of s.exchanges ?? []) debate[e.from] = { status: 'done', text: e.text, to: e.to }
  return {
    id: s.id,
    parentId: s.parent_id,
    createdAt: s.created_at,
    saved: true,
    options: s.options,
    confidence: s.confidence,
    decision: s.decision,
    thread,
    followups,
    question: s.question,
    framing: s.framing ?? undefined,
    phase: 'done',
    order: s.advisors,
    seats,
    debate,
    memo: s.memo,
    tally: s.tally,
    seconds: s.seconds ?? undefined,
    engine: s.engine ?? undefined,
  }
}

export function Council({
  advisors,
  seed,
  onSeedUsed,
  openId,
  onRecordChanged,
  active = true,
}: {
  active?: boolean
  advisors: Advisor[]
  seed: string | null
  onSeedUsed: () => void
  openId?: string | null
  onRecordChanged?: () => void
}) {
  const roster = useMemo(() => Object.fromEntries(advisors.map((a) => [a.id, a])), [advisors])
  const [session, setSession] = useState<Session | null>(null)
  const [draft, setDraft] = useState('')
  const [debate, setDebate] = useState(true)
  const [picked, setPicked] = useState<string[]>([])
  const [followUp, setFollowUp] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const memoRef = useRef<HTMLDivElement>(null)
  const running = !!session && !['done', 'error'].includes(session.phase)
  const [, tick] = useState(0)
  const [hear, setHear] = useState(() => {
    try {
      return localStorage.getItem('resolute:hear') === '1'
    } catch {
      return false
    }
  })

  // A running clock while the council sits.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [running])

  const refreshMeta = async (id: string) => {
    try {
      const r = await getJSON<{ session: SavedSession; thread: ThreadLink[]; followups: string[] }>(`/api/sessions/${id}`)
      setSession((s) =>
        s && s.id === id
          ? { ...s, thread: r.thread, followups: r.followups, decision: r.session.decision, options: r.session.options }
          : s,
      )
    } catch {
      /* the record is optional; the live view still works */
    }
  }

  // Open a session from the record (#council/<id>).
  useEffect(() => {
    if (!openId || openId === session?.id) return
    abort.current?.abort()
    setLoadError(null)
    getJSON<{ session: SavedSession; thread: ThreadLink[]; followups: string[] }>(`/api/sessions/${openId}`)
      .then((r) => {
        setSession(fromSaved(r.session, r.thread, r.followups))
        setFollowUp(true)
      })
      .catch(() => setLoadError('That session is not in the record any more.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId])

  const startNew = () => {
    abort.current?.abort()
    setSession(null)
    setDraft('')
    if (window.location.hash !== '#council') go('council')
  }

  const convene = async (question: string, parentId?: string | null, seatOnly?: string[] | null) => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    setDraft('')
    setLoadError(null)
    setSession({
      question,
      parentId: parentId ?? null,
      phase: 'routing',
      order: [],
      seats: {},
      debate: {},
      memo: '',
      startedAt: Date.now(),
    })
    const patch = (fn: (s: Session) => Session) => setSession((s) => (s ? fn(s) : s))
    const seat = (id: string, fn: (x: Seat) => Seat) =>
      patch((s) => ({ ...s, seats: { ...s.seats, [id]: fn(s.seats[id] ?? { status: 'queued', text: '' }) } }))
    const reb = (id: string, fn: (x: Rebuttal) => Rebuttal) =>
      patch((s) => ({ ...s, debate: { ...s.debate, [id]: fn(s.debate[id] ?? { status: 'writing', text: '' }) } }))
    try {
      let savedId: string | null = null
      await stream(
        '/api/council',
        { question, debate, advisors: seatOnly?.length ? seatOnly : picked.length ? picked : null, parent_id: parentId ?? null },
        (e) => {
          switch (e.type) {
            case 'session':
              patch((s) => ({ ...s, id: e.id, engine: e.provider, createdAt: e.created_at, parentId: e.parent_id }))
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
              if (e.saved) savedId = e.id
              patch((s) => ({
                ...s,
                phase: s.phase === 'error' ? 'error' : 'done',
                tally: e.tally,
                seconds: e.seconds,
                engine: e.provider ?? s.engine,
                options: e.options,
                confidence: e.confidence,
                saved: !!e.saved,
              }))
              break
            case 'error':
              patch((s) => ({ ...s, phase: 'error', error: e.error }))
              break
          }
        },
        ctrl.signal,
      )
      if (savedId) {
        // The session is in the record now: give it a link of its own.
        go(`council/${savedId}`)
        refreshMeta(savedId)
        onRecordChanged?.()
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') patch((s) => ({ ...s, phase: 'error', error: String(err?.message ?? err) }))
    }
  }

  const decide = async (choice: string, note: string) => {
    if (!session?.id) return
    const r = await send<{ session: SavedSession }>(`/api/sessions/${session.id}/decision`, 'POST', { choice, note })
    setSession((s) => (s && s.id === r.session.id ? { ...s, decision: r.session.decision } : s))
    onRecordChanged?.()
  }

  const undecide = async () => {
    if (!session?.id) return
    await send(`/api/sessions/${session.id}/decision`, 'DELETE')
    setSession((s) => (s ? { ...s, decision: null } : s))
    onRecordChanged?.()
  }

  const announce = () => {
    if (!session?.decision) return
    sessionStorage.setItem(
      'resolute:office-run',
      JSON.stringify({
        office: 'comms',
        tool: 'post',
        input: `Announce the President's decision: ${session.decision.choice}. Context: ${session.question}`,
      }),
    )
    go('office/comms')
  }

  const canFollow = !!session?.saved && !!session.id && session.phase === 'done'
  const submitFromRoom = () => {
    const q = draft.trim()
    if (!q) return
    convene(q, canFollow && followUp ? session!.id : null)
  }

  useEffect(() => {
    if (seed) {
      onSeedUsed()
      convene(seed)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed])

  useEffect(() => () => abort.current?.abort(), [])

  /* ── Voice / command bus: the latest state, read through refs so handlers never go stale ── */
  const latest = useRef({ session, convene, decide, roster })
  latest.current = { session, convene, decide, roster }

  useEffect(() => {
    const offAsk = handle('ask_council', (c) => {
      const q = c.question?.trim()
      if (!q || q.length < 3) return { ok: false, message: 'I need the question to put to the council.' }
      const seat = (c.advisors ?? []).filter((id) => latest.current.roster[id])
      if (seat.length) setPicked(seat)
      if (!window.location.hash.startsWith('#council')) go('council')
      latest.current.convene(q, null, seat.length ? seat : null)
      return {
        ok: true,
        message: seat.length ? `Convening ${seat.length} advisors…` : 'Convening the council; the Chief of Staff is seating advisors…',
      }
    })
    const offFollow = handle('follow_up', (c) => {
      const q = c.question?.trim()
      if (!q || q.length < 3) return { ok: false, message: 'I need the follow-up question.' }
      const s = latest.current.session
      if (!window.location.hash.startsWith('#council')) go(s?.id && s.saved ? `council/${s.id}` : 'council')
      if (s && s.saved && s.id && s.phase === 'done') {
        latest.current.convene(q, s.id)
        return { ok: true, message: `Following up on "${s.question.slice(0, 80)}"…` }
      }
      latest.current.convene(q, null)
      return { ok: true, message: 'No finished session on screen, so I put it to the council as a fresh question.' }
    })
    const offDecide = handle('record_decision', async (c) => {
      const s = latest.current.session
      if (!s) return { ok: false, message: 'There is no council session on screen to decide on.' }
      if (s.phase !== 'done') return { ok: false, message: 'The council is still deliberating; wait for the memo.' }
      if (!s.saved || !s.id) return { ok: false, message: 'This session was not saved, so a decision cannot be recorded.' }
      const choice = matchOption(c.choice ?? '', s.options ?? [])
      if (!choice) return { ok: false, message: 'I need to know which option you chose.' }
      await latest.current.decide(choice, c.note?.trim() ?? '')
      return { ok: true, message: `Recorded: ${choice}`, data: { id: s.id, choice } }
    })
    return () => {
      offAsk()
      offFollow()
      offDecide()
    }
  }, [])

  // Tell the aide what is on screen.
  useEffect(() => {
    if (!session) {
      publish({ council: null })
      return
    }
    publish({
      council: {
        id: session.id,
        question: session.question,
        phase: session.phase,
        options: session.options ?? [],
        decision: session.decision ? { choice: session.decision.choice, note: session.decision.note } : null,
        memoExcerpt: session.phase === 'done' ? recommendation(session.memo).slice(0, 600) : undefined,
      },
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, session?.phase, session?.question, session?.options, session?.decision, session === null])

  /* ── Hear the room: each official speaks in their own voice ── */
  const sessionKey = session ? `council:${session.startedAt ?? session.id ?? session.question}` : null
  const spokenScript = (s: Session) => {
    const clips = []
    for (const id of s.order) {
      const seat = s.seats[id]
      const a = roster[id]
      if (seat?.status === 'done' && seat.text && a)
        clips.push({ key: `pos:${id}`, speaker: id, name: a.person, title: a.name, color: a.color, text: positionScript(seat.text) })
    }
    const allIn = s.order.every((id) => ['done', 'error'].includes(s.seats[id]?.status ?? ''))
    if (allIn || s.phase !== 'deliberating')
      for (const [from, r] of Object.entries(s.debate)) {
        const a = roster[from]
        if (r.status === 'done' && r.text && a)
          clips.push({ key: `deb:${from}`, speaker: from, name: a.person, title: a.name, color: a.color, text: exchangeScript(r.text) })
      }
    if (s.phase === 'done' && s.memo) clips.push({ ...CHIEF, key: 'memo', text: chiefScript(s.memo) })
    return clips.filter((c) => c.text)
  }
  // While a session streams, every line joins the queue the moment it is finished.
  useEffect(() => {
    if (!hear || !session || !sessionKey || !session.startedAt) return
    const clips = spokenScript(session)
    if (clips.length) voice.play(clips, { group: sessionKey, owner: 'council', append: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hear, session, sessionKey])
  // Leaving the Council silences it.
  useEffect(() => {
    if (!active) voice.stop((g) => g.startsWith('council:') || g.startsWith('memo-'))
  }, [active])
  const toggleHear = () => {
    const on = !hear
    setHear(on)
    try {
      localStorage.setItem('resolute:hear', on ? '1' : '0')
    } catch {
      /* private mode */
    }
    if (!on) return voice.stop((g) => g.startsWith('council:'))
    // Turned on over a finished (or saved) session: play it as a spoken briefing.
    if (session && sessionKey) voice.play(spokenScript(session), { group: sessionKey, owner: 'council', append: !!session.startedAt && running })
  }

  /* What the room shows */
  const chamberSeats: ChamberSeat[] = advisors.map((a) => {
    const s = session?.seats[a.id]
    const r = session?.debate[a.id]
    let state: SeatState = 'idle'
    if (s) {
      state = s.status === 'queued' ? 'waiting' : s.status === 'writing' ? 'speaking' : s.status === 'error' ? 'error' : 'done'
      if (r?.status === 'writing' && r.text) state = 'speaking'
    }
    return {
      id: a.id,
      short: a.short,
      name: a.name,
      color: a.color,
      state,
      stance: s?.stance,
      confidence: s?.confidence,
      person: `${surname(a.person)} · ${a.short}`,
    }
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

  const openChat = (id: string) => roster[id] && go(`office/${id}`)

  if (!session) {
    return (
      <div className="scroll-thin h-full overflow-y-auto">
        <div className="mx-auto max-w-[980px]">
          <div className="relative overflow-hidden rounded-[22px] ring-1 ring-line">
            <Chamber seats={chamberSeats} chief="idle" onSelect={openChat} active={active} className="h-[420px] w-full" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-4">
              <Pill className="bg-panel">Click any official to open their office</Pill>
            </div>
          </div>
          <div className="mx-auto mt-7 max-w-[760px]">
            <h1 className="text-center text-[30px] leading-tight font-[540] tracking-[-0.035em]">Convene the council</h1>
            <div className="mt-6">
              <Composer
                value={draft}
                onChange={setDraft}
                debate={debate}
                onDebate={setDebate}
                advisors={advisors}
                picked={picked}
                onPicked={setPicked}
                onSubmit={() => draft.trim() && convene(draft.trim())}
              />
              {loadError && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{loadError}</p>}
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
          <Chamber seats={chamberSeats} chief={chief} arcs={arcs} onSelect={openChat} active={active} className="h-[340px] w-full" />
          <div className="absolute top-3 left-3 z-20 flex gap-1.5">
            <Pill className="bg-panel">{session.engine ? ENGINE[session.engine] ?? session.engine : 'Connecting'}</Pill>
            <button
              onClick={toggleHear}
              title={hear ? 'Stop hearing the room' : 'Hear each official speak'}
              className={cx(
                'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] transition-colors',
                hear ? 'bg-accent text-white' : 'bg-panel text-ink-2 hover:text-ink',
              )}
            >
              {hear ? <Volume2 size={12} strokeWidth={2} /> : <VolumeX size={12} strokeWidth={2} />}
              {hear ? 'Hearing the room' : 'Hear the room'}
            </button>
          </div>
          <RoomCaption group={(g) => g === sessionKey} />
          <button
            onClick={startNew}
            className="absolute top-3 right-3 flex h-7 items-center gap-1 rounded-full bg-panel px-2.5 text-[12px] font-[500] text-ink-2 hover:text-ink"
          >
            <Plus size={13} strokeWidth={2} /> New question
          </button>
        </div>

        {session.thread && session.thread.length > 1 && <ThreadBar thread={session.thread} current={session.id} />}

        <div className="mt-4 self-end rounded-[20px] rounded-br-md bg-ink px-4 py-3 text-[14px] text-white max-w-[88%]">
          {session.parentId && (
            <div className="mb-1 flex items-center gap-1 text-[11.5px] text-white/60">
              <CornerDownRight size={12} strokeWidth={2} /> Follow-up
            </div>
          )}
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
            advisors={advisors}
            picked={picked}
            onPicked={setPicked}
            running={running}
            followUp={canFollow ? { on: followUp, onToggle: () => setFollowUp((f) => !f) } : undefined}
            onStop={() => {
              abort.current?.abort()
              setSession((s) => (s ? { ...s, phase: 'done' } : s))
            }}
            onSubmit={submitFromRoom}
            compact
          />
        </div>
      </div>

      {/* The memo */}
      <Card className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-2">
          <div className="flex items-center gap-2.5">
            <Avatar id="cos" color="#1b1b1b" size={34} />
            <div>
              <div className="text-[13.5px] font-[520]">Chief of Staff</div>
              <div className="text-[12px] text-ink-3">Daniel Whitaker · decision memo</div>
            </div>
          </div>
          {session.tally && <Tally tally={session.tally} />}
        </div>
        {session.phase === 'done' && session.memo && (
          <MemoActions
            id={`memo-${session.id ?? 'live'}`}
            markdown={session.memo}
            filename={`decision-memo-${session.id ?? 'draft'}.md`}
            contentRef={memoRef}
            printTitle="Decision Memorandum for the President"
            printMeta={`From Daniel Whitaker, Chief of Staff · ${session.createdAt ? new Date(session.createdAt * 1000).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' }) : ''} · ${session.order.length} advisors`}
            question={session.question}
            decision={session.decision ? `${session.decision.choice}${session.decision.note ? ` — ${session.decision.note}` : ''}` : undefined}
            className="border-b border-line px-4 pb-2"
          />
        )}
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pt-3 pb-8">
          {session.memo ? (
            <div ref={memoRef} className={cx('prose-memo', session.phase === 'deciding' && 'caret')}>
              <Markdown remarkPlugins={[remarkGfm]}>{session.memo}</Markdown>
            </div>
          ) : (
            <MemoWaiting session={session} done={done} />
          )}
          {session.error && <p className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{session.error}</p>}
          {session.phase === 'done' && session.saved && session.id && (
            <DecisionBox
              key={session.id}
              options={session.options ?? []}
              decision={session.decision ?? null}
              onDecide={decide}
              onUndo={undecide}
              onAnnounce={announce}
              followups={session.followups ?? []}
            />
          )}
          {session.phase === 'done' && session.seconds != null && (
            <p className="mt-6 text-[12px] text-ink-3">
              {session.order.length} advisors · {exchange.length} exchanges · {session.seconds}s ·{' '}
              {session.engine ? ENGINE[session.engine] ?? session.engine : ''}
              {session.confidence != null && ` · Chief of Staff confidence ${session.confidence}%`}
            </p>
          )}
        </div>
      </Card>

    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="mt-6 mb-2.5 px-1 text-[12.5px] font-[500] text-ink-3">{children}</div>
}

function Clock({ session }: { session: Session }) {
  const live = !['done', 'error'].includes(session.phase)
  if (live && session.startedAt)
    return <span className="ml-auto text-[12px] text-ink-3 tnum">{Math.round((Date.now() - session.startedAt) / 1000)}s</span>
  if (!live && session.createdAt) return <span className="ml-auto text-[12px] text-ink-3">{when(session.createdAt)}</span>
  return null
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
      <Clock session={session} />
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
          <Avatar id={advisor.id} color={advisor.color} size={38} title={advisor.person} />
        </button>
        <button onClick={() => setOpen((o) => !o)} className="min-w-0 flex-1 text-left">
          <div className="truncate text-[13.5px] font-[520]">{advisor.name}</div>
          <div className="truncate text-[12px] text-ink-3">
            {advisor.person} · {advisor.office}
          </div>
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
                Open their office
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
      <Avatar id={from.id} color={from.color} size={32} title={from.person} />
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
        Memo next.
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
  advisors,
  picked,
  onPicked,
  followUp,
}: {
  value: string
  onChange: (v: string) => void
  onSubmit: () => void
  running?: boolean
  onStop?: () => void
  compact?: boolean
  debate: boolean
  onDebate: (v: boolean) => void
  advisors: Advisor[]
  picked: string[]
  onPicked: (ids: string[]) => void
  followUp?: { on: boolean; onToggle: () => void }
}) {
  const [choosing, setChoosing] = useState(false)
  const mic = useDictation(onChange)
  const toggle = (id: string) => onPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
  const placeholder = followUp?.on
    ? 'Ask a follow-up — the council remembers this session…'
    : compact
      ? 'Put another decision to the council…'
      : 'What decision is in front of the President?'
  return (
    <div className="rounded-[24px] bg-panel p-2 ring-1 ring-line focus-within:ring-[#cfd3f3]">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (mic.listening) mic.stop()
            onSubmit()
          }
        }}
        rows={compact ? 1 : 3}
        placeholder={mic.listening ? 'Listening…' : placeholder}
        className="block w-full resize-none bg-transparent px-3 pt-2 text-[15px] outline-none placeholder:text-ink-3"
      />
      {choosing && (
        <div className="mx-1 mt-2 rounded-2xl bg-soft p-2">
          <div className="flex items-center justify-between px-1.5 pb-1.5">
            <span className="text-[12px] font-[500] text-ink-2">
              {picked.length ? `${picked.length} at the table` : 'Auto — the Chief of Staff seats 5–8 advisors'}
            </span>
            <button onClick={() => onPicked([])} className="text-[12px] font-[500] text-accent hover:underline">
              Auto
            </button>
          </div>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {advisors.map((a) => {
              const on = picked.includes(a.id)
              return (
                <button
                  key={a.id}
                  onClick={() => toggle(a.id)}
                  className={cx(
                    'flex items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors',
                    on ? 'bg-panel ring-1 ring-[#cfd3f3]' : 'hover:bg-panel/70',
                  )}
                >
                  <Avatar id={a.id} color={a.color} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">
                    <span className="font-[500]">{surname(a.person)}</span>{' '}
                    <span className="text-ink-3">{a.name.replace(/^Director, |^Secretary of (the )?/, '')}</span>
                  </span>
                  <span
                    className={cx(
                      'flex h-4 w-4 shrink-0 items-center justify-center rounded-full ring-1',
                      on ? 'bg-accent text-white ring-accent' : 'ring-[#d6d6da]',
                    )}
                  >
                    {on && <Check size={10} strokeWidth={3} />}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
        <div className="flex min-w-0 flex-wrap gap-1.5">
          <button
            onClick={() => setChoosing((c) => !c)}
            className={cx(
              'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] transition-colors',
              picked.length || choosing ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-2 hover:text-ink',
            )}
          >
            <Users size={12} strokeWidth={1.75} /> {picked.length ? `${picked.length} advisors` : 'Auto-seat advisors'}
            <ChevronDown size={12} strokeWidth={2} className={cx('transition-transform', choosing && 'rotate-180')} />
          </button>
          <button
            onClick={() => onDebate(!debate)}
            className={cx(
              'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] transition-colors',
              debate ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-3',
            )}
          >
            <MessagesSquare size={12} strokeWidth={1.75} /> Debate {debate ? 'on' : 'off'}
          </button>
          {followUp && (
            <button
              onClick={followUp.onToggle}
              title="A follow-up hands the council this session's memo and your decision"
              className={cx(
                'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] transition-colors',
                followUp.on ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-3',
              )}
            >
              <CornerDownRight size={12} strokeWidth={1.75} /> {followUp.on ? 'Follow-up' : 'Fresh question'}
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {mic.supported && !running && (
            <button
              onClick={() => (mic.listening ? mic.stop() : mic.start(value))}
              aria-label={mic.listening ? 'Stop dictation' : 'Dictate'}
              title={mic.listening ? 'Stop dictation' : 'Dictate your question'}
              className={cx(
                'flex h-9 w-9 items-center justify-center rounded-full transition-colors',
                mic.listening ? 'animate-pulse bg-bad text-white' : 'bg-soft text-ink-2 hover:text-ink',
              )}
            >
              <Mic size={16} strokeWidth={1.75} />
            </button>
          )}
          {running ? (
            <button onClick={onStop} aria-label="Stop" className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-white">
              <Square size={13} strokeWidth={2} fill="currentColor" />
            </button>
          ) : (
            <button
              onClick={() => {
                if (mic.listening) mic.stop()
                onSubmit()
              }}
              disabled={!value.trim()}
              aria-label="Convene"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-white transition-opacity disabled:opacity-25"
            >
              <ArrowUp size={17} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function ThreadBar({ thread, current }: { thread: ThreadLink[]; current?: string }) {
  return (
    <div className="mt-4 rounded-2xl bg-panel px-4 py-3 ring-1 ring-line">
      <div className="mb-1.5 text-[12px] font-[500] text-ink-3">This thread</div>
      <ol className="space-y-1">
        {thread.map((t, i) => (
          <li key={t.id} className="flex items-start gap-2 text-[13px]">
            <span className="mt-[1px] w-4 shrink-0 text-right text-[12px] text-ink-3 tnum">{i + 1}</span>
            {t.id === current ? (
              <span className="min-w-0 flex-1 font-[520]">{t.question}</span>
            ) : (
              <button onClick={() => go(`council/${t.id}`)} className="min-w-0 flex-1 text-left text-ink-2 hover:text-ink hover:underline">
                {t.question}
              </button>
            )}
            {t.decision && (
              <Pill tone="good" className="max-w-[40%]">
                <Gavel size={11} strokeWidth={2} /> <span className="truncate">{t.decision.choice}</span>
              </Pill>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

function DecisionBox({
  options,
  decision,
  onDecide,
  onUndo,
  onAnnounce,
  followups,
}: {
  options: string[]
  decision: Decision | null
  onDecide: (choice: string, note: string) => Promise<void>
  onUndo: () => void
  onAnnounce: () => void
  followups: string[]
}) {
  const [choice, setChoice] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  if (decision) {
    return (
      <div className="mt-6 rounded-2xl bg-good-soft p-4 ring-1 ring-[#cdebd7]">
        <div className="flex items-center gap-2 text-[12.5px] font-[500] text-good">
          <Gavel size={14} strokeWidth={2} /> The President decided · {when(decision.at)}
        </div>
        <div className="mt-1.5 text-[15px] font-[540] tracking-[-0.01em]">{decision.choice}</div>
        {decision.note && <p className="mt-1 text-[13.5px] text-ink-2">{decision.note}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={onAnnounce}
            className="flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[12.5px] font-[500] text-white hover:opacity-90"
          >
            <Megaphone size={13} strokeWidth={1.75} /> Draft the announcement
          </button>
          <button
            onClick={onUndo}
            className="flex h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-[12.5px] text-ink-2 ring-1 ring-line hover:text-ink"
          >
            <Undo2 size={13} strokeWidth={1.75} /> Reconsider
          </button>
        </div>
        {followups.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {followups.map((f, i) => (
              <button key={f} onClick={() => go(`council/${f}`)} className="text-[12.5px] font-[500] text-accent hover:underline">
                Follow-up {i + 1} →
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }

  const final = choice === '__other' ? other.trim() : choice
  return (
    <div className="mt-6 rounded-2xl bg-soft p-4">
      <div className="flex items-center gap-2 text-[13.5px] font-[540]">
        <Gavel size={15} strokeWidth={1.75} /> Your call
      </div>
      <div className="mt-3 space-y-1.5">
        {[...options, '__other'].map((o) => {
          const on = choice === o
          return (
            <button
              key={o}
              onClick={() => setChoice(o)}
              className={cx(
                'flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors',
                on ? 'bg-panel ring-1 ring-accent' : 'bg-panel/60 hover:bg-panel',
              )}
            >
              <span
                className={cx(
                  'mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full ring-1',
                  on ? 'bg-accent ring-accent' : 'ring-[#c9c9ce]',
                )}
              >
                {on && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
              </span>
              {o === '__other' ? <span className="text-ink-2">Something else…</span> : <span>{o}</span>}
            </button>
          )
        })}
      </div>
      {choice === '__other' && (
        <input
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder="What you decided"
          className="mt-2 h-10 w-full rounded-xl bg-panel px-3 text-[13.5px] ring-1 ring-line outline-none focus:ring-[#cfd3f3]"
        />
      )}
      {choice && (
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Instructions or conditions (optional)"
          className="mt-2 block w-full resize-none rounded-xl bg-panel px-3 py-2 text-[13.5px] ring-1 ring-line outline-none focus:ring-[#cfd3f3]"
        />
      )}
      <button
        disabled={!final || busy}
        onClick={async () => {
          if (!final) return
          setBusy(true)
          try {
            await onDecide(final, note.trim())
          } finally {
            setBusy(false)
          }
        }}
        className="mt-3 flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white transition-opacity disabled:opacity-25"
      >
        <Gavel size={13} strokeWidth={2} /> {busy ? 'Recording…' : 'Record decision'}
      </button>
    </div>
  )
}

/** The memo's Recommendation section as plain text. */
function recommendation(memo: string): string {
  const m = memo.match(/#+\s*Recommendation\s*\n+([\s\S]*?)(?=\n#+\s|$)/i)
  return (m ? m[1] : memo).replace(/[*_#>`|]/g, '').replace(/\s+/g, ' ').trim()
}

/** Match what the President said ("B", "the second one", "release now") to a memo option. */
function matchOption(said: string, options: string[]): string | null {
  const s = said.trim()
  if (!s) return null
  if (!options.length) return s
  const lower = s.toLowerCase()
  // A bare letter, "option B", "B."
  const letter = lower.match(/^(?:option\s+)?([a-f])(?:[.)\s]|$)/)?.[1]
  if (letter) {
    const hit = options.find((o) => o.toLowerCase().startsWith(`${letter}.`) || o.toLowerCase().startsWith(`${letter} `))
    if (hit) return hit
    const i = letter.charCodeAt(0) - 97
    if (options[i]) return options[i]
  }
  const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth']
  const ord = ordinals.findIndex((w) => lower.includes(w))
  if (ord >= 0 && options[ord]) return options[ord]
  const exact = options.find((o) => o.toLowerCase() === lower || o.toLowerCase().includes(lower) || lower.includes(o.toLowerCase()))
  if (exact) return exact
  const words = new Set(lower.match(/[a-z0-9]+/g) ?? [])
  let best: string | null = null
  let score = 0
  for (const o of options) {
    const ow = (o.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2)
    const hits = ow.filter((w) => words.has(w)).length / Math.max(1, ow.length)
    if (hits > score) {
      score = hits
      best = o
    }
  }
  return score >= 0.34 ? best : s
}
