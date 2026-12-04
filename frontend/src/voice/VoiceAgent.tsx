/**
 * Voice mode. A small capsule at the bottom-center of the main panel opens an
 * immersive, centered view: a living WebGL orb, one line of caption, three glass
 * controls. When the aide navigates, the view folds into an island at the top of
 * the page so the President can watch it change; click the island to unfold it.
 *
 * ⌥Space opens voice mode (or mutes once it is live). Esc ends it.
 */
import { CornerUpLeft, Keyboard, Mic, MicOff, PhoneOff } from 'lucide-react'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Avatar, cx } from '../components/ui'
import { getContext, subscribe } from '../lib/commands'
import { Orb3D, OrbDot } from './Orb3D'
import { RealtimeVoice, type VoiceState } from './realtime'
import { currentOffice, describeScreen, runTool, toolLabel } from './tools'

// One aide per page load: it survives navigation and re-renders.
const voice = new RealtimeVoice(runTool, describeScreen, currentOffice)
if (typeof window !== 'undefined') (window as any).__resolute_voice = voice

type Mode = 'closed' | 'full' | 'island'

const STATE_LABEL: Record<VoiceState, string> = {
  idle: 'Ready',
  disabled: 'Voice off',
  connecting: 'Connecting',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  error: 'Disconnected',
}

/** Tools that change what is on screen: when one runs, fold into the island. */
const NAV = new Set([
  'navigate', 'open_office', 'open_decision', 'focus_globe', 'ask_council', 'follow_up', 'record_decision',
  'start_wargame', 'check_post', 'write_daily_brief', 'run_office_tool',
])

const SPRING = { type: 'spring', stiffness: 260, damping: 30, mass: 0.9 } as const

function useVoice() {
  const [, tick] = useState(0)
  useEffect(() => voice.subscribe(() => tick((n) => (n + 1) % 1_000_000)), [])
  return voice
}

function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight })
  const [vp, setVp] = useState(read)
  useEffect(() => {
    const on = () => setVp(read())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return vp
}

function useHash() {
  const [h, setH] = useState(() => window.location.hash)
  useEffect(() => {
    const on = () => setH(window.location.hash)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return h
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function VoiceAgent() {
  const v = useVoice()
  const reduced = useReducedMotion()
  const { w, h } = useViewport()
  const hash = useHash()
  const [mode, setMode] = useState<Mode>('closed')
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const [, now] = useState(0)
  const queued = useRef<string | null>(null)
  const seenTools = useRef(0)
  const islandCaptions = useRef<Set<string>>(new Set())
  const captionBirth = useRef(new Map<string, number>())
  const doneAt = useRef(new Map<string, number>())
  const lastPersona = useRef<string | null>(null)
  const userAt = useRef(new Map<string, number>())
  // The launcher folds to a small glass orb when nobody is using it.
  const [compact, setCompact] = useState(false)
  const [hover, setHover] = useState(false)
  // A diplomatic call on the Red Phone owns the microphone: the aide steps aside.
  const [phoneLive, setPhoneLive] = useState(() => !!(getContext() as any).redphone?.live)

  // Is voice configured on the server?
  useEffect(() => {
    fetch('/api/voice/status')
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((s: { enabled: boolean; model?: string }) => {
        if (s.model) v.model = s.model
        if (!s.enabled) v.disable('Voice not configured')
      })
      .catch(() => {})
    return () => v.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Whenever the screen changes, tell the model (a system note; it does not reply).
  // And when a Red Phone call goes live, hang up the aide so the call has the mic.
  useEffect(
    () =>
      subscribe((c) => {
        const live = !!(c as any).redphone?.live
        setPhoneLive(live)
        if (live && (voice.live || voice.state === 'connecting')) {
          voice.stop()
          setMode('closed')
          return
        }
        if (voice.live) voice.sendScreen()
      }),
    [],
  )

  // Fold the launcher after a few quiet seconds.
  useEffect(() => {
    if (mode !== 'closed' || hover) {
      setCompact(false)
      return
    }
    const t = setTimeout(() => setCompact(true), 3000)
    return () => clearTimeout(t)
  }, [mode, hover])

  // Keep a clock running while open, so chips and the user's caption can fade on time.
  useEffect(() => {
    if (mode === 'closed') return
    const t = setInterval(() => now((n) => n + 1), 500)
    return () => clearInterval(t)
  }, [mode])

  // Bookkeeping on every change from the voice client.
  for (const c of v.captions) {
    if (!captionBirth.current.has(c.id)) captionBirth.current.set(c.id, v.tools.length)
    if (c.who === 'user' && !userAt.current.has(c.id)) userAt.current.set(c.id, Date.now())
  }
  for (const t of v.tools) if (t.status !== 'running' && !doneAt.current.has(t.id)) doneAt.current.set(t.id, Date.now())

  useEffect(() => {
    // The session ended underneath us (stop, fatal error after retry): close.
    if (mode !== 'closed' && (v.state === 'idle' || v.state === 'disabled')) setMode('closed')
    // Text typed before the call was up goes out the moment it is.
    if (v.live && queued.current) {
      const t = queued.current
      queued.current = null
      v.sendText(t)
    }
    // A navigating tool ran: fold into the island so the page change is visible.
    if (v.tools.length > seenTools.current) {
      const fresh = v.tools.slice(seenTools.current)
      seenTools.current = v.tools.length
      if (mode === 'full' && fresh.some((t) => NAV.has(t.name))) {
        islandCaptions.current = new Set(v.captions.map((c) => c.id))
        setMode('island')
        setTyping(false)
      }
    }
    // An official just came on the line: unfold so the President sees who is speaking.
    const pid = v.persona?.id ?? null
    if (pid !== lastPersona.current) {
      lastPersona.current = pid
      if (pid && mode === 'island') setMode('full')
    }
    // A new long answer that didn't navigate: unfold to read it.
    if (mode === 'island') {
      const last = [...v.captions].reverse().find((c) => c.who === 'aide')
      if (
        last &&
        !islandCaptions.current.has(last.id) &&
        last.text.length > 180 &&
        captionBirth.current.get(last.id) === v.tools.length
      )
        setMode('full')
    }
  })

  // ⌥Space opens (or mutes when live). Esc ends.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && e.altKey) {
        e.preventDefault()
        if (mode === 'closed') open()
        else if (v.live) v.setMuted(!v.muted)
      } else if (e.key === 'Escape' && mode !== 'closed') {
        end()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const open = () => {
    if (v.state === 'disabled' || phoneLive) return
    setMode('full')
    setTyping(v.textOnly)
    if (!v.live && v.state !== 'connecting') v.start()
  }
  const end = () => {
    v.stop()
    setMode('closed')
    setTyping(false)
  }
  const submit = () => {
    const t = draft.trim()
    if (!t) return
    setDraft('')
    if (v.live) v.sendText(t)
    else {
      queued.current = t
      if (v.state !== 'connecting') v.start()
    }
  }

  // Geometry: the main panel is everything right of the 240px sidebar on md+.
  const sidebar = w >= 768 ? 240 : 0
  const mainX = sidebar + (w - sidebar) / 2
  const orbFull = Math.round(Math.min(h * 0.42, w * 0.6, 380))
  const islandW = Math.min(520, w - sidebar - 32)
  const onCouncil = hash.startsWith('#council')

  const s = v.state
  const t = Date.now()
  const lastAide = [...v.captions].reverse().find((c) => c.who === 'aide')
  const lastUser = [...v.captions].reverse().find((c) => c.who === 'user')
  const userFresh = lastUser && t - (userAt.current.get(lastUser.id) ?? 0) < 3500 && (!lastAide || v.captions.indexOf(lastUser) > v.captions.indexOf(lastAide))
  const tail = (text: string, n: number) => (text.length > n ? `…${text.slice(-n).replace(/^\S*\s/, '')}` : text)
  const caption = userFresh ? lastUser!.text : lastAide?.text ?? ''
  const chips = v.tools.filter((x) => x.status === 'running' || t - (doneAt.current.get(x.id) ?? t) < 2800).slice(-3)
  const chipText = (x: (typeof v.tools)[number]) => {
    const label = cap(toolLabel(x.name, x.args))
    return x.status === 'running' ? `${label}…` : x.status === 'ok' ? `${label} ✓` : `${label} ✗`
  }

  // Where the orb sits, by mode.
  const orbBox = useMemo(() => {
    if (mode === 'island') return { width: 34, height: 34, left: mainX - islandW / 2 + 9, top: 12 + 7 }
    return { width: orbFull, height: orbFull, left: w / 2 - orbFull / 2, top: h * 0.42 - orbFull / 2 }
  }, [mode, mainX, islandW, orbFull, w, h])

  return (
    <MotionConfig reducedMotion="user">
      {/* ── Launcher ───────────────────────────────────────────────────── */}
      <AnimatePresence>
        {mode === 'closed' && !phoneLive && (
          <motion.button
            key="launcher"
            layout
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={SPRING}
            onClick={open}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            onFocus={() => setHover(true)}
            onBlur={() => setHover(false)}
            data-voice-state={s}
            data-voice-compact={compact ? 'true' : 'false'}
            aria-label={s === 'disabled' ? 'Voice unavailable' : 'Talk to the aide (Option+Space)'}
            title={s === 'disabled' ? (v.reason ?? 'Voice off') : 'Talk (⌥Space)'}
            className={cx(
              'fixed z-[70] flex -translate-x-1/2 items-center justify-center rounded-full text-white ring-1 backdrop-blur-xl transition-[background,box-shadow]',
              s === 'disabled' ? 'cursor-not-allowed bg-[#2a2d36]/55 text-white/50 ring-white/10' : 'ring-white/15',
              compact
                ? cx('bg-[#0d1120]/35 shadow-[0_6px_18px_-8px_rgba(0,0,0,.45)] hover:bg-[#0d1120]/70', onCouncil ? 'h-[22px] w-[22px]' : 'h-10 w-10')
                : cx(
                    'bg-[#0d1120]/85 shadow-[0_10px_30px_-12px_rgba(0,0,0,.55)] hover:bg-[#151a2e]/92',
                    onCouncil ? 'h-[22px] gap-1.5 px-2.5 text-[11px]' : 'h-10 gap-2.5 px-3.5 text-[13px]',
                  ),
            )}
            style={{ left: mainX, bottom: onCouncil ? 5 : 14 }}
          >
            <span className={cx('relative shrink-0 rounded-full', compact ? (onCouncil ? 'h-3 w-3' : 'h-5 w-5') : onCouncil ? 'h-2.5 w-2.5' : 'h-4 w-4')}>
              <OrbDot state={s} className="absolute inset-0 rounded-full" />
              {s !== 'disabled' && !reduced && (
                <span className="absolute inset-0 animate-ping rounded-full bg-[#8fb0ff]/35" style={{ animationDuration: '2.8s' }} />
              )}
            </span>
            {!compact && (
              <>
                <span className="font-[540] tracking-[-0.01em] whitespace-nowrap">{s === 'disabled' ? 'Voice off' : s === 'error' ? 'Reconnect' : 'Talk'}</span>
                {!onCouncil && s !== 'disabled' && (
                  <kbd className="rounded-md bg-white/10 px-1.5 py-0.5 font-sans text-[10.5px] text-white/55">⌥ Space</kbd>
                )}
              </>
            )}
          </motion.button>
        )}
      </AnimatePresence>

      {/* ── Full mode backdrop ─────────────────────────────────────────── */}
      <AnimatePresence>
        {mode === 'full' && (
          <motion.div
            key="backdrop"
            className="fixed inset-0 z-[75] backdrop-blur-md"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35 }}
            style={{ background: 'radial-gradient(ellipse at 50% 42%, rgba(10,14,28,.62) 0%, rgba(6,8,16,.86) 55%, rgba(3,4,9,.95) 100%)' }}
            onClick={() => typing && setTyping(false)}
          />
        )}
      </AnimatePresence>

      {/* ── Island capsule ─────────────────────────────────────────────── */}
      <AnimatePresence>
        {mode === 'island' && (
          <motion.div
            key="island"
            initial={{ opacity: 0, y: -10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.96 }}
            transition={SPRING}
            onClick={() => setMode('full')}
            role="button"
            aria-label="Expand voice"
            className="fixed z-[76] flex h-12 cursor-pointer items-center gap-3 rounded-full bg-[#0b0f1d]/90 pr-1.5 pl-[52px] text-white shadow-[0_14px_40px_-14px_rgba(0,0,0,.6)] ring-1 ring-white/10 backdrop-blur-xl"
            style={{ left: mainX - islandW / 2, top: 12, width: islandW }}
          >
            {v.persona && <Avatar id={v.persona.id} color={v.persona.color} size={26} title={v.persona.person} />}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[10.5px] font-[560] tracking-wide text-white/45 uppercase">
                {v.persona ? `${v.persona.person} · ` : ''}
                {v.muted && v.live ? 'Muted' : STATE_LABEL[s]}
              </div>
              <div className="truncate text-[13px] leading-tight text-white/90">{chips[0] ? chipText(chips[chips.length - 1]) : caption ? tail(caption, 90) : 'Go ahead'}</div>
            </div>
            <Level voice={v} />
            {v.persona && (
              <Glass small onClick={(e) => (e.stopPropagation(), v.switchTo(null))} label="Back to aide">
                <CornerUpLeft size={14} />
              </Glass>
            )}
            <Glass small onClick={(e) => (e.stopPropagation(), v.setMuted(!v.muted))} label={v.muted ? 'Unmute' : 'Mute'} active={v.muted}>
              {v.muted ? <MicOff size={15} /> : <Mic size={15} />}
            </Glass>
            <Glass small danger onClick={(e) => (e.stopPropagation(), end())} label="End">
              <PhoneOff size={14} />
            </Glass>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── The orb (one canvas, morphs between full and island) ───────── */}
      {mode !== 'closed' && (
        <motion.div
          key="orb"
          className={cx('fixed z-[77]', mode === 'island' && 'cursor-pointer')}
          initial={{ opacity: 0, scale: 0.85, ...orbBox }}
          animate={{ opacity: 1, scale: 1, ...orbBox }}
          transition={SPRING}
          onClick={() => mode === 'island' && setMode('full')}
          data-voice-state={s}
          data-voice-mode={mode}
        >
          <Orb3D voice={v} reduced={!!reduced} className="h-full w-full" />
        </motion.div>
      )}

      {/* ── Full mode: label, caption, chips, controls ─────────────────── */}
      <AnimatePresence>
        {mode === 'full' && (
          <motion.div
            key="full-ui"
            className="pointer-events-none fixed inset-0 z-[78] text-white"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
          >
            <div className="absolute inset-x-0 top-7 flex flex-col items-center gap-0.5">
              {v.persona && (
                <div className="pointer-events-auto mb-2 flex items-center gap-2.5 rounded-full bg-white/8 py-1 pr-1 pl-1 ring-1 ring-white/12 backdrop-blur-xl">
                  <Avatar id={v.persona.id} color={v.persona.color} size={30} />
                  <span className="text-[13.5px] font-[560] text-white">
                    {v.persona.person}
                    <span className="font-[420] text-white/50"> · {shortTitle(v.persona.title)}</span>
                  </span>
                  <button
                    onClick={() => v.switchTo(null)}
                    className="flex h-7 items-center gap-1 rounded-full bg-white/12 px-2.5 text-[12px] font-[520] text-white/85 hover:bg-white/20"
                  >
                    <CornerUpLeft size={12} /> Aide
                  </button>
                </div>
              )}
              <div className="flex items-center gap-2 text-[12.5px] font-[560] tracking-wide text-white/80">
                <span
                  className={cx(
                    'h-1.5 w-1.5 rounded-full',
                    v.live ? 'bg-emerald-400' : s === 'connecting' ? 'animate-pulse bg-amber-300' : s === 'error' ? 'bg-red-400' : 'bg-white/40',
                  )}
                />
                {v.muted && v.live ? 'Muted' : STATE_LABEL[s]}
              </div>
              <div className="text-[11px] text-white/35">{v.model}</div>
            </div>

            <div className="absolute inset-x-0 flex flex-col items-center px-6" style={{ top: h * 0.42 + orbFull / 2 + 26 }}>
              <AnimatePresence mode="wait">
                <motion.p
                  key={(userFresh ? 'u' : 'a') + (userFresh ? lastUser?.id : lastAide?.id)}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.22 }}
                  className={cx(
                    'max-w-[720px] text-center text-[22px] leading-snug font-[460] tracking-[-0.015em] text-balance md:text-[24px]',
                    userFresh ? 'text-white/55 italic' : 'text-white',
                  )}
                >
                  {caption
                    ? tail(caption, 150)
                    : s === 'connecting'
                      ? 'Connecting…'
                      : s === 'error'
                        ? v.reason
                        : v.textOnly
                          ? 'Mic is off — type below'
                          : 'Go ahead.'}
                </motion.p>
              </AnimatePresence>
              <div className="mt-4 flex min-h-8 flex-col items-center gap-1.5">
                <AnimatePresence>
                  {chips.map((x) => (
                    <motion.span
                      key={x.id}
                      layout
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -10 }}
                      transition={SPRING}
                      className={cx(
                        'rounded-full px-3 py-1 text-[12.5px] font-[520] ring-1 backdrop-blur',
                        x.status === 'error' ? 'bg-red-500/15 text-red-200 ring-red-300/20' : 'bg-white/10 text-white/85 ring-white/15',
                      )}
                    >
                      {chipText(x)}
                    </motion.span>
                  ))}
                </AnimatePresence>
              </div>
            </div>

            <div className="pointer-events-auto absolute inset-x-0 bottom-9 flex flex-col items-center gap-4 px-4">
              <AnimatePresence>
                {typing && (
                  <motion.form
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 10 }}
                    transition={SPRING}
                    onSubmit={(e) => {
                      e.preventDefault()
                      submit()
                    }}
                    className="w-full max-w-[520px]"
                  >
                    <input
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder="Type to the aide"
                      aria-label="Message the aide"
                      className="h-12 w-full rounded-full bg-white/10 px-5 text-center text-[15px] text-white ring-1 ring-white/15 outline-none backdrop-blur-xl placeholder:text-white/35 focus:ring-white/35"
                    />
                  </motion.form>
                )}
              </AnimatePresence>
              <div className="flex items-center gap-4">
                <Glass onClick={() => v.setMuted(!v.muted)} label={v.muted ? 'Unmute' : 'Mute'} active={v.muted} disabled={!v.live || v.textOnly}>
                  {v.muted ? <MicOff size={20} /> : <Mic size={20} />}
                </Glass>
                <Glass onClick={() => setTyping((x) => !x)} label="Keyboard" active={typing}>
                  <Keyboard size={20} />
                </Glass>
                <Glass danger onClick={end} label="End">
                  <PhoneOff size={19} />
                </Glass>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  )
}

function Glass({
  children,
  onClick,
  label,
  active,
  danger,
  small,
  disabled,
}: {
  children: React.ReactNode
  onClick: (e: React.MouseEvent) => void
  label: string
  active?: boolean
  danger?: boolean
  small?: boolean
  disabled?: boolean
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cx(
        'flex shrink-0 items-center justify-center rounded-full ring-1 backdrop-blur-xl transition-[background,transform] active:scale-95 disabled:opacity-35',
        small ? 'h-9 w-9' : 'h-14 w-14',
        danger
          ? 'bg-[#e5484d] text-white ring-white/10 hover:bg-[#ef5a5f]'
          : active
            ? 'bg-white text-[#0b0f1d] ring-white'
            : 'bg-white/10 text-white ring-white/15 hover:bg-white/18',
      )}
    >
      {children}
    </button>
  )
}

/** Five tiny bars following whoever is talking — read per frame, no React renders. */
function Level({ voice: v }: { voice: RealtimeVoice }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  useEffect(() => {
    let raf = 0
    const shape = [0.5, 0.8, 1, 0.8, 0.5]
    const loop = () => {
      const lvl = Math.min(1, v.level * 1.6)
      bars.current.forEach((b, i) => {
        if (b) b.style.height = `${Math.max(3, Math.min(18, 3 + lvl * 16 * shape[i]))}px`
      })
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [v])
  return (
    <span className="flex h-5 items-center gap-[3px] px-1" aria-hidden>
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} ref={(el) => void (bars.current[i] = el)} className="w-[3px] rounded-full bg-white/80" style={{ height: 3 }} />
      ))}
    </span>
  )
}

/** "Secretary of the Treasury" → "Treasury"; "Director, National Economic Council" → "National Economic Council". */
function shortTitle(t: string) {
  return t.replace(/^Secretary of (the )?|^Director,?\s*(of\s*)?(the\s*)?/i, '').replace(/^Office of Management and Budget$/, 'OMB')
}
