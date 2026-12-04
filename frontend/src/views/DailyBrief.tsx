import { Headphones, RotateCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { voice, useVoice } from '../components/audio/engine'
import { readAloud } from '../components/audio/room'
import { MemoActions } from '../components/MemoActions'
import { Avatar, Card, Pill, cx } from '../components/ui'
import { ENGINE_LABEL, getJSON, go, stream, when } from '../lib/api'
import { handle } from '../lib/commands'

type State = {
  status: 'loading' | 'idle' | 'writing' | 'done' | 'error'
  text: string
  error?: string
  engine?: string
  writtenAt?: number
  cached?: boolean
}

// The brief is kept for the visit so switching tabs doesn't throw it away; the server
// keeps one per day, so a reload (or the class demo) opens it instantly.
let kept: State = { status: 'loading', text: '' }

export function DailyBrief({ active, onRecordChanged }: { active?: boolean; onRecordChanged?: () => void }) {
  const [s, setS] = useState<State>(kept)
  const abort = useRef<AbortController | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const set = (fn: (p: State) => State) =>
    setS((p) => {
      kept = fn(p)
      return kept
    })

  useEffect(() => {
    if (!active || kept.status !== 'loading') return
    getJSON<{ brief: { text: string; created_at: number; engine: string } | null }>('/api/brief/today')
      .then((r) =>
        set(() =>
          r.brief
            ? { status: 'done', text: r.brief.text, writtenAt: r.brief.created_at, engine: r.brief.engine, cached: true }
            : { status: 'idle', text: '' },
        ),
      )
      .catch(() => set(() => ({ status: 'idle', text: '' })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const write = async (fresh: boolean) => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    set(() => ({ status: 'writing', text: '' }))
    try {
      await stream(
        '/api/brief',
        { fresh },
        (e) => {
          if (e.type === 'session') set((p) => ({ ...p, engine: e.provider, writtenAt: e.created_at, cached: e.cached }))
          if (e.type === 'delta') set((p) => ({ ...p, text: p.text + e.text }))
          if (e.type === 'error') set((p) => ({ ...p, status: 'error', error: e.error }))
          if (e.type === 'done') set((p) => ({ ...p, status: p.status === 'error' ? 'error' : 'done', writtenAt: e.created_at }))
        },
        ctrl.signal,
      )
      onRecordChanged?.()
    } catch (err: any) {
      if (err?.name !== 'AbortError') set((p) => ({ ...p, status: 'error', error: String(err?.message ?? err) }))
    }
  }

  /* ── Voice / command bus ── */
  const latest = useRef({ write })
  latest.current = { write }
  useEffect(
    () =>
      handle('write_daily_brief', async () => {
        if (!window.location.hash.startsWith('#brief')) go('brief')
        if (kept.status === 'loading') {
          // The view is still asking the server whether today's brief exists.
          const r = await getJSON<{ brief: { text: string; created_at: number; engine: string } | null }>('/api/brief/today').catch(() => null)
          if (r?.brief) {
            set(() => ({ status: 'done', text: r.brief!.text, writtenAt: r.brief!.created_at, engine: r.brief!.engine, cached: true }))
          } else {
            set(() => ({ status: 'idle', text: '' }))
          }
        }
        if (kept.status === 'done' && kept.text)
          return { ok: true, message: "Today's brief is on screen.", data: { excerpt: kept.text.slice(0, 800) } }
        if (kept.status === 'writing') return { ok: true, message: "Today's brief is being written now." }
        latest.current.write(false)
        return { ok: true, message: "Writing today's brief from the live feeds — about thirty seconds." }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // Leaving the brief silences it.
  useEffect(() => {
    if (!active) voice.stop('pdb')
  }, [active])
  const audio = useVoice()
  const playing = audio.group === 'pdb' && (audio.playing || audio.queue.length > 0)

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const busy = s.status === 'writing' || s.status === 'loading'

  return (
    <div className="mx-auto max-w-[860px] pb-8">
      <Card className="overflow-hidden">
        <div className="flex h-[200px] items-end gap-5 bg-[#1b1d22] px-8 pb-6">
          <Avatar id="president" color="#c8102e" size={120} />
          <div className="pb-2 text-white">
            <div className="text-[12.5px] text-white/60">For the President</div>
            <div className="text-[26px] font-[540] tracking-[-0.02em]">The Daily Brief</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-8 pt-7">
          <div className="flex items-center gap-3">
            <Avatar id="cos" color="#1b1b1b" size={40} />
            <div>
              <div className="text-[13.5px] font-[520]">Written by Daniel Whitaker, Chief of Staff</div>
              <div className="text-[12.5px] text-ink-3">
                {today} · from live federal data
                {s.writtenAt && s.status === 'done' && ` · written ${when(s.writtenAt).replace(/^Today, /, '')}`}
                {s.engine && s.status === 'done' && ` · ${ENGINE_LABEL[s.engine] ?? s.engine}`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Pill tone="accent">For the President</Pill>
            {s.status === 'done' && s.text && (
              <button
                onClick={() => (playing ? voice.stop('pdb') : readAloud(s.text, 'pdb'))}
                className={cx(
                  'flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-[500]',
                  playing ? 'bg-accent text-white' : 'bg-ink text-white hover:opacity-90',
                )}
              >
                <Headphones size={13} strokeWidth={1.75} /> {playing ? 'Stop briefing' : 'Play briefing'}
              </button>
            )}
            {(s.status === 'done' || s.status === 'error') && (
              <button
                onClick={() => write(true)}
                className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-ink-2 hover:bg-soft disabled:opacity-40"
                title="Rewrite from the feeds as they are right now"
              >
                <RotateCw size={13} strokeWidth={1.75} /> Rewrite
              </button>
            )}
          </div>
        </div>
        {s.status === 'done' && s.text && (
          <MemoActions
            id="pdb"
            markdown={s.text}
            filename={`daily-brief-${new Date().toISOString().slice(0, 10)}.md`}
            contentRef={body}
            printTitle="The President's Daily Brief"
            printMeta={`${today} · Daniel Whitaker, Chief of Staff · from live federal data`}
            className="px-6 pt-3"
          />
        )}

        <div className="px-8 pt-6 pb-10">
          {s.status === 'loading' ? (
            <div className="space-y-2.5 py-6">
              {[70, 92, 84, 60, 88].map((w, i) => (
                <div key={i} className="h-3 animate-pulse rounded-full bg-soft" style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : s.status === 'idle' ? (
            <div className="flex flex-col items-center py-10 text-center">
              <h1 className="text-[28px] font-[540] tracking-[-0.03em]">The President's Daily Brief</h1>
              <p className="mt-2 max-w-[460px] text-[14px] text-ink-2">
                Every feed, one page.
              </p>
              <button
                onClick={() => write(false)}
                disabled={busy}
                className="mt-7 h-11 rounded-full bg-ink px-6 text-[14px] font-[500] text-white transition-opacity hover:opacity-90"
              >
                Write today's brief
              </button>
            </div>
          ) : (
            <div ref={body} className={cx('prose-memo', s.status === 'writing' && 'caret')}>
              {s.text ? <Markdown remarkPlugins={[remarkGfm]}>{s.text}</Markdown> : <p className="text-ink-3">Reading the feeds…</p>}
            </div>
          )}
          {s.error && <p className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{s.error}</p>}
        </div>
      </Card>
    </div>
  )
}
