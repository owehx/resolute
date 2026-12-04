/**
 * The app's one voice. Every spoken line — an advisor's position, a debate exchange,
 * the Chief of Staff's memo, the Daily Brief — goes through this queue, so only one
 * thing ever speaks at a time.
 *
 * Lines are prepared on the server (/api/audio/prepare → a clip URL in that official's
 * voice: OpenAI TTS, or the Mac's voices as a stand-in), the next line is fetched while
 * the current one plays (gapless), and if the server has no voice at all the browser's
 * own speech synthesis reads the line instead. A WebAudio analyser exposes the live level
 * so seats can glow with the voice.
 */
import { useSyncExternalStore } from 'react'

export type Clip = {
  key: string // unique within its group
  speaker: string // advisor id, 'cos' or 'aide'
  name: string // "Harold Weiss"
  title?: string // "Secretary of the Treasury"
  color: string
  text: string // what is said (plain text)
  meta?: Record<string, unknown>
}

type Prepared = { url: string; provider: string } | { url: null; provider: 'browser' }

export type AudioSnapshot = {
  group: string | null
  owner: string | null
  current: Clip | null
  queue: Clip[]
  played: number // lines finished in this group
  total: number // lines queued in this group so far
  playing: boolean
  paused: boolean
  loading: boolean
  rate: number
  provider: string | null
  error: string | null
}

const RATES = [1, 1.25, 1.5]

let snap: AudioSnapshot = {
  group: null,
  owner: null,
  current: null,
  queue: [],
  played: 0,
  total: 0,
  playing: false,
  paused: false,
  loading: false,
  rate: 1,
  provider: null,
  error: null,
}
const listeners = new Set<() => void>()
const set = (patch: Partial<AudioSnapshot>) => {
  snap = { ...snap, ...patch }
  listeners.forEach((l) => l())
}

/* ── Audio graph ───────────────────────────────────────────────────────────── */

let el: HTMLAudioElement | null = null
let ctx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let buf: Uint8Array<ArrayBuffer> | null = null
let utter: SpeechSynthesisUtterance | null = null
let utterStart = 0
let token = 0 // bumps on every stop/skip so stale callbacks do nothing

function audio(): HTMLAudioElement {
  if (el) return el
  el = new Audio()
  el.preload = 'auto'
  el.addEventListener('ended', () => advance())
  el.addEventListener('error', () => {
    if (snap.current && el?.src) fallbackSpeak(snap.current, token)
  })
  try {
    ctx = new AudioContext()
    const src = ctx.createMediaElementSource(el)
    analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.55
    src.connect(analyser)
    analyser.connect(ctx.destination)
    buf = new Uint8Array(new ArrayBuffer(analyser.fftSize))
  } catch {
    ctx = null
    analyser = null
  }
  return el
}

/* ── Preparing clips ───────────────────────────────────────────────────────── */

const prepared = new Map<string, Promise<Prepared>>()
const blobs = new Map<string, string>()
let serverDown = false

function clipId(c: Clip) {
  return `${c.speaker}|${c.text}`
}

function prepare(c: Clip): Promise<Prepared> {
  const id = clipId(c)
  let p = prepared.get(id)
  if (!p) {
    p = serverDown
      ? Promise.resolve({ url: null, provider: 'browser' } as Prepared)
      : fetch('/api/audio/prepare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: c.text, advisor: c.speaker }),
        })
          .then(async (r) => {
            if (r.status === 503 || r.status === 404) {
              serverDown = r.status === 404 // no audio route at all on this server
              return { url: null, provider: 'browser' } as Prepared
            }
            if (!r.ok) throw new Error(`${r.status}`)
            const j = await r.json()
            return { url: j.url as string, provider: j.provider as string }
          })
          .catch(() => ({ url: null, provider: 'browser' }) as Prepared)
    prepared.set(id, p)
  }
  return p
}

/** Fetch the next clip's audio while the current one plays. */
function preload(c: Clip | undefined) {
  if (!c) return
  const id = clipId(c)
  if (blobs.has(id)) return
  prepare(c).then((p) => {
    if (!p.url || blobs.has(id)) return
    fetch(p.url)
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((b) => {
        if (b.size > 500) blobs.set(id, URL.createObjectURL(b))
      })
      .catch(() => {})
  })
}

/* ── Playback ──────────────────────────────────────────────────────────────── */

async function start(c: Clip, t: number) {
  set({ current: c, loading: true, playing: true, paused: false, error: null })
  preload(snap.queue[0])
  const p = await prepare(c)
  if (t !== token) return
  if (!p.url) return fallbackSpeak(c, t)
  const a = audio()
  a.src = blobs.get(clipId(c)) ?? p.url
  a.playbackRate = snap.rate
  set({ provider: p.provider })
  try {
    if (ctx?.state === 'suspended') await ctx.resume()
    await a.play()
    if (t === token) set({ loading: false })
  } catch {
    if (t === token) fallbackSpeak(c, t)
  }
}

function fallbackSpeak(c: Clip, t: number) {
  if (t !== token) return
  if (!('speechSynthesis' in window)) {
    set({ error: 'No voice available' })
    return advance()
  }
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(c.text)
  const voices = window.speechSynthesis.getVoices()
  const v = voices.find((x) => /en-US/.test(x.lang) && /(Samantha|Google US English|Daniel)/.test(x.name)) ?? voices.find((x) => x.lang.startsWith('en'))
  if (v) u.voice = v
  u.rate = 1.02 * snap.rate
  u.onend = () => {
    if (t === token) advance()
  }
  u.onerror = () => {
    if (t === token) advance()
  }
  utter = u
  utterStart = performance.now()
  set({ loading: false, provider: 'browser' })
  window.speechSynthesis.speak(u)
}

function advance() {
  const t = ++token
  utter = null
  const [next, ...rest] = snap.queue
  const played = snap.current ? snap.played + 1 : snap.played
  if (!next) {
    set({ current: null, queue: [], played, playing: false, paused: false, loading: false })
    return
  }
  set({ queue: rest, played })
  start(next, t)
}

function halt() {
  token++
  el?.pause()
  if (el) el.removeAttribute('src')
  if (utter || ('speechSynthesis' in window && window.speechSynthesis.speaking)) window.speechSynthesis.cancel()
  utter = null
}

/* ── Public API ────────────────────────────────────────────────────────────── */

export const voice = {
  /**
   * Speak clips. A different group replaces whatever is playing; the same group with
   * `append` adds to the end of its queue (lines arriving while a session streams).
   */
  play(clips: Clip[], opts: { group: string; owner?: string; append?: boolean }) {
    audio() // created inside the user's gesture, so the browser lets it play
    if (ctx?.state === 'suspended') ctx.resume().catch(() => {})
    const same = snap.group === opts.group
    if (opts.append && same) {
      const known = new Set([snap.current?.key, ...snap.queue.map((c) => c.key)])
      const fresh = clips.filter((c) => !known.has(c.key))
      if (!fresh.length) return
      set({ queue: [...snap.queue, ...fresh], total: snap.total + fresh.length })
      if (!snap.current) advance()
      else preload(snap.queue[0])
      return
    }
    halt()
    set({ group: opts.group, owner: opts.owner ?? opts.group, current: null, queue: clips, played: 0, total: clips.length, error: null })
    clips.slice(0, 2).forEach((c) => prepare(c))
    advance()
  },

  /** Stop everything, or only when the playing group matches. */
  stop(match?: string | ((group: string) => boolean)) {
    if (match && snap.group) {
      const ok = typeof match === 'string' ? snap.group === match || snap.owner === match : match(snap.group)
      if (!ok) return
    }
    halt()
    set({ current: null, queue: [], playing: false, paused: false, loading: false, group: null, owner: null, played: 0, total: 0 })
  },

  pause() {
    if (!snap.playing || snap.paused) return
    if (utter) window.speechSynthesis.pause()
    else el?.pause()
    set({ paused: true })
  },

  resume() {
    if (!snap.paused) return
    if (utter) window.speechSynthesis.resume()
    else el?.play().catch(() => {})
    set({ paused: false })
  },

  toggle() {
    if (snap.paused) voice.resume()
    else voice.pause()
  },

  skip() {
    if (!snap.current) return
    halt()
    advance()
  },

  cycleRate() {
    const rate = RATES[(RATES.indexOf(snap.rate) + 1) % RATES.length]
    if (el) el.playbackRate = rate
    set({ rate })
  },

  /** 0..1, the loudness of the line being spoken right now. */
  level(): number {
    if (!snap.playing || snap.paused || snap.loading) return 0
    if (utter) {
      // Browser speech can't be measured: a natural-looking syllable rhythm instead.
      const t = performance.now() / 1000
      return 0.35 + 0.25 * Math.abs(Math.sin(t * 7.3)) * Math.abs(Math.sin(t * 2.1 + 1))
    }
    if (!analyser || !buf) return el && !el.paused ? 0.4 : 0
    analyser.getByteTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128
      sum += v * v
    }
    return Math.min(1, Math.sqrt(sum / buf.length) * 4.2)
  },

  /** 0..1 through the current line. */
  progress(): number {
    const c = snap.current
    if (!c || snap.loading) return 0
    const estimate = Math.max(1.5, c.text.length / 15) // ~15 characters a second
    if (utter) return Math.min(1, (performance.now() - utterStart) / 1000 / (estimate / snap.rate))
    if (!el) return 0
    const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : estimate
    return Math.min(1, el.currentTime / d)
  },

  get: () => snap,
  subscribe(fn: () => void) {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
}

export function useVoice(): AudioSnapshot {
  return useSyncExternalStore(voice.subscribe, voice.get, voice.get)
}
