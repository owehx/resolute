/**
 * The secure line: a small, robust WebRTC client for one Red Phone call.
 *
 * The counterpart's Realtime session is minted by the server (POST /api/redphone/<id>/session)
 * with the hidden dossier baked in, so the browser never sees it. Audio flows both ways
 * over WebRTC; transcripts and turn events arrive on the "oai-events" data channel.
 *
 *  - microphone denied        → connects anyway (receive-only audio); the President types
 *  - connection lost mid-call → reconnects once with a fresh key and replays the transcript
 *  - every network step       → bounded by a timeout; nothing throws into React
 */

const CALLS_URL = 'https://api.openai.com/v1/realtime/calls'

export type Line = { id: string; who: 'you' | 'them'; text: string; final: boolean; at: number }
export type CallState = 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'error'

type Opts = {
  callId: string
  interpreter: boolean
  onState: (s: CallState, detail?: string) => void
  onLines: (lines: Line[]) => void
  onTurn?: (who: 'you' | 'them', speaking: boolean) => void
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

export class SecureLine {
  private o: Opts
  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private mic: MediaStream | null = null
  private audioEl: HTMLAudioElement | null = null
  private ctx: AudioContext | null = null
  private lines: Line[] = []
  private byItem = new Map<string, string>() // realtime item id → line id
  private responding = false
  private pendingResponse = false
  private reconnected = false
  private closed = false
  private answered = false
  muted = false
  hasMic = false
  mine: AnalyserNode | null = null
  theirs: AnalyserNode | null = null
  model = ''

  constructor(o: Opts) {
    this.o = o
  }

  get isClosed(): boolean {
    return this.closed
  }

  get transcript(): Line[] {
    return this.lines
  }

  /** Open the line (does not make the counterpart speak yet — see `pickUp`). */
  async connect(): Promise<void> {
    this.o.onState('connecting')
    try {
      this.ctx ??= new AudioContext()
      await this.ctx.resume().catch(() => {})
      await this.open()
      this.o.onState('connected')
    } catch (err: any) {
      this.o.onState('error', String(err?.message ?? err))
      this.teardown(false)
    }
  }

  private async open(): Promise<void> {
    const res = await withTimeout(
      fetch(`/api/redphone/${this.o.callId}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interpreter: this.o.interpreter }),
      }),
      20000,
      'Secure line',
    )
    if (!res.ok) {
      let msg = `${res.status}`
      try {
        msg = (await res.json()).detail ?? msg
      } catch {
        /* keep status */
      }
      throw new Error(msg)
    }
    const key = (await res.json()) as { value: string; model: string }
    this.model = key.model

    const pc = new RTCPeerConnection()
    this.pc = pc
    this.audioEl ??= Object.assign(document.createElement('audio'), { autoplay: true })
    pc.ontrack = (e) => {
      const stream = e.streams[0]
      if (!stream || !this.audioEl) return
      this.audioEl.srcObject = stream
      this.audioEl.play().catch(() => {})
      try {
        const a = this.ctx!.createAnalyser()
        a.fftSize = 1024
        a.smoothingTimeConstant = 0.5
        this.ctx!.createMediaStreamSource(stream).connect(a)
        this.theirs = a
      } catch {
        /* waveform is decoration */
      }
    }

    if (!this.mic && !this.hasMic) {
      try {
        this.mic = await withTimeout(
          navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
          8000,
          'Microphone',
        )
        this.hasMic = true
      } catch {
        this.hasMic = false
      }
    }
    if (this.mic) {
      const track = this.mic.getAudioTracks()[0]
      track.enabled = !this.muted
      pc.addTrack(track, this.mic)
      if (!this.mine) {
        try {
          const a = this.ctx!.createAnalyser()
          a.fftSize = 1024
          a.smoothingTimeConstant = 0.5
          this.ctx!.createMediaStreamSource(this.mic).connect(a)
          this.mine = a
        } catch {
          /* decoration */
        }
      }
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' })
    }

    const dc = pc.createDataChannel('oai-events')
    this.dc = dc
    const opened = new Promise<void>((resolve, reject) => {
      dc.onopen = () => resolve()
      setTimeout(() => reject(new Error('Secure line did not open')), 15000)
    })
    dc.onmessage = (e) => {
      try {
        this.onEvent(JSON.parse(e.data))
      } catch {
        /* ignore malformed */
      }
    }
    dc.onclose = () => this.lost()
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.lost()
    }

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    const sdp = await withTimeout(
      fetch(`${CALLS_URL}?model=${encodeURIComponent(key.model)}`, {
        method: 'POST',
        body: offer.sdp,
        headers: { Authorization: `Bearer ${key.value}`, 'Content-Type': 'application/sdp' },
      }),
      15000,
      'Call setup',
    )
    if (!sdp.ok) throw new Error(`Call setup failed (${sdp.status})`)
    await pc.setRemoteDescription({ type: 'answer', sdp: await sdp.text() })
    await opened
  }

  /** The counterpart answers the phone. */
  pickUp() {
    if (this.answered) return
    this.answered = true
    this.respond(
      'The President of the United States has just called you on the secure line. Answer the phone in character, ' +
        'in one or two sentences: greet them, and signal your position on the topic.',
    )
  }

  private respond(instructions?: string) {
    if (this.responding) {
      this.pendingResponse = true
      return
    }
    this.responding = true
    this.send(instructions ? { type: 'response.create', response: { instructions } } : { type: 'response.create' })
  }

  private send(ev: object): boolean {
    if (this.dc?.readyState !== 'open') return false
    this.dc.send(JSON.stringify(ev))
    return true
  }

  private emit() {
    this.o.onLines([...this.lines])
  }

  private line(who: 'you' | 'them', itemId: string | undefined, text: string, final: boolean) {
    const key = itemId ? `${who}:${itemId}` : undefined
    const existing = key ? this.byItem.get(key) : undefined
    if (existing) {
      const l = this.lines.find((x) => x.id === existing)
      if (l) {
        l.text = text
        l.final = final
      }
    } else {
      const id = `${who}-${this.lines.length}-${Date.now()}`
      if (key) this.byItem.set(key, id)
      this.lines.push({ id, who, text, final, at: Date.now() })
    }
    this.emit()
  }

  private onEvent(e: any) {
    switch (e.type) {
      case 'input_audio_buffer.speech_started':
        this.o.onTurn?.('you', true)
        break
      case 'input_audio_buffer.speech_stopped':
        this.o.onTurn?.('you', false)
        break
      case 'input_audio_buffer.committed':
        // Hold the President's place in the transcript before the words arrive.
        this.line('you', e.item_id, '…', false)
        break
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(e.transcript ?? '').trim()
        if (text) this.line('you', e.item_id, text, true)
        else {
          const id = this.byItem.get(`you:${e.item_id}`)
          this.lines = this.lines.filter((l) => l.id !== id)
          this.emit()
        }
        break
      }
      case 'response.created':
        this.responding = true
        break
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta': {
        const key = `them:${e.item_id}`
        const id = this.byItem.get(key)
        const prev = id ? (this.lines.find((l) => l.id === id)?.text ?? '') : ''
        this.line('them', e.item_id, prev + (e.delta ?? ''), false)
        break
      }
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (e.transcript) this.line('them', e.item_id, String(e.transcript), true)
        break
      case 'output_audio_buffer.started':
        this.o.onTurn?.('them', true)
        break
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        this.o.onTurn?.('them', false)
        break
      case 'response.done':
        this.responding = false
        if (this.pendingResponse) {
          this.pendingResponse = false
          this.respond()
        }
        break
      case 'error':
        // Most errors are per-request (e.g. a response already in progress); the line stays up.
        if (String(e.error?.code ?? '').includes('session_expired')) this.lost()
        break
    }
  }

  /** The President types instead of (or as well as) speaking. */
  say(text: string) {
    const t = text.trim()
    if (!t) return
    this.line('you', undefined, t, true)
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } })
    this.respond()
  }

  setMuted(m: boolean) {
    this.muted = m
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = !m))
  }

  private async lost() {
    if (this.closed || !this.pc) return
    if (this.reconnected) {
      this.o.onState('error', 'The line dropped.')
      this.teardown(false)
      return
    }
    this.reconnected = true
    this.o.onState('reconnecting')
    this.closePeer()
    try {
      await this.open()
      const recap = this.lines
        .filter((l) => l.final)
        .slice(-24)
        .map((l) => `${l.who === 'you' ? 'PRESIDENT' : 'YOU'}: ${l.text}`)
        .join('\n')
      this.send({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'system',
          content: [{ type: 'input_text', text: `The line dropped briefly and is back. The call so far:\n${recap}\nContinue in character; do not greet again.` }],
        },
      })
      this.responding = false
      this.o.onState('connected')
    } catch (err: any) {
      this.o.onState('error', String(err?.message ?? err))
      this.teardown(false)
    }
  }

  private closePeer() {
    // Detach first, so closing the old line never looks like losing it.
    if (this.dc) {
      this.dc.onclose = null
      this.dc.onmessage = null
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
    }
    try {
      this.dc?.close()
    } catch {
      /* closing */
    }
    try {
      this.pc?.close()
    } catch {
      /* closing */
    }
    this.dc = null
    this.pc = null
    this.theirs = null
  }

  /** Hang up and release everything. */
  teardown(announce = true) {
    if (this.closed) return
    this.closed = true
    this.closePeer()
    this.mic?.getTracks().forEach((t) => t.stop())
    this.mic = null
    this.mine = null
    if (this.audioEl) {
      this.audioEl.srcObject = null
      this.audioEl = null
    }
    this.ctx?.close().catch(() => {})
    this.ctx = null
    if (announce) this.o.onState('ended')
  }
}
