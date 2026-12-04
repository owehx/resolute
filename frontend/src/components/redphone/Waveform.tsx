/**
 * Both voices on one line: the counterpart's signal in their flag color above the
 * centre, the President's in white below it. Drawn from the live analysers at 60fps.
 */
import { useEffect, useRef } from 'react'
import type { SecureLine } from './client'

export function Waveform({ line, color, height = 96 }: { line: SecureLine | null; color: string; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    let raf = 0
    const buf = new Uint8Array(1024)
    const smooth = { them: 0, you: 0 }
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const w = c.clientWidth
      const h = c.clientHeight
      if (c.width !== w * dpr || c.height !== h * dpr) {
        c.width = w * dpr
        c.height = h * dpr
      }
      const g = c.getContext('2d')
      if (!g) return
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const mid = h / 2
      g.strokeStyle = 'rgba(255,255,255,0.08)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(0, mid)
      g.lineTo(w, mid)
      g.stroke()
      const lane = (a: AnalyserNode | null, key: 'them' | 'you', stroke: string, dir: 1 | -1) => {
        let level = 0
        const n = a ? a.fftSize : 0
        if (a) {
          a.getByteTimeDomainData(buf.subarray(0, n))
          for (let i = 0; i < n; i++) level = Math.max(level, Math.abs(buf[i] - 128) / 128)
        }
        smooth[key] += (level - smooth[key]) * 0.25
        const amp = Math.min(1, smooth[key] * 2.4)
        const bars = Math.floor(w / 5)
        g.fillStyle = stroke
        for (let i = 0; i < bars; i++) {
          let v = 0.04
          if (a && n) {
            const s = buf[Math.floor((i / bars) * n)] ?? 128
            v = Math.max(0.04, Math.abs(s - 128) / 128) * amp * 2.2
          }
          const env = Math.sin((i / bars) * Math.PI) ** 0.6
          const bh = Math.max(1.5, v * env * (mid - 6))
          g.globalAlpha = 0.35 + 0.65 * Math.min(1, amp * 1.5)
          if (dir === -1) g.fillRect(i * 5, mid - bh - 2, 3, bh)
          else g.fillRect(i * 5, mid + 2, 3, bh)
        }
        g.globalAlpha = 1
      }
      lane(line?.theirs ?? null, 'them', color, -1)
      lane(line?.mine ?? null, 'you', '#e8ecf4', 1)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [line, color])
  return <canvas ref={ref} className="block w-full" style={{ height }} aria-hidden />
}
