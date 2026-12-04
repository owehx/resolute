/**
 * Hearing the room: what each official says aloud, the ring that glows with their
 * voice, and the caption strip with the controls.
 */
import { Pause, Play, SkipForward, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Avatar } from '../ui'
import { voice, useVoice, type Clip } from './engine'

/* ── Scripts: markdown in, a short spoken line out ─────────────────────────── */

export function plain(md: string): string {
  return md
    .replace(/^\|?\s*:?-{2,}.*$/gm, '')
    .replace(/^\|(.+)\|$/gm, (_, row: string) => row.split('|').map((c) => c.trim()).filter(Boolean).join('. ') + '.')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Cut at a sentence end before `max` characters. */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf('? '))
  return (end > max * 0.45 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '')).replace(/;$/, '.') + (end > max * 0.45 ? '' : '.')
}

/** An advisor's position, spoken: the bottom line and what they recommend. */
export function positionScript(md: string): string {
  const bottom = md.match(/\*\*Bottom line:\*\*\s*(.+)/i)?.[1]
  const recBlock = md.match(/\*\*Recommend:?\*\*\s*:?\s*\n?([\s\S]*?)(?=\n\s*\*\*|$)/i)?.[1] ?? ''
  const recs = recBlock
    .split('\n')
    .map((l) => l.replace(/^\s*[-*•\d.]+\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .map((r) => plain(r).replace(/\.$/, ''))
  if (!bottom) return cap(plain(md), 380)
  const line = `${plain(bottom)}${recs.length ? ` I recommend we ${recs.map((r) => r.charAt(0).toLowerCase() + r.slice(1)).join('; and ')}.` : ''}`
  return cap(line, 420)
}

export function exchangeScript(text: string): string {
  return cap(plain(text.replace(/^\s*TO:\s*\w+\s*/i, '')), 420)
}

export function chiefScript(memo: string): string {
  const rec = memo.match(/#+\s*Recommendation\s*\n+([\s\S]*?)(?=\n#+\s|$)/i)?.[1]
  return cap(`Here is my recommendation. ${plain(rec ?? memo)}`, 620)
}

/** A long document as spoken sections (one clip per heading; long sections split by paragraph). */
export function sectionScripts(md: string, max = 1200): { text: string; section: number }[] {
  const sections: string[] = []
  let cur: string[] = []
  for (const line of md.split('\n')) {
    if (/^#{1,4}\s/.test(line) && cur.join('').trim()) {
      sections.push(cur.join('\n'))
      cur = []
    }
    cur.push(line)
  }
  if (cur.join('').trim()) sections.push(cur.join('\n'))
  const out: { text: string; section: number }[] = []
  sections.forEach((s, i) => {
    let buf = ''
    for (const para of s.split(/\n{2,}/)) {
      const p = plain(para)
      if (!p) continue
      if (buf && (buf + ' ' + p).length > max) {
        out.push({ text: buf, section: i })
        buf = ''
      }
      buf = buf ? `${buf} ${p}` : cap(p, max)
    }
    if (buf) out.push({ text: buf, section: i })
  })
  return out
}

export const CHIEF = { speaker: 'cos', name: 'Daniel Whitaker', title: 'Chief of Staff', color: '#1b1b1b' }

/** Read a document aloud as the Chief of Staff. */
export function readAloud(md: string, group: string) {
  const clips: Clip[] = sectionScripts(md).map((s, i) => ({ ...CHIEF, key: `${group}:${i}`, text: s.text, meta: { section: s.section } }))
  if (clips.length) voice.play(clips, { group })
}

/* ── The ring around whoever is speaking ───────────────────────────────────── */

export function VoiceRing({ size, color }: { size: number; color: string }) {
  const a = useRef<HTMLSpanElement>(null)
  const b = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0
    let smooth = 0
    const loop = () => {
      const l = voice.level()
      smooth += (l - smooth) * (l > smooth ? 0.5 : 0.12)
      if (a.current) {
        a.current.style.transform = `scale(${1.06 + smooth * 0.32})`
        a.current.style.opacity = String(0.35 + smooth * 0.6)
      }
      if (b.current) {
        b.current.style.transform = `scale(${1.18 + smooth * 0.6})`
        b.current.style.opacity = String(smooth * 0.45)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])
  const ring = (ref: React.RefObject<HTMLSpanElement | null>, w: number) => (
    <span
      ref={ref}
      className="pointer-events-none absolute rounded-full"
      style={{ width: size, height: size, left: 0, top: 0, boxShadow: `0 0 0 ${w}px ${color}, 0 0 ${size / 2}px ${color}`, willChange: 'transform, opacity' }}
    />
  )
  return (
    <>
      {ring(b, 2)}
      {ring(a, 3)}
    </>
  )
}

/* ── The caption strip on the Cabinet Room ─────────────────────────────────── */

export function RoomCaption({ group }: { group: (g: string) => boolean }) {
  const s = useVoice()
  const [word, setWord] = useState(0)
  const c = s.current
  const words = c ? c.text.split(/\s+/) : []
  useEffect(() => {
    if (!c) return
    let raf = 0
    const loop = () => {
      setWord(Math.floor(voice.progress() * words.length))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.key, c?.text])
  if (!s.group || !group(s.group) || (!c && !s.queue.length)) return null
  // A window of the line around the word being spoken.
  const from = Math.max(0, word - 14)
  const shown = words.slice(from, from + 26)
  return (
    <div className="absolute inset-x-3 bottom-3 z-20 rounded-2xl bg-black/70 px-4 py-3 text-white shadow-lg ring-1 ring-white/10 backdrop-blur-md">
      <div className="flex items-center gap-3">
        {c && <Avatar id={c.speaker} color={c.color} size={30} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2 text-[12px]">
            <span className="truncate font-[600]">{c ? c.name : 'Up next'}</span>
            {c?.title && <span className="truncate text-white/55">{c.title}</span>}
            <span className="ml-auto shrink-0 text-white/40 tnum">
              {Math.min(s.played + 1, s.total)}/{s.total}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[13.5px] leading-snug">
            {from > 0 && <span className="text-white/40">… </span>}
            {shown.map((w, i) => (
              <span key={i} className={from + i < word ? 'text-white' : 'text-white/45'}>
                {w}{' '}
              </span>
            ))}
            {s.loading && <span className="text-white/45">…</span>}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {s.queue.slice(0, 3).map((q) => (
            <span key={q.key} className="opacity-60" title={`Next: ${q.name}`}>
              <Avatar id={q.speaker} color={q.color} size={20} />
            </span>
          ))}
          <button onClick={voice.toggle} aria-label={s.paused ? 'Resume' : 'Pause'} className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
            {s.paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
          </button>
          <button onClick={voice.skip} aria-label="Skip" className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
            <SkipForward size={14} />
          </button>
          <button onClick={() => voice.stop()} aria-label="Stop" className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
            <Square size={12} fill="currentColor" />
          </button>
        </div>
      </div>
    </div>
  )
}
