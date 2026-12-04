/**
 * Telephone sounds, synthesized (no audio files): the US ringback (440 + 480 Hz, two
 * seconds on, four off), the secure-line handshake chirp, and the hang-up tone.
 */

let ctx: AudioContext | null = null
function ac(): AudioContext | null {
  try {
    ctx ??= new AudioContext()
    ctx.resume().catch(() => {})
    return ctx
  } catch {
    return null
  }
}

function tone(freqs: number[], start: number, dur: number, gain = 0.06) {
  const a = ac()
  if (!a) return
  const g = a.createGain()
  g.gain.setValueAtTime(0, a.currentTime + start)
  g.gain.linearRampToValueAtTime(gain, a.currentTime + start + 0.02)
  g.gain.setValueAtTime(gain, a.currentTime + start + dur - 0.03)
  g.gain.linearRampToValueAtTime(0, a.currentTime + start + dur)
  g.connect(a.destination)
  for (const f of freqs) {
    const o = a.createOscillator()
    o.frequency.value = f
    o.connect(g)
    o.start(a.currentTime + start)
    o.stop(a.currentTime + start + dur + 0.05)
  }
}

/** Ring until stopped. Returns a stop function. */
export function ringback(): () => void {
  let stopped = false
  const ring = () => {
    if (stopped) return
    tone([440, 480], 0, 2, 0.05)
  }
  ring()
  const t = setInterval(ring, 6000)
  return () => {
    stopped = true
    clearInterval(t)
    ctx?.close().catch(() => {})
    ctx = null
  }
}

/** The line goes secure: two quick high blips and a soft low confirm. */
export function secureChirp() {
  tone([1400], 0, 0.07, 0.05)
  tone([1400], 0.12, 0.07, 0.05)
  tone([700], 0.26, 0.16, 0.04)
}

/** Hang-up: a short falling pair. */
export function hangupTone() {
  tone([620], 0, 0.12, 0.05)
  tone([440], 0.14, 0.18, 0.05)
}
