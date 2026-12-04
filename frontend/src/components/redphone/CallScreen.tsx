/**
 * The call itself: a full-screen secure line. It rings, goes secure, and the counterpart
 * picks up. Live waveform for both voices, live transcript, a call clock, staff whispers,
 * the call sheet on demand, mute, typing, hang up.
 */
import { Keyboard, Lock, Mic, MicOff, NotebookPen, PhoneOff, RotateCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { publish } from '../../lib/commands'
import { Avatar, cx } from '../ui'
import { SecureLine, type CallState, type Line } from './client'
import { hangupTone, ringback, secureChirp } from './sounds'
import { CAPITAL, STAFF, clock, initials, type Prepared } from './types'
import { Waveform } from './Waveform'

type Phase = 'ringing' | 'live' | 'reconnecting' | 'failed'
type Whisper = { from: string; text: string; at: number }

export function CallScreen({
  call,
  interpreter,
  onEnd,
  onCancel,
}: {
  call: Prepared
  interpreter: boolean
  onEnd: (transcript: { who: 'you' | 'them'; text: string }[], seconds: number) => void
  onCancel: () => void
}) {
  const c = call.counterpart
  const [phase, setPhase] = useState<Phase>('ringing')
  const [error, setError] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [speaking, setSpeaking] = useState<{ you: boolean; them: boolean }>({ you: false, them: false })
  const [muted, setMuted] = useState(false)
  const [typing, setTyping] = useState(false)
  const [notes, setNotes] = useState(false)
  const [draft, setDraft] = useState('')
  const [whisper, setWhisper] = useState<Whisper | null>(null)
  const [started, setStarted] = useState<number | null>(null)
  const [, tick] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const lineRef = useRef<SecureLine | null>(null)
  const [line, setLine] = useState<SecureLine | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const whisperState = useRef({ lastCount: 0, lastAt: 0, busy: false })
  const ended = useRef(false)

  // Open the line: ring while it connects (at least one full ring), then pick up.
  useEffect(() => {
    ended.current = false
    let cancelled = false
    publish({ redphone: { live: true, counterpart: `${c.name}, ${c.title}` } })
    const stopRing = ringback()
    const minRing = new Promise((r) => setTimeout(r, 3600))
    const l = new SecureLine({
      callId: call.id,
      interpreter,
      onState: (s: CallState, detail?: string) => {
        if (cancelled) return
        if (s === 'reconnecting') setPhase('reconnecting')
        if (s === 'connected' && lineRef.current?.transcript.length) setPhase('live')
        if (s === 'error') {
          stopRing()
          setError(detail ?? 'The line failed.')
          setPhase('failed')
        }
      },
      onLines: (ls) => !cancelled && setLines(ls),
      onTurn: (who, on) => !cancelled && setSpeaking((p) => ({ ...p, [who]: on })),
    })
    lineRef.current = l
    setLine(l)
    Promise.all([l.connect(), minRing]).then(() => {
      if (cancelled || l.isClosed) return
      stopRing()
      secureChirp()
      setPhase('live')
      setStarted(Date.now())
      setTyping(!l.hasMic)
      setTimeout(() => !cancelled && l.pickUp(), 500)
    })
    return () => {
      cancelled = true
      stopRing()
      l.teardown(false)
      publish({ redphone: { live: false } })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.id, attempt])

  // Call clock.
  useEffect(() => {
    if (phase !== 'live') return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [phase])

  // Keep the transcript at its latest line.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [lines])

  // The ring around the counterpart breathes with their voice.
  useEffect(() => {
    let raf = 0
    const buf = new Uint8Array(1024)
    let lvl = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const a = line?.theirs
      let v = 0
      if (a) {
        a.getByteTimeDomainData(buf)
        for (let i = 0; i < a.fftSize && i < buf.length; i++) v = Math.max(v, Math.abs(buf[i] - 128) / 128)
      }
      lvl += (v - lvl) * 0.2
      ring.current?.style.setProperty('--lvl', String(Math.min(1, lvl * 2.2)))
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [line])

  // Staff whispers: every two of the President's turns (at most every 15s).
  useEffect(() => {
    const finals = lines.filter((l) => l.final && l.text !== '…')
    const mine = finals.filter((l) => l.who === 'you').length
    const w = whisperState.current
    if (phase !== 'live' || w.busy || mine - w.lastCount < 2 || Date.now() - w.lastAt < 15000) return
    w.busy = true
    w.lastCount = mine
    w.lastAt = Date.now()
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 30000)
    fetch(`/api/redphone/${call.id}/whisper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: finals.map((l) => ({ who: l.who, text: l.text })) }),
      signal: ctl.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.text && setWhisper({ from: d.from, text: d.text, at: Date.now() }))
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer)
        w.busy = false
      })
  }, [lines, phase, call.id])

  const seconds = started ? (Date.now() - started) / 1000 : 0

  const hangUp = () => {
    if (ended.current) return
    ended.current = true
    hangupTone()
    const transcript = (lineRef.current?.transcript ?? [])
      .filter((l) => l.final && l.text.trim() && l.text !== '…')
      .map((l) => ({ who: l.who, text: l.text }))
    lineRef.current?.teardown(false)
    publish({ redphone: { live: false } })
    onEnd(transcript, seconds)
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && notes) setNotes(false)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [notes])

  const send = () => {
    if (!draft.trim()) return
    lineRef.current?.say(draft)
    setDraft('')
  }

  const [a, b] = c.colors
  const status =
    phase === 'ringing'
      ? 'Ringing…'
      : phase === 'reconnecting'
        ? 'Re-securing line…'
        : phase === 'failed'
          ? 'Line failed'
          : speaking.them
            ? 'Speaking'
            : speaking.you
              ? 'Listening to you'
              : 'On the line'
  const staff = whisper ? STAFF[whisper.from] ?? STAFF.nsa : null

  return (
    <div className="fixed inset-0 z-[90] flex flex-col overflow-hidden bg-[#04060b] text-white">
      {/* atmosphere */}
      <div
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{ background: `radial-gradient(60% 50% at 30% 45%, ${a}22, transparent 70%), radial-gradient(40% 40% at 80% 20%, ${b}14, transparent 70%)` }}
      />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.07]"
        style={{ backgroundImage: 'repeating-linear-gradient(0deg, #fff 0 1px, transparent 1px 3px)' }}
      />

      {/* top bar */}
      <header className="relative flex items-center justify-between gap-3 px-6 pt-5 font-mono text-[11.5px] tracking-[0.14em] text-white/55 uppercase">
        <span className="flex items-center gap-2">
          <Lock size={13} className={phase === 'live' ? 'text-emerald-400' : 'text-amber-300'} />
          {phase === 'live' ? 'Secure line · encrypted' : phase === 'ringing' ? 'Establishing secure line' : status}
        </span>
        <span className="hidden sm:block">
          Washington <span className="text-white/30">⇄</span> {CAPITAL[c.id] ?? c.country}
        </span>
        <span className="flex items-center gap-3">
          {interpreter && <span className="rounded-full bg-white/8 px-2 py-0.5 tracking-normal normal-case">Interpreter</span>}
          <span className="rounded-full bg-white/8 px-2 py-0.5 tracking-normal normal-case">Fictional</span>
          <span className="text-[14px] text-white tabular-nums">{phase === 'live' ? clock(seconds) : '--:--'}</span>
        </span>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col gap-4 px-6 py-4 lg:flex-row">
        {/* the counterpart */}
        <section className="flex min-w-0 flex-1 flex-col items-center justify-center">
          <div ref={ring} className="relative flex items-center justify-center" style={{ ['--lvl' as any]: 0 }}>
            <div
              className={cx('absolute h-[230px] w-[230px] rounded-full', phase === 'ringing' && 'animate-ping')}
              style={{ background: `conic-gradient(${a}, ${b}, ${a})`, opacity: phase === 'ringing' ? 0.18 : 'calc(0.15 + var(--lvl) * 0.6)', transform: 'scale(calc(1 + var(--lvl) * 0.12))', filter: 'blur(18px)', transition: 'opacity .15s' }}
            />
            <div
              className="relative flex h-[184px] w-[184px] items-center justify-center rounded-full p-[3px]"
              style={{ background: `conic-gradient(from 210deg, ${a}, ${b}, ${a})` }}
            >
              <div className="flex h-full w-full items-center justify-center rounded-full bg-[#0b0f18] text-[54px] font-[560] tracking-[-0.04em] text-white/90">
                {initials(c.name)}
              </div>
            </div>
          </div>
          <h2 className="mt-7 text-center text-[30px] leading-tight font-[580] tracking-[-0.03em]">{c.name}</h2>
          <p className="mt-1 text-center text-[14px] text-white/60">{c.title}</p>
          <p className={cx('mt-3 flex items-center gap-2 text-[13px]', speaking.them ? 'text-white' : 'text-white/50')}>
            <span className={cx('h-2 w-2 rounded-full', phase === 'live' ? 'bg-emerald-400' : phase === 'failed' ? 'bg-red-500' : 'animate-pulse bg-amber-300')} />
            {status}
          </p>
          <div className="mt-6 w-full max-w-[560px]">
            <Waveform line={line} color={a} />
            <div className="mt-1 flex justify-between font-mono text-[10.5px] tracking-[0.12em] text-white/35 uppercase">
              <span>{c.country}</span>
              <span>You{muted ? ' · muted' : !line?.hasMic && phase === 'live' ? ' · typing' : ''}</span>
            </div>
          </div>

          {phase === 'failed' && (
            <div className="mt-6 flex flex-col items-center gap-3">
              <p className="max-w-[420px] text-center text-[13px] text-red-300">{error}</p>
              <div className="flex gap-2">
                <button onClick={() => { setError(null); setPhase('ringing'); setAttempt((n) => n + 1) }} className="flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-[540] text-black">
                  <RotateCw size={14} /> Redial
                </button>
                <button onClick={onCancel} className="h-10 rounded-full bg-white/10 px-4 text-[13px] text-white/80">
                  Cancel
                </button>
              </div>
            </div>
          )}

          {whisper && staff && phase === 'live' && (
            <div key={whisper.at} className="mt-6 flex max-w-[520px] animate-[rpIn_.35s_ease-out] items-start gap-3 rounded-2xl bg-white/[0.06] px-4 py-3 ring-1 ring-white/10 backdrop-blur">
              <Avatar id={whisper.from} color={staff.color} size={30} />
              <div className="min-w-0">
                <div className="font-mono text-[10.5px] tracking-[0.12em] text-white/45 uppercase">
                  Whisper · {staff.person} · {staff.role}
                </div>
                <div className="mt-0.5 text-[14px] leading-snug text-white/90">{whisper.text}</div>
              </div>
              <button onClick={() => setWhisper(null)} aria-label="Dismiss" className="ml-1 text-white/40 hover:text-white">
                <X size={14} />
              </button>
            </div>
          )}
        </section>

        {/* transcript */}
        <aside className="flex min-h-[220px] w-full flex-col rounded-[20px] bg-white/[0.04] ring-1 ring-white/10 lg:w-[400px]">
          <div className="flex items-center justify-between px-4 pt-3.5 pb-2 font-mono text-[10.5px] tracking-[0.14em] text-white/45 uppercase">
            <span>Transcript</span>
            <span>{lines.filter((l) => l.final).length} lines</span>
          </div>
          <div ref={box} className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
            {lines.length === 0 && <p className="pt-6 text-center text-[12.5px] text-white/35">{phase === 'ringing' ? 'Ringing…' : 'Waiting for them to speak'}</p>}
            {lines.map((l) => (
              <div key={l.id} className={cx('text-[13.5px] leading-relaxed', l.who === 'you' ? 'text-white' : 'text-white/80')}>
                <div className="mb-0.5 font-mono text-[10px] tracking-[0.14em] uppercase" style={{ color: l.who === 'you' ? '#9fb1ff' : a }}>
                  {l.who === 'you' ? 'You' : c.name.split(' ').slice(-1)[0]}
                </div>
                <span className={cx(!l.final && 'text-white/55 italic')}>{l.text}</span>
              </div>
            ))}
          </div>
        </aside>
      </div>

      {/* typing */}
      {typing && phase === 'live' && (
        <div className="relative mx-auto mb-3 flex w-full max-w-[640px] items-center gap-2 px-6">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
            placeholder={`Say something to ${c.name.split(' ')[0]}…`}
            className="h-11 flex-1 rounded-full bg-white/[0.08] px-5 text-[14px] text-white ring-1 ring-white/15 outline-none placeholder:text-white/35 focus:ring-white/30"
          />
          <button onClick={send} disabled={!draft.trim()} className="h-11 rounded-full bg-white px-5 text-[13px] font-[560] text-black disabled:opacity-30">
            Say
          </button>
        </div>
      )}

      {/* controls */}
      <footer className="relative flex items-center justify-center gap-3 pb-7">
        <Ctl label={muted ? 'Unmute' : 'Mute'} on={muted} disabled={!line?.hasMic || phase !== 'live'} onClick={() => { const m = !muted; setMuted(m); lineRef.current?.setMuted(m) }}>
          {muted ? <MicOff size={19} /> : <Mic size={19} />}
        </Ctl>
        <Ctl label="Type" on={typing} disabled={phase !== 'live'} onClick={() => setTyping((t) => !t)}>
          <Keyboard size={19} />
        </Ctl>
        <Ctl label="Notes" on={notes} onClick={() => setNotes((n) => !n)}>
          <NotebookPen size={19} />
        </Ctl>
        <button
          onClick={phase === 'failed' ? onCancel : hangUp}
          className="flex h-14 items-center gap-2 rounded-full bg-[#e5484d] px-7 text-[14px] font-[580] shadow-[0_10px_30px_-8px_rgba(229,72,77,.6)] hover:bg-[#d93f44]"
        >
          <PhoneOff size={19} /> {phase === 'failed' ? 'Close' : 'Hang up'}
        </button>
      </footer>

      {notes && (
        <div className="absolute top-16 left-6 z-10 w-[340px] max-w-[calc(100%-48px)] rounded-2xl bg-[#0d1220]/95 p-4 text-[12.5px] ring-1 ring-white/12 backdrop-blur">
          <div className="mb-2 flex items-center justify-between font-mono text-[10.5px] tracking-[0.14em] text-white/45 uppercase">
            <span>Call sheet · State</span>
            <button onClick={() => setNotes(false)} aria-label="Close notes"><X size={13} /></button>
          </div>
          <Note label="Goal" items={[call.callsheet.objective ?? '']} />
          <Note label="Opener" items={[call.callsheet.opener ?? '']} />
          <Note label="Our asks" items={call.callsheet.our_asks ?? []} />
          <Note label="Landmines" items={call.callsheet.landmines ?? []} />
        </div>
      )}
      <style>{`@keyframes rpIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }`}</style>
    </div>
  )
}

function Ctl({ children, label, on, disabled, onClick }: { children: React.ReactNode; label: string; on?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cx(
        'flex h-14 w-14 items-center justify-center rounded-full ring-1 backdrop-blur transition-colors disabled:opacity-30',
        on ? 'bg-white text-black ring-white' : 'bg-white/[0.07] text-white ring-white/15 hover:bg-white/[0.12]',
      )}
    >
      {children}
    </button>
  )
}

function Note({ label, items }: { label: string; items: string[] }) {
  const list = items.filter(Boolean)
  if (!list.length) return null
  return (
    <div className="mb-2.5">
      <div className="text-[10.5px] font-[600] tracking-wide text-white/45 uppercase">{label}</div>
      {list.map((x) => (
        <p key={x} className="mt-0.5 leading-snug text-white/85">{x}</p>
      ))}
    </div>
  )
}
