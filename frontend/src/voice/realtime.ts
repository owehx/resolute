/**
 * A WebRTC client for the OpenAI Realtime API (GA), built to survive a live demo.
 *
 * The OpenAI key stays on our server: we ask /api/voice/session for a short-lived
 * ephemeral key, then talk to OpenAI directly. Audio flows over the peer connection;
 * events flow over the "oai-events" data channel. Tools run in the browser.
 *
 * Failure handling:
 *  - voice not configured (503)   → state 'disabled' with the reason
 *  - microphone denied            → connects anyway, text-only (recvonly audio)
 *  - connection or channel lost   → one automatic reconnect with a fresh key
 *  - ephemeral key lapses         → harmless (it only gates setup); renew near the call's max length
 *  - a tool hangs                 → 15s timeout, the model gets {ok:false}
 *  - nothing ever throws out of this class
 */

export type VoiceState = 'idle' | 'disabled' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error'

export type Caption = { id: string; who: 'user' | 'aide'; text: string; final: boolean }
export type ToolRun = { id: string; name: string; args: Record<string, unknown>; status: 'running' | 'ok' | 'error'; message?: string }

export type ToolResult = { ok: boolean; message: string; data?: unknown }
export type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<ToolResult>
/** An official speaking in their own voice (a persona session), or null for the aide. */
export type Persona = { id: string; person: string; title: string; color: string }

type Listener = () => void

const TOOL_TIMEOUT = 15_000
const CALLS_URL = 'https://api.openai.com/v1/realtime/calls'

function withTimeout<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback()), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(fallback())
      },
    )
  })
}

/** Live audio features for the orb: three bands, loudness, and a transient burst (0..1 each). */
export type Bands = { low: number; mid: number; high: number; rms: number; burst: number }
const ZERO: Bands = { low: 0, mid: 0, high: 0, rms: 0, burst: 0 }

/**
 * One analyser, read every frame: low (60–250 Hz), mid (250 Hz–2 kHz), high (2–6 kHz)
 * and RMS, each through an envelope (fast attack ~40 ms, slower release ~250 ms), plus
 * onset detection (energy jumping above its moving average) that fires a burst.
 */
class BandMeter {
  readonly analyser: AnalyserNode
  private freq: Uint8Array<ArrayBuffer>
  private time: Uint8Array<ArrayBuffer>
  private ranges: [number, number][]
  out: Bands = { ...ZERO }
  private avg = 0
  private lastOnset = 0

  constructor(ctx: AudioContext) {
    const an = ctx.createAnalyser()
    an.fftSize = 1024
    an.smoothingTimeConstant = 0.6
    an.minDecibels = -92
    an.maxDecibels = -22
    this.analyser = an
    this.freq = new Uint8Array(an.frequencyBinCount)
    this.time = new Uint8Array(an.fftSize)
    const hz = ctx.sampleRate / an.fftSize
    const bin = (f: number) => Math.max(1, Math.min(an.frequencyBinCount - 1, Math.round(f / hz)))
    this.ranges = [
      [bin(60), bin(250)],
      [bin(250), bin(2000)],
      [bin(2000), bin(6000)],
    ]
  }

  update(dt: number, silent: boolean): Bands {
    const env = (prev: number, x: number) => {
      const tau = x > prev ? 0.04 : 0.25
      return prev + (x - prev) * (1 - Math.exp(-dt / tau))
    }
    let low = 0
    let mid = 0
    let high = 0
    let rms = 0
    if (!silent) {
      this.analyser.getByteFrequencyData(this.freq)
      const band = ([a, b]: [number, number]) => {
        let sum = 0
        for (let i = a; i < b; i++) sum += this.freq[i]
        const mean = sum / Math.max(1, b - a) / 255
        return Math.min(1, Math.max(0, (mean - 0.12) / 0.55))
      }
      low = band(this.ranges[0])
      mid = band(this.ranges[1])
      high = Math.min(1, band(this.ranges[2]) * 1.6)
      this.analyser.getByteTimeDomainData(this.time)
      let sq = 0
      for (const v of this.time) sq += (v - 128) ** 2
      rms = Math.min(1, Math.sqrt(sq / this.time.length) / 36)
    }
    const o = this.out
    o.low = env(o.low, low)
    o.mid = env(o.mid, mid)
    o.high = env(o.high, high)
    o.rms = env(o.rms, rms)
    // Onsets: energy well above its ~0.5s moving average, at most every 110 ms.
    const energy = rms * 0.6 + mid * 0.25 + high * 0.15
    const now = performance.now()
    if (energy > this.avg * 1.45 + 0.06 && now - this.lastOnset > 110) {
      this.lastOnset = now
      o.burst = Math.min(1, o.burst + 0.65 + energy * 0.5)
    }
    this.avg += (energy - this.avg) * (1 - Math.exp(-dt / 0.5))
    o.burst *= Math.exp(-dt / 0.32)
    return o
  }
}

export class RealtimeVoice {
  state: VoiceState = 'idle'
  reason: string | null = null
  model = 'gpt-realtime-2.1'
  muted = false
  textOnly = false
  captions: Caption[] = []
  tools: ToolRun[] = []
  /** 0..1 audio level of whoever is talking (aide while speaking, mic otherwise).
   *  Read it in an animation frame — it changes every frame and does not re-render React. */
  level = 0
  /** 0..1, the President's microphone and the aide's voice separately. */
  inLevel = 0
  outLevel = 0
  /** Frequency bands of whoever is talking — the orb reads this every frame. */
  bands: Bands = { ...ZERO }
  private inMeter: BandMeter | null = null
  private outMeter: BandMeter | null = null
  private simMeter: BandMeter | null = null
  private simStop: (() => void) | null = null
  private lastTick = 0

  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private mic: MediaStream | null = null
  private audio: HTMLAudioElement | null = null
  private ctx: AudioContext | null = null
  private raf = 0
  private renew: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<Listener>()
  private wanted = false
  private reconnects = 0
  private generation = 0
  private responding = false
  private pendingTools = 0
  private followUp = false

  persona: Persona | null = null
  /** The voice of the current session (e.g. 'marin' for the aide, 'cedar' for Treasury). */
  voiceName: string | null = null
  private advisor: string | null = null
  private greet = false
  private lastScreen = ''
  private screenTimer: ReturnType<typeof setTimeout> | null = null
  private runTool: ToolRunner
  private describe: () => string
  private currentOffice: () => string | null

  constructor(runTool: ToolRunner, describe: () => string = () => '', currentOffice: () => string | null = () => null) {
    this.runTool = runTool
    this.describe = describe
    this.currentOffice = currentOffice
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit() {
    this.listeners.forEach((l) => {
      try {
        l()
      } catch {
        /* a broken listener never breaks the call */
      }
    })
  }

  private set(state: VoiceState, reason: string | null = this.reason) {
    this.state = state
    this.reason = reason
    this.emit()
  }

  /** Voice isn't available here (e.g. no key on the server); the orb says so. */
  disable(reason: string) {
    if (this.state === 'idle') this.set('disabled', reason)
  }

  get live() {
    return ['listening', 'thinking', 'speaking'].includes(this.state)
  }

  /* ── Lifecycle ─────────────────────────────────────────────────────────── */

  async start(): Promise<void> {
    if (this.state === 'connecting' || this.live) return
    this.wanted = true
    this.reconnects = 0
    await this.connect()
  }

  stop() {
    this.wanted = false
    this.advisor = null
    this.persona = null
    this.greet = false
    this.teardown()
    this.set('idle', null)
  }

  /** Hand the line to an official (by office id), or back to the aide (null). A voice
   *  cannot change mid-session, so this opens a new session; the mic stays open. */
  switchTo(advisor: string | null) {
    if (advisor === this.advisor && this.live) return
    this.advisor = advisor
    this.greet = true
    this.wanted = true
    this.reconnects = 0
    this.connect()
  }

  /** Tell the model what is on screen (a system item, no response). Debounced, deduped. */
  sendScreen(force = false) {
    if (this.screenTimer) clearTimeout(this.screenTimer)
    this.screenTimer = setTimeout(() => {
      let text = ''
      try {
        text = this.describe()
      } catch {
        return
      }
      if (!text || (!force && text === this.lastScreen)) return
      if (
        this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } })
      )
        this.lastScreen = text
    }, force ? 0 : 700)
  }

  private async connect(): Promise<void> {
    const gen = ++this.generation
    this.teardown(false)
    this.set('connecting', null)
    try {
      // 1. An ephemeral key from our server (the real key never reaches the browser).
      const url = this.advisor ? `/api/voice/session?advisor=${encodeURIComponent(this.advisor)}` : '/api/voice/session'
      const res = await fetch(url, { method: 'POST' })
      if (gen !== this.generation) return
      if (!res.ok) {
        let detail = `${res.status}`
        try {
          detail = (await res.json()).detail ?? detail
        } catch {
          /* not JSON */
        }
        if (res.status === 503) {
          this.wanted = false
          return this.set('disabled', 'Voice not configured')
        }
        throw new Error(String(detail))
      }
      const session = (await res.json()) as { value: string; expires_at?: number; model?: string; voice?: string; persona?: Persona | null }
      this.model = session.model ?? this.model
      this.persona = session.persona ?? null
      this.voiceName = session.voice ?? null

      // 2. The microphone — optional. Without it we still connect, text-only.
      if (!this.mic) {
        try {
          this.mic = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          })
          this.textOnly = false
        } catch {
          this.mic = null
          this.textOnly = true
        }
      }
      if (gen !== this.generation) return

      // 3. The peer connection.
      const pc = new RTCPeerConnection()
      this.pc = pc
      this.audio ??= Object.assign(document.createElement('audio'), { autoplay: true })
      pc.ontrack = (e) => {
        if (this.audio) this.audio.srcObject = e.streams[0]
        this.analyse(e.streams[0], 'out')
      }
      if (this.mic) {
        const track = this.mic.getAudioTracks()[0]
        track.enabled = !this.muted
        pc.addTrack(track, this.mic)
        this.analyse(this.mic, 'in')
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' })
      }
      pc.onconnectionstatechange = () => {
        if (gen !== this.generation) return
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') this.lost('Connection lost')
      }

      const dc = pc.createDataChannel('oai-events')
      this.dc = dc
      dc.onmessage = (m) => {
        if (gen !== this.generation) return
        try {
          this.onEvent(JSON.parse(m.data))
        } catch {
          /* ignore malformed events */
        }
      }
      dc.onclose = () => {
        if (gen === this.generation && this.wanted) this.lost('Channel closed')
      }
      const opened = new Promise<boolean>((resolve) => {
        dc.onopen = () => resolve(true)
        setTimeout(() => resolve(false), 15_000)
      })

      // 4. SDP handshake with OpenAI.
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      const answer = await fetch(`${CALLS_URL}?model=${encodeURIComponent(this.model)}`, {
        method: 'POST',
        body: offer.sdp,
        headers: { Authorization: `Bearer ${session.value}`, 'Content-Type': 'application/sdp' },
      })
      if (gen !== this.generation) return
      if (!answer.ok) {
        let msg = ''
        try {
          msg = JSON.parse(await answer.text())?.error?.message ?? ''
        } catch {
          /* not JSON */
        }
        // Out of credits / quota: retrying won't help — say so plainly and stop.
        if (answer.status === 429 && /credit|quota|billing/i.test(msg)) {
          this.wanted = false
          this.teardown()
          return this.set('error', 'OpenAI account is out of credits')
        }
        throw new Error(msg ? msg.slice(0, 140) : `OpenAI ${answer.status}`)
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: await answer.text() })
      if (!(await opened)) throw new Error('Data channel never opened')
      if (gen !== this.generation) return

      this.reconnects = 0
      this.set('listening', this.textOnly ? 'Mic off · type instead' : null)

      // The model always knows where the President is…
      this.lastScreen = ''
      this.sendScreen(true)
      // …and after a hand-off, the new voice speaks first.
      if (this.greet) {
        this.greet = false
        setTimeout(() => {
          this.send({
            type: 'response.create',
            response: {
              instructions: this.persona
                ? 'Greet the President in one sentence and give your one-line read of your portfolio right now.'
                : 'Tell the President in a few words that you are back with them.',
            },
          })
        }, 50)
      }

      // 5. The ephemeral key only gates call setup (every reconnect mints a fresh one), so a
      //    live call outlives it. Realtime calls do end at their maximum length, so renew
      //    quietly just before that, between turns.
      const renewAt = 55 * 60_000
      const tryRenew = () => {
        if (!this.wanted || gen !== this.generation) return
        if (this.responding || this.pendingTools > 0) this.renew = setTimeout(tryRenew, 5_000)
        else this.connect()
      }
      this.renew = setTimeout(tryRenew, renewAt)
    } catch (err: any) {
      if (gen !== this.generation) return
      this.lost(String(err?.message ?? err))
    }
  }

  private lost(why: string) {
    if (!this.wanted) return
    if (this.reconnects < 1) {
      this.reconnects++
      this.pushCaption('aide', 'Reconnecting…', true)
      this.connect()
      return
    }
    this.wanted = false
    this.teardown()
    this.set('error', why)
  }

  private teardown(full = true) {
    if (this.renew) clearTimeout(this.renew)
    this.renew = null
    if (this.screenTimer) clearTimeout(this.screenTimer)
    this.screenTimer = null
    try {
      this.dc?.close()
    } catch {
      /* already closed */
    }
    try {
      this.pc?.getSenders().forEach((s) => s.track && full && s.track.stop())
      this.pc?.close()
    } catch {
      /* already closed */
    }
    this.dc = null
    this.pc = null
    this.responding = false
    this.followUp = false
    this.pendingTools = 0
    cancelAnimationFrame(this.raf)
    this.inMeter = null
    this.outMeter = null
    this.level = 0
    this.inLevel = 0
    this.outLevel = 0
    this.bands = { ...ZERO }
    if (full) {
      this.mic?.getTracks().forEach((t) => t.stop())
      this.mic = null
      if (this.audio) this.audio.srcObject = null
      this.ctx?.close().catch(() => {})
      this.ctx = null
    }
  }

  /* ── Audio levels, for the orb ──────────────────────────────────────────── */

  private analyse(stream: MediaStream, which: 'in' | 'out') {
    try {
      this.ctx ??= new AudioContext()
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
      const meter = new BandMeter(this.ctx)
      this.ctx.createMediaStreamSource(stream).connect(meter.analyser)
      if (which === 'out') this.outMeter = meter
      else this.inMeter = meter
      this.loop()
    } catch {
      /* no Web Audio: the orb just breathes */
    }
  }

  /** One frame loop reads every meter; the orb and the island read the results. */
  private loop() {
    cancelAnimationFrame(this.raf)
    this.lastTick = performance.now()
    const tick = () => {
      const now = performance.now()
      const dt = Math.min(0.1, (now - this.lastTick) / 1000)
      this.lastTick = now
      const inB = this.inMeter?.update(dt, this.muted) ?? ZERO
      const outB = this.outMeter?.update(dt, false) ?? ZERO
      const simB = this.simMeter?.update(dt, false)
      this.inLevel = inB.rms
      this.outLevel = simB ? simB.rms : outB.rms
      this.bands = simB ?? (this.state === 'speaking' ? outB : this.state === 'listening' ? inB : ZERO)
      this.level = this.bands.rms
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  /**
   * A synthetic voice through the same analyser path — for tests and demos without a
   * live call: a buzzy 120–180 Hz source through two formant filters, plus sibilant
   * noise, gated into 4–6 syllables a second with pauses. Pins the state to 'speaking'.
   */
  simulate(on: boolean) {
    this.simStop?.()
    this.simStop = null
    this.simMeter = null
    if (!on) {
      if (this.state === 'speaking' && !this.responding) this.set(this.pc ? 'listening' : 'idle')
      return
    }
    try {
      this.ctx ??= new AudioContext()
      const ctx = this.ctx
      if (ctx.state === 'suspended') ctx.resume().catch(() => {})
      const meter = new BandMeter(ctx)
      const osc = ctx.createOscillator()
      osc.type = 'sawtooth'
      osc.frequency.value = 140
      const f1 = Object.assign(ctx.createBiquadFilter(), { type: 'bandpass' as BiquadFilterType })
      f1.frequency.value = 700
      f1.Q.value = 3
      const f2 = Object.assign(ctx.createBiquadFilter(), { type: 'bandpass' as BiquadFilterType })
      f2.frequency.value = 1800
      f2.Q.value = 4
      const noise = ctx.createBufferSource()
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
      const data = buf.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
      noise.buffer = buf
      noise.loop = true
      const hiss = Object.assign(ctx.createBiquadFilter(), { type: 'highpass' as BiquadFilterType })
      hiss.frequency.value = 3500
      const voiced = ctx.createGain()
      const sib = ctx.createGain()
      voiced.gain.value = 0
      sib.gain.value = 0
      osc.connect(f1).connect(voiced)
      osc.connect(f2).connect(voiced)
      noise.connect(hiss).connect(sib)
      voiced.connect(meter.analyser)
      sib.connect(meter.analyser)
      osc.start()
      noise.start()
      let live = true
      const syllable = () => {
        if (!live) return
        const t = ctx.currentTime
        const len = 0.12 + Math.random() * 0.16
        const pause = Math.random() < 0.18 ? 0.35 + Math.random() * 0.4 : 0.03 + Math.random() * 0.08
        const peak = 0.5 + Math.random() * 0.9
        osc.frequency.setTargetAtTime(120 + Math.random() * 70, t, 0.03)
        f1.frequency.setTargetAtTime(400 + Math.random() * 600, t, 0.04)
        f2.frequency.setTargetAtTime(1200 + Math.random() * 1400, t, 0.04)
        voiced.gain.cancelScheduledValues(t)
        voiced.gain.setTargetAtTime(peak, t, 0.012)
        voiced.gain.setTargetAtTime(0, t + len, 0.04)
        if (Math.random() < 0.35) {
          sib.gain.setTargetAtTime(0.35, t + len * 0.6, 0.01)
          sib.gain.setTargetAtTime(0, t + len + 0.05, 0.03)
        }
        setTimeout(syllable, (len + pause) * 1000)
      }
      syllable()
      this.simMeter = meter
      this.simStop = () => {
        live = false
        try {
          osc.stop()
          noise.stop()
          voiced.disconnect()
          sib.disconnect()
        } catch {
          /* already stopped */
        }
      }
      this.loop()
      this.set('speaking')
    } catch {
      /* no Web Audio */
    }
  }

  /* ── Talking ────────────────────────────────────────────────────────────── */

  private send(event: Record<string, unknown>): boolean {
    if (!this.dc || this.dc.readyState !== 'open') return false
    try {
      this.dc.send(JSON.stringify(event))
      return true
    } catch {
      return false
    }
  }

  sendText(text: string): boolean {
    const t = text.trim()
    if (!t) return false
    if (this.responding) this.interrupt()
    this.pushCaption('user', t, true)
    const ok =
      this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } }) &&
      this.send({ type: 'response.create' })
    if (ok) this.set('thinking')
    return ok
  }

  setMuted(m: boolean) {
    this.muted = m
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = !m))
    this.emit()
  }

  interrupt() {
    if (!this.responding) return
    this.send({ type: 'response.cancel' })
    this.send({ type: 'output_audio_buffer.clear' })
    this.responding = false
    if (this.live) this.set('listening')
  }

  /* ── Events from OpenAI ─────────────────────────────────────────────────── */

  private pushCaption(who: 'user' | 'aide', text: string, final: boolean, id = `${who}-${Date.now()}-${Math.random()}`) {
    this.captions = [...this.captions, { id, who, text, final }].slice(-16)
    this.emit()
  }

  private upsertCaption(id: string, who: 'user' | 'aide', fn: (prev: string) => string, final: boolean) {
    const i = this.captions.findIndex((c) => c.id === id)
    if (i < 0) this.captions = [...this.captions, { id, who, text: fn(''), final }].slice(-16)
    else {
      const next = [...this.captions]
      next[i] = { ...next[i], text: fn(next[i].text), final }
      this.captions = next
    }
    this.emit()
  }

  private onEvent(e: any) {
    switch (e.type) {
      case 'session.created':
      case 'session.updated':
        if (this.state === 'connecting') this.set('listening')
        break
      case 'input_audio_buffer.speech_started':
        if (this.responding) this.interrupt()
        this.set('listening')
        break
      case 'input_audio_buffer.speech_stopped':
        this.set('thinking')
        break
      case 'conversation.item.input_audio_transcription.completed':
        if (e.transcript?.trim()) this.upsertCaption(`u-${e.item_id}`, 'user', () => e.transcript.trim(), true)
        break
      case 'response.created':
        this.responding = true
        if (this.state !== 'speaking') this.set('thinking')
        break
      case 'output_audio_buffer.started':
        this.set('speaking')
        break
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        if (this.live && !this.responding) this.set('listening')
        break
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
      case 'response.text.delta':
        if (this.state !== 'speaking' && !this.textOnly) this.set('speaking')
        this.upsertCaption(`a-${e.item_id}`, 'aide', (p) => p + (e.delta ?? ''), false)
        break
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
      case 'response.output_text.done':
      case 'response.text.done':
        if (e.transcript ?? e.text) this.upsertCaption(`a-${e.item_id}`, 'aide', () => e.transcript ?? e.text, true)
        break
      case 'response.function_call_arguments.done':
        this.callTool(e.name, e.call_id, e.arguments)
        break
      case 'response.done':
        this.responding = false
        if (this.followUp && this.pendingTools === 0) {
          this.followUp = false
          this.send({ type: 'response.create' })
        }
        if (e.response?.status === 'failed') {
          const msg = e.response?.status_details?.error?.message
          if (msg) this.pushCaption('aide', `⚠ ${msg}`, true)
        }
        // Speaking state ends when the audio buffer drains (output_audio_buffer.stopped).
        if (this.state === 'thinking' && this.pendingTools === 0) this.set('listening')
        break
      case 'error': {
        const msg = e.error?.message ?? 'Realtime error'
        // Cancelling when nothing is in flight is harmless; don't alarm anyone.
        if (!/no active response|cancel/i.test(msg)) this.pushCaption('aide', `⚠ ${msg}`, true)
        break
      }
    }
  }

  private async callTool(name: string, callId: string, raw: string) {
    let args: Record<string, unknown> = {}
    try {
      args = raw ? JSON.parse(raw) : {}
    } catch {
      args = {}
    }
    const id = callId || `${name}-${Date.now()}`
    const gen = this.generation

    // Hand-offs are the client's job: a new session in another voice.
    if (name === 'talk_to_advisor' || name === 'return_to_aide') {
      const office = typeof args.office === 'string' && args.office ? args.office : null
      const target = name === 'talk_to_advisor' ? (office ?? this.currentOffice()) : office
      const ok = name === 'return_to_aide' || !!target
      if (ok && target === this.advisor) {
        // Already on that line: just answer the call.
        this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ ok: true, message: 'Already on this line.' }) } })
        if (this.responding) this.followUp = true
        else this.send({ type: 'response.create' })
        return
      }
      this.tools = [...this.tools, { id, name, args: { ...args, office: target ?? undefined }, status: ok ? 'ok' : 'error', message: ok ? 'Handing off' : 'Which official?' } as ToolRun].slice(-12)
      this.emit()
      if (!ok) {
        this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ ok: false, message: 'Which official? Name an office.' }) } })
        if (this.responding) this.followUp = true
        else this.send({ type: 'response.create' })
        return
      }
      // Let the current sentence land, then switch lines.
      setTimeout(() => gen === this.generation && this.switchTo(target), 450)
      return
    }
    this.tools = [...this.tools, { id, name, args, status: 'running' as const }].slice(-12)
    this.pendingTools++
    this.set('thinking')
    const result = await withTimeout(
      this.runTool(name, args).catch((err) => ({ ok: false, message: String(err?.message ?? err) })),
      TOOL_TIMEOUT,
      () => ({ ok: false, message: `${name} timed out` }),
    )
    this.tools = this.tools.map((t) =>
      t.id === id ? { ...t, status: result.ok ? 'ok' : 'error', message: result.message } : t,
    )
    this.emit()
    if (gen !== this.generation) return // the call was replaced while the tool ran
    this.pendingTools = Math.max(0, this.pendingTools - 1)
    let output: string
    try {
      output = JSON.stringify(result)
    } catch {
      output = JSON.stringify({ ok: result.ok, message: result.message })
    }
    if (output.length > 6000) output = output.slice(0, 6000)
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } })
    // Ask for the follow-up turn once every tool has answered — and only once the response
    // that called them has closed (a second response.create while one is open is an error).
    if (this.pendingTools === 0) {
      if (this.responding) this.followUp = true
      else this.send({ type: 'response.create' })
    }
  }
}
