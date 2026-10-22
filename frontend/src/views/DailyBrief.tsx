import { RotateCw } from 'lucide-react'
import { useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Avatar, Card, Pill, cx } from '../components/ui'
import { stream } from '../lib/api'

type State = { status: 'idle' | 'writing' | 'done' | 'error'; text: string; error?: string; model?: string }

// The brief is kept for the session so switching tabs doesn't throw it away.
let kept: State = { status: 'idle', text: '' }

export function DailyBrief(_: { active?: boolean }) {
  const [s, setS] = useState<State>(kept)
  const abort = useRef<AbortController | null>(null)
  const set = (fn: (p: State) => State) =>
    setS((p) => {
      kept = fn(p)
      return kept
    })

  const write = async () => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    set(() => ({ status: 'writing', text: '' }))
    try {
      await stream(
        '/api/brief',
        {},
        (e) => {
          if (e.type === 'session') set((p) => ({ ...p, model: e.model }))
          if (e.type === 'delta') set((p) => ({ ...p, text: p.text + e.text }))
          if (e.type === 'error') set((p) => ({ ...p, status: 'error', error: e.error }))
          if (e.type === 'done') set((p) => ({ ...p, status: p.status === 'error' ? 'error' : 'done' }))
        },
        ctrl.signal,
      )
    } catch (err: any) {
      if (err?.name !== 'AbortError') set((p) => ({ ...p, status: 'error', error: String(err?.message ?? err) }))
    }
  }

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

  return (
    <div className="mx-auto max-w-[860px]">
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
              <div className="text-[12.5px] text-ink-3">{today} · from live federal data</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Pill tone="accent">For the President</Pill>
            {s.status !== 'idle' && (
              <button
                onClick={write}
                disabled={s.status === 'writing'}
                className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] text-ink-2 hover:bg-soft disabled:opacity-40"
              >
                <RotateCw size={13} strokeWidth={1.75} /> Rewrite
              </button>
            )}
          </div>
        </div>

        <div className="px-8 pt-6 pb-10">
          {s.status === 'idle' ? (
            <div className="flex flex-col items-center py-10 text-center">
              <h1 className="text-[28px] font-[540] tracking-[-0.03em]">The President's Daily Brief</h1>
              <p className="mt-2 max-w-[460px] text-[14px] text-ink-2">
                Storms, wildfires, weather alerts, disasters, earthquakes, cyber threats, the debt, yields, jobs, prices,
                Congress, executive orders and eight news desks — read and written up as one page.
              </p>
              <button
                onClick={write}
                className="mt-7 h-11 rounded-full bg-ink px-6 text-[14px] font-[500] text-white transition-opacity hover:opacity-90"
              >
                Write today's brief
              </button>
            </div>
          ) : (
            <div className={cx('prose-memo', s.status === 'writing' && 'caret')}>
              {s.text ? <Markdown remarkPlugins={[remarkGfm]}>{s.text}</Markdown> : <p className="text-ink-3">Reading the feeds…</p>}
            </div>
          )}
          {s.error && <p className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{s.error}</p>}
        </div>
      </Card>
    </div>
  )
}
