/**
 * What the President can do with a finished memo or brief: listen to it, copy it,
 * save it as Markdown, or print it (and so save it as a PDF).
 */
import { Check, Copy, Download, Pause, Play, Printer, Square, Volume2 } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { voice as engine, useVoice } from './audio/engine'
import { useSpeech } from '../lib/voice'
import { cx } from './ui'

const PRINT_CSS = `
  @page { margin: 22mm 20mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.55 "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif; color: #1b1b1b; margin: 0; }
  header { border-bottom: 2px solid #1b1b1b; padding-bottom: 10px; margin-bottom: 18px; }
  header .seal { font-size: 9pt; letter-spacing: .14em; text-transform: uppercase; color: #5c5c5e; }
  header h1 { font-size: 17pt; margin: 4px 0 2px; letter-spacing: -.01em; }
  header .meta { font-size: 9.5pt; color: #5c5c5e; }
  .q { background: #f5f5f6; border-left: 3px solid #5e6ad2; padding: 8px 12px; margin: 0 0 16px; font-size: 10.5pt; }
  h2 { font-size: 14pt; margin: 18px 0 6px; }
  h3 { font-size: 11.5pt; margin: 16px 0 4px; }
  table { border-collapse: collapse; width: 100%; font-size: 9.5pt; margin: 8px 0; }
  th, td { border: 1px solid #d9d9dc; padding: 5px 7px; vertical-align: top; text-align: left; }
  th { background: #f5f5f6; }
  ul, ol { padding-left: 20px; }
  .decision { margin-top: 18px; border: 1.5px solid #16a34a; border-radius: 6px; padding: 8px 12px; }
  footer { margin-top: 26px; font-size: 8.5pt; color: #8b8b8f; border-top: 1px solid #ebebed; padding-top: 6px; }
`

function escape(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

export function printDocument(opts: {
  title: string
  meta: string
  html: string
  question?: string
  decision?: string
}) {
  const w = window.open('', '_blank', 'width=900,height=1000')
  if (!w) return
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escape(opts.title)}</title>
    <style>${PRINT_CSS}</style></head><body>
    <header><div class="seal">The White House · Resolute</div><h1>${escape(opts.title)}</h1>
    <div class="meta">${escape(opts.meta)}</div></header>
    ${opts.question ? `<div class="q"><b>The question.</b> ${escape(opts.question)}</div>` : ''}
    ${opts.html}
    ${opts.decision ? `<div class="decision"><b>The President's decision.</b> ${escape(opts.decision)}</div>` : ''}
    <footer>Prepared by an AI advisory council (COSC 490, Morgan State University). Fictional officials; live public data.</footer>
    </body></html>`)
  w.document.close()
  w.focus()
  setTimeout(() => w.print(), 350)
}

export function MemoActions({
  id,
  markdown,
  filename,
  contentRef,
  printTitle,
  printMeta,
  question,
  decision,
  className,
}: {
  id: string
  markdown: string
  filename: string
  contentRef: RefObject<HTMLElement | null>
  printTitle: string
  printMeta: string
  question?: string
  decision?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const voice = useSpeech(id)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard blocked: nothing to do */
    }
  }

  const download = () => {
    const head = question ? `> **The question:** ${question}\n\n` : ''
    const tail = decision ? `\n\n---\n**The President's decision:** ${decision}\n` : ''
    const blob = new Blob([head + markdown + tail], { type: 'text/markdown' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const print = () =>
    printDocument({
      title: printTitle,
      meta: printMeta,
      html: contentRef.current?.innerHTML ?? '',
      question,
      decision,
    })

  const btn = 'flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] text-ink-2 transition-colors hover:bg-soft hover:text-ink'
  return (
    <div className={cx('flex flex-wrap items-center gap-0.5', className)}>
      {voice.supported && (
        <button
          onClick={() => (voice.speaking ? voice.stop() : voice.speak(markdown))}
          className={cx(btn, voice.speaking && 'bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent')}
          title={voice.speaking ? 'Stop reading' : 'Read it to me'}
        >
          {voice.speaking ? <Square size={12} strokeWidth={2} fill="currentColor" /> : <Volume2 size={14} strokeWidth={1.75} />}
          {voice.speaking ? 'Stop' : 'Listen'}
        </button>
      )}
      {voice.speaking && <MiniPlayer />}
      <button onClick={copy} className={btn} title="Copy as Markdown">
        {copied ? <Check size={14} strokeWidth={2} className="text-good" /> : <Copy size={14} strokeWidth={1.75} />}
        {copied ? 'Copied' : 'Copy'}
      </button>
      <button onClick={download} className={btn} title="Save as Markdown">
        <Download size={14} strokeWidth={1.75} /> .md
      </button>
      <button onClick={print} className={btn} title="Print or save as PDF">
        <Printer size={14} strokeWidth={1.75} /> Print
      </button>
    </div>
  )
}

/** Progress, pause and speed for whatever is being read aloud. */
export function MiniPlayer() {
  const s = useVoice()
  const bar = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0
    const loop = () => {
      const st = engine.get()
      const done = st.total ? (st.played + engine.progress()) / st.total : 0
      if (bar.current) bar.current.style.width = `${Math.min(100, done * 100)}%`
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <span className="mr-1 flex items-center gap-1.5 rounded-full bg-accent-soft px-1.5 py-1">
      <button onClick={engine.toggle} aria-label={s.paused ? 'Resume' : 'Pause'} className="flex h-6 w-6 items-center justify-center rounded-full text-accent hover:bg-white/60">
        {s.paused ? <Play size={12} fill="currentColor" /> : <Pause size={12} fill="currentColor" />}
      </button>
      <span className="relative h-1 w-20 overflow-hidden rounded-full bg-white/70">
        <span ref={bar} className="absolute inset-y-0 left-0 rounded-full bg-accent" />
      </span>
      <button onClick={engine.cycleRate} className="h-6 rounded-full px-1.5 text-[11.5px] font-[600] text-accent tnum hover:bg-white/60" title="Speed">
        {s.rate}x
      </button>
    </span>
  )
}
