/**
 * The Roundtable: the council in live conversation. One official speaks at a time, in
 * their own voice, reacting to whoever spoke last and handing the floor to a colleague
 * by name. The President can cut in (voice or text) or call on anyone by clicking their
 * seat; whoever is addressed answers. The Chief of Staff wraps it into a memo that goes
 * into the decision log.
 *
 * Lines are fetched one ahead of the voice, so the conversation never waits on the model.
 */
import { ArrowUp, Gavel, Hand, Mic, Pause, Play, Square, Users, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { voice, useVoice, type Clip } from '../components/audio/engine'
import { CHIEF, chiefScript } from '../components/audio/room'
import { CabinetRoom, type Arc, type ChamberSeat, type SeatState } from '../components/CabinetRoom'
import { Avatar, Card, Pill, cx } from '../components/ui'
import { go, stream, surname, type Advisor } from '../lib/api'
import { useDictation } from '../lib/voice'

type Line = { key: string; speaker: string; text: string; next?: string | null; live?: boolean }
type Session = { id: string; question: string; framing: string; seated: string[] }

const GROUP = 'roundtable'
const MAX_LINES = 16 // officials' lines before the room pauses for the President

const EXAMPLES = [
  'Should we send naval escorts with tankers through the Strait of Hormuz?',
  'Do we release oil from the Strategic Petroleum Reserve before winter?',
  'Should we publicly attribute the grid cyberattack to a foreign government?',
  'Do we federalize the response to the wildfires in the West?',
]

// The conversation survives tab switches for the rest of the visit.
let kept: { session: Session | null; lines: Line[]; memo: string; memoId: string | null } = {
  session: null,
  lines: [],
  memo: '',
  memoId: null,
}

export function Roundtable({ advisors, active }: { advisors: Advisor[]; active: boolean }) {
  const roster = useMemo(() => Object.fromEntries(advisors.map((a) => [a.id, a])), [advisors])
  const [session, setSession] = useState<Session | null>(kept.session)
  const [lines, setLines] = useState<Line[]>(kept.lines)
  const [question, setQuestion] = useState('')
  const [starting, setStarting] = useState(false)
  const [running, setRunning] = useState(false)
  const [yourTurn, setYourTurn] = useState(false)
  const [voices, setVoices] = useState(true)
  const [draft, setDraft] = useState('')
  const [callOn, setCallOn] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [memo, setMemo] = useState(kept.memo)
  const [memoId, setMemoId] = useState<string | null>(kept.memoId)
  const [error, setError] = useState<string | null>(null)
  const audio = useVoice()

  const linesRef = useRef(lines)
  const busy = useRef(false)
  const abort = useRef<AbortController | null>(null)
  const lastDone = useRef(0)
  const feed = useRef<HTMLDivElement>(null)
  const mic = useDictation(setDraft)

  useEffect(() => {
    linesRef.current = lines
    kept = { ...kept, session, lines, memo, memoId }
  }, [session, lines, memo, memoId])

  // Leaving the page pauses the room and silences it.
  useEffect(() => {
    if (active) return
    setRunning(false)
    abort.current?.abort()
    abort.current = null
    busy.current = false
    voice.stop(GROUP)
  }, [active])

  useEffect(() => {
    feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' })
  }, [lines.length, lines[lines.length - 1]?.text.length])

  const person = (id: string) =>
    id === 'cos' ? { name: CHIEF.name, title: CHIEF.title, color: CHIEF.color } : roster[id]
      ? { name: roster[id].person, title: roster[id].name, color: roster[id].color }
      : { name: id, title: '', color: '#5c5c5e' }

  const speak = (ln: Line) => {
    if (!voices) return
    const p = person(ln.speaker)
    const clip: Clip = { key: ln.key, speaker: ln.speaker, name: p.name, title: p.title, color: p.color, text: ln.text }
    voice.play([clip], { group: GROUP, append: true })
  }

  /* ── Start ─────────────────────────────────────────────────────────────── */

  const start = async (q: string) => {
    if (!q.trim() || starting) return
    setStarting(true)
    setError(null)
    voice.stop(GROUP)
    try {
      const res = await fetch('/api/roundtable/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q.trim() }),
      })
      if (!res.ok) throw new Error(`The room didn't open (${res.status})`)
      const s = await res.json()
      const opening: Line = { key: `${s.id}:0`, speaker: 'cos', text: s.opening.text, next: s.opening.next }
      setSession({ id: s.id, question: s.question, framing: s.framing, seated: s.seated })
      setLines([opening])
      linesRef.current = [opening]
      setMemo('')
      setMemoId(null)
      setYourTurn(false)
      setCallOn(null)
      lastDone.current = Date.now()
      speak(opening)
      setRunning(true)
    } catch (e: any) {
      setError(String(e?.message ?? e))
    } finally {
      setStarting(false)
    }
  }

  /* ── One official's line ───────────────────────────────────────────────── */

  const requestTurn = async () => {
    if (!session || busy.current) return
    busy.current = true
    const ctrl = new AbortController()
    abort.current = ctrl
    const key = `${session.id}:${linesRef.current.length}:${Date.now()}`
    const speaker = callOn
    setCallOn(null)
    let placed = false
    try {
      await stream(
        '/api/roundtable/turn',
        {
          question: session.question,
          seated: session.seated,
          lines: linesRef.current.filter((l) => !l.live).map(({ speaker, text, next }) => ({ speaker, text, next })),
          speaker,
        },
        (e) => {
          if (e.type === 'turn_start') {
            placed = true
            setLines((all) => [...all, { key, speaker: e.speaker, text: '', live: true }])
          }
          if (e.type === 'delta') setLines((all) => all.map((l) => (l.key === key ? { ...l, text: e.text } : l)))
          if (e.type === 'turn_done') {
            const done: Line = { key, speaker: e.speaker, text: e.text, next: e.next }
            setLines((all) => all.map((l) => (l.key === key ? done : l)))
            linesRef.current = [...linesRef.current.filter((l) => l.key !== key), done]
            lastDone.current = Date.now()
            speak(done)
            if (e.next === 'president') {
              setRunning(false)
              setYourTurn(true)
            }
          }
          if (e.type === 'error') setError(e.error)
        },
        ctrl.signal,
      )
    } catch (err: any) {
      if (err?.name !== 'AbortError') setError(String(err?.message ?? err))
      if (placed) setLines((all) => all.filter((l) => l.key !== key))
    } finally {
      // Only the request that is still current may free the floor: a cancelled one
      // (the President cut in) must not, or two officials would answer at once.
      if (abort.current === ctrl) {
        abort.current = null
        busy.current = false
        // a re-render (via setLines) lets the pump schedule the next line
        setLines((all) => [...all])
      }
    }
  }

  // The pump: ask for the next line once the voice is within one line of catching up.
  const officials = lines.filter((l) => l.speaker !== 'president' && l.speaker !== 'cos').length
  const unspoken = audio.group === GROUP ? audio.queue.length + (audio.current ? 1 : 0) : 0
  useEffect(() => {
    if (!active || !running || !session || busy.current || yourTurn || closing || memoId) return
    if (officials >= MAX_LINES && !callOn) {
      setRunning(false)
      return
    }
    if (voices) {
      if (unspoken > 1) return
      requestTurn()
      return
    }
    // Without voices, give the President time to read the last line.
    const last = linesRef.current[linesRef.current.length - 1]
    const wait = Math.max(1800, (last?.text.length ?? 0) * 40) - (Date.now() - lastDone.current)
    const t = setTimeout(requestTurn, Math.max(0, wait))
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, running, session, yourTurn, closing, memoId, voices, unspoken, lines, callOn])

  /* ── The President cuts in ─────────────────────────────────────────────── */

  const cutIn = (text: string) => {
    const t = text.trim()
    if (!t || !session) return
    if (mic.listening) mic.stop()
    abort.current?.abort()
    abort.current = null
    // Drop lines that were written but not yet heard: the room hasn't said them.
    const queued = new Set(audio.group === GROUP ? audio.queue.map((c) => c.key) : [])
    voice.stop(GROUP)
    const kept_ = linesRef.current.filter((l) => !l.live && !queued.has(l.key))
    const mine: Line = { key: `${session.id}:p${Date.now()}`, speaker: 'president', text: t }
    const next = [...kept_, mine]
    linesRef.current = next
    setLines(next)
    setDraft('')
    setYourTurn(false)
    lastDone.current = Date.now()
    busy.current = false
    setRunning(true)
  }

  const call = (id: string) => {
    if (!session?.seated.includes(id)) return
    setCallOn(id)
    setYourTurn(false)
    setRunning(true)
  }

  const wrap = async () => {
    if (!session || closing) return
    setRunning(false)
    abort.current?.abort()
    abort.current = null
    busy.current = false
    setClosing(true)
    setMemo('')
    let text = ''
    try {
      await stream(
        '/api/roundtable/close',
        {
          id: session.id,
          question: session.question,
          seated: session.seated,
          lines: linesRef.current.filter((l) => !l.live).map(({ speaker, text, next }) => ({ speaker, text, next })),
        },
        (e) => {
          if (e.type === 'memo_delta') {
            text += e.text
            setMemo(text)
          }
          if (e.type === 'done') {
            setMemoId(e.id)
            const said = voices ? chiefScript(text) : ''
            if (said) voice.play([{ ...CHIEF, key: `${e.id}:memo`, text: said }], { group: GROUP, append: true })
          }
          if (e.type === 'error') setError(e.error)
        },
      )
    } catch (err: any) {
      setError(String(err?.message ?? err))
    } finally {
      setClosing(false)
    }
  }

  const reset = () => {
    abort.current?.abort()
    abort.current = null
    busy.current = false
    voice.stop(GROUP)
    setSession(null)
    setLines([])
    setMemo('')
    setMemoId(null)
    setRunning(false)
    setYourTurn(false)
    setError(null)
  }

  /* ── The room ──────────────────────────────────────────────────────────── */

  const speaking =
    voices && audio.group === GROUP && audio.current ? audio.current.speaker : lines.find((l) => l.live)?.speaker ?? null
  const spoke = new Set(lines.map((l) => l.speaker))
  const seats: ChamberSeat[] = advisors.map((a) => {
    const seated = session?.seated.includes(a.id)
    const state: SeatState = !session ? 'idle' : !seated ? 'empty' : speaking === a.id ? 'speaking' : spoke.has(a.id) ? 'done' : 'waiting'
    return { id: a.id, short: a.short, name: a.name, color: a.color, state, person: `${surname(a.person)} · ${a.short}` }
  })
  const arcs: Arc[] = lines
    .filter((l) => roster[l.speaker] && l.next && roster[l.next])
    .slice(-4)
    .map((l, i, all) => ({ from: l.speaker, to: l.next!, color: roster[l.speaker].color, live: i === all.length - 1 }))
  const heard = new Set(audio.group === GROUP ? audio.queue.map((c) => c.key) : [])

  if (!session) {
    return (
      <div className="mx-auto max-w-[980px] pb-10">
        <div className="relative overflow-hidden rounded-[22px] ring-1 ring-line">
          <CabinetRoom seats={seats} chief="idle" active={active} className="h-[360px] w-full" />
        </div>
        <div className="mx-auto mt-7 max-w-[720px]">
          <h1 className="text-center text-[30px] leading-tight font-[540] tracking-[-0.035em]">Open the floor</h1>
          <p className="mt-1.5 text-center text-[14px] text-ink-2">They talk it out. You cut in anytime.</p>
          <div className="mt-6 rounded-[24px] bg-panel p-2 ring-1 ring-line focus-within:ring-[#cfd3f3]">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  start(question)
                }
              }}
              rows={2}
              placeholder="What should the room talk through?"
              className="block w-full resize-none bg-transparent px-3 pt-2 text-[15px] outline-none placeholder:text-ink-3"
            />
            <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
              <button
                onClick={() => setVoices((v) => !v)}
                className={cx(
                  'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-[500]',
                  voices ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-3',
                )}
              >
                {voices ? <Volume2 size={13} /> : <VolumeX size={13} />} Voices {voices ? 'on' : 'off'}
              </button>
              <button
                onClick={() => start(question)}
                disabled={!question.trim() || starting}
                className="flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white disabled:opacity-25"
              >
                <Users size={14} /> {starting ? 'Seating…' : 'Open the floor'}
              </button>
            </div>
          </div>
          {error && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{error}</p>}
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                onClick={() => {
                  setQuestion(ex)
                  start(ex)
                }}
                className="rounded-2xl bg-panel p-3.5 text-left text-[13px] text-ink-2 ring-1 ring-line hover:bg-softer hover:text-ink"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      </div>
    )
  }

  const paused = !running && !yourTurn && !memoId && !closing
  return (
    <div className="grid h-full gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-h-0 flex-col">
        <div className="relative shrink-0 overflow-hidden rounded-[20px] ring-1 ring-line">
          <CabinetRoom
            seats={seats}
            chief={speaking === 'cos' ? 'speaking' : 'done'}
            president={yourTurn ? 'speaking' : 'idle'}
            arcs={arcs}
            onSelect={call}
            active={active}
            className="h-[300px] w-full"
          />
          <div className="absolute top-3 left-3 flex gap-1.5">
            <Pill className="bg-panel">
              <span className={cx('h-1.5 w-1.5 rounded-full', running ? 'animate-pulse bg-bad' : 'bg-ink-3')} />
              {running ? 'Live' : yourTurn ? 'Your turn' : memoId ? 'Closed' : 'Paused'}
            </Pill>
            <Pill className="bg-panel">{officials} lines</Pill>
          </div>
          <div className="absolute top-3 right-3 rounded-full bg-panel/90 px-2.5 py-1 text-[11.5px] text-ink-3">Click a seat to call on them</div>
        </div>

        <div className="mt-3 rounded-2xl bg-panel px-4 py-2.5 text-[13.5px] ring-1 ring-line">
          <span className="text-ink-3">Before the room · </span>
          {session.question}
        </div>

        <div ref={feed} className="scroll-thin mt-3 min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
          {lines.map((l) => {
            if (l.speaker === 'president') {
              return (
                <div key={l.key} className="ml-auto max-w-[80%] rounded-[18px] rounded-br-md bg-ink px-4 py-2.5 text-[14px] text-white">
                  {l.text}
                </div>
              )
            }
            const p = person(l.speaker)
            const now = speaking === l.speaker && (audio.current?.key === l.key || l.live)
            const waiting = heard.has(l.key)
            return (
              <div key={l.key} className={cx('flex gap-3 transition-opacity', waiting && 'opacity-45')}>
                <button onClick={() => call(l.speaker)} title={`Call on ${p.name}`}>
                  <Avatar id={l.speaker} color={p.color} size={34} title={p.name} />
                </button>
                <div
                  className={cx(
                    'min-w-0 flex-1 rounded-[18px] rounded-tl-md bg-panel px-4 py-2.5 ring-1',
                    now ? 'ring-2' : 'ring-line',
                  )}
                  style={now ? ({ '--tw-ring-color': p.color } as React.CSSProperties) : undefined}
                >
                  <div className="mb-0.5 flex items-center gap-1.5 text-[12px]">
                    <span className="font-[560] text-ink">{p.name}</span>
                    <span className="truncate text-ink-3">{p.title}</span>
                    {now && <span className="ml-auto text-[11px] font-[500]" style={{ color: p.color }}>speaking</span>}
                    {waiting && <span className="ml-auto text-[11px] text-ink-3">up next</span>}
                  </div>
                  <div className={cx('text-[14px] leading-relaxed', l.live && 'caret')}>{l.text || '…'}</div>
                  {l.next && l.next !== 'president' && roster[l.next] && !l.live && (
                    <div className="mt-1 text-[11.5px] text-ink-3">→ {roster[l.next].person}</div>
                  )}
                </div>
              </div>
            )
          })}
          {yourTurn && (
            <div className="flex justify-end">
              <Pill tone="accent" className="animate-pulse">
                <Hand size={12} /> The room is asking you
              </Pill>
            </div>
          )}
          {paused && officials >= MAX_LINES && (
            <div className="flex justify-center">
              <Pill>The room has had its say — wrap it up?</Pill>
            </div>
          )}
        </div>

        {/* Cut in */}
        <div className="mt-3 rounded-[22px] bg-panel p-1.5 ring-1 ring-line focus-within:ring-[#cfd3f3]">
          <div className="flex items-end gap-1.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  cutIn(draft)
                }
              }}
              rows={1}
              placeholder={mic.listening ? 'Listening…' : yourTurn ? 'Answer the room…' : 'Cut in — address anyone by name'}
              className="max-h-28 min-h-9 flex-1 resize-none bg-transparent px-3 py-2 text-[14px] outline-none placeholder:text-ink-3"
            />
            {mic.supported && (
              <button
                onClick={() => (mic.listening ? mic.stop() : mic.start(draft))}
                aria-label="Speak"
                className={cx(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
                  mic.listening ? 'animate-pulse bg-bad text-white' : 'bg-soft text-ink-2 hover:text-ink',
                )}
              >
                <Mic size={16} />
              </button>
            )}
            <button
              onClick={() => cutIn(draft)}
              disabled={!draft.trim()}
              aria-label="Cut in"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-white disabled:opacity-25"
            >
              <ArrowUp size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* Side: controls, then the memo */}
      <Card className="flex min-h-0 flex-col overflow-hidden">
        <div className="flex flex-wrap gap-1.5 border-b border-line p-3">
          {running ? (
            <Ctl onClick={() => setRunning(false)} icon={<Pause size={13} />} label="Pause" />
          ) : (
            !memoId && <Ctl onClick={() => { setYourTurn(false); setRunning(true) }} icon={<Play size={13} />} label="Continue" />
          )}
          <Ctl
            onClick={() => {
              setVoices((v) => !v)
              if (voices) voice.stop(GROUP)
            }}
            icon={voices ? <Volume2 size={13} /> : <VolumeX size={13} />}
            label={voices ? 'Voices on' : 'Voices off'}
          />
          {!memoId && <Ctl onClick={wrap} icon={<Gavel size={13} />} label={closing ? 'Writing…' : 'Wrap it up'} strong />}
          <Ctl onClick={reset} icon={<Square size={11} />} label="New" />
        </div>
        <div className="border-b border-line px-4 py-3">
          <div className="mb-2 text-[12px] font-[500] text-ink-3">At the table</div>
          <div className="flex flex-wrap gap-1.5">
            {session.seated.map((id) => {
              const a = roster[id]
              if (!a) return null
              const n = lines.filter((l) => l.speaker === id).length
              return (
                <button
                  key={id}
                  onClick={() => call(id)}
                  className={cx(
                    'flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-0.5 text-[12px] ring-1 transition-colors',
                    speaking === id ? 'bg-soft ring-2' : callOn === id ? 'bg-accent-soft ring-accent' : 'ring-line hover:bg-soft',
                  )}
                  style={speaking === id ? ({ '--tw-ring-color': a.color } as React.CSSProperties) : undefined}
                  title={`Call on ${a.person}`}
                >
                  <Avatar id={id} color={a.color} size={22} />
                  {surname(a.person)}
                  <span className="text-ink-3 tnum">{n}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {memo ? (
            <>
              <div className={cx('prose-memo', closing && 'caret')}>
                <Markdown remarkPlugins={[remarkGfm]}>{memo}</Markdown>
              </div>
              {memoId && (
                <button
                  onClick={() => go(`council/${memoId}`)}
                  className="mt-4 flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white"
                >
                  <Gavel size={13} /> Decide in the Council
                </button>
              )}
            </>
          ) : (
            <div className="flex h-full min-h-[200px] flex-col items-center justify-center text-center">
              <Gavel size={18} className="text-ink-3" />
              <p className="mt-2 text-[13px] text-ink-2">The memo comes when you wrap it up.</p>
            </div>
          )}
          {error && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[12.5px] text-bad">{error}</p>}
        </div>
      </Card>
    </div>
  )
}

function Ctl({ onClick, icon, label, strong }: { onClick: () => void; icon: React.ReactNode; label: string; strong?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-[500] transition-colors',
        strong ? 'bg-ink text-white hover:opacity-90' : 'bg-soft text-ink-2 hover:text-ink',
      )}
    >
      {icon}
      {label}
    </button>
  )
}
