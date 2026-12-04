import { ArrowUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { stream, type Advisor } from '../lib/api'
import { Avatar, Pill, cx } from './ui'

type Msg = { role: 'user' | 'advisor'; content: string }

// Conversations survive closing the panel for the rest of the visit.
const threads: Record<string, Msg[]> = {}

const OPENERS = [
  'What worries you most this week?',
  'What should I not say in public right now?',
  'Give me your one-page read on the situation.',
]

export function AdvisorChat({ advisor, onClose, inline }: { advisor: Advisor; onClose?: () => void; inline?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>(threads[advisor.id] ?? [])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMsgs(threads[advisor.id] ?? [])
  }, [advisor.id])

  useEffect(() => {
    threads[advisor.id] = msgs
    // Scroll the conversation box itself. scrollIntoView would also scroll the page,
    // which dragged every office down to its chat on open.
    if (box.current && msgs.length) box.current.scrollTop = box.current.scrollHeight
  }, [msgs, advisor.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose?.()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const send = async (text: string) => {
    if (!text.trim() || busy) return
    const history: Msg[] = [...msgs, { role: 'user', content: text.trim() }]
    setMsgs([...history, { role: 'advisor', content: '' }])
    setDraft('')
    setBusy(true)
    try {
      await stream(`/api/advisors/${advisor.id}/chat`, { messages: history }, (e) => {
        if (e.type === 'delta')
          setMsgs((m) => {
            const next = [...m]
            next[next.length - 1] = { role: 'advisor', content: next[next.length - 1].content + e.text }
            return next
          })
        if (e.type === 'error')
          setMsgs((m) => [...m.slice(0, -1), { role: 'advisor', content: `_${e.error}_` }])
      })
    } finally {
      setBusy(false)
    }
  }

  const shell = (body: React.ReactNode) =>
    inline ? (
      <section className="flex h-[560px] flex-col rounded-2xl bg-panel ring-1 ring-line">{body}</section>
    ) : (
      <div className="fixed inset-0 z-50 flex justify-end bg-black/10" onClick={onClose}>
        <aside
          onClick={(e) => e.stopPropagation()}
          className="m-2 flex w-full max-w-[460px] flex-col rounded-[22px] bg-panel ring-1 ring-line"
        >
          {body}
        </aside>
      </div>
    )

  return shell(
    <>
        <header className="flex items-center gap-3 px-5 pt-5 pb-3">
          <Avatar id={advisor.id} color={advisor.color} size={46} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14.5px] font-[540]">{advisor.name}</div>
            <div className="truncate text-[12.5px] text-ink-3">
              {advisor.person} · private line
            </div>
          </div>
          {onClose && (
            <button onClick={onClose} aria-label="Close" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-soft">
              <X size={16} strokeWidth={1.75} />
            </button>
          )}
        </header>

        <div ref={box} className="scroll-thin min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-3">
          {msgs.length === 0 && (
            <div className="pt-6">
              <p className="text-[13.5px] text-ink-2">{advisor.mandate}</p>
              <div className="mt-5 space-y-2">
                {OPENERS.map((o) => (
                  <button
                    key={o}
                    onClick={() => send(o)}
                    className="block w-full rounded-2xl bg-soft px-4 py-3 text-left text-[13.5px] hover:bg-[#ededef]"
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>
          )}
          {msgs.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="ml-auto max-w-[85%] rounded-[18px] rounded-br-md bg-ink px-3.5 py-2.5 text-[13.5px] text-white">
                {m.content}
              </div>
            ) : (
              <div key={i} className="flex gap-2.5">
                <Avatar id={advisor.id} color={advisor.color} size={28} />
                <div className={cx('prose-advisor min-w-0 flex-1 pt-0.5', busy && i === msgs.length - 1 && 'caret')}>
                  {m.content ? <Markdown remarkPlugins={[remarkGfm]}>{m.content}</Markdown> : <Pill>Thinking…</Pill>}
                </div>
              </div>
            ),
          )}
        </div>

        <div className="p-3">
          <div className="flex items-end gap-2 rounded-[22px] bg-soft p-1.5 pl-4">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send(draft)
                }
              }}
              rows={1}
              placeholder={`Ask the ${advisor.name.split(',')[0]}…`}
              className="max-h-32 min-h-9 flex-1 resize-none bg-transparent py-2 text-[14px] outline-none placeholder:text-ink-3"
            />
            <button
              onClick={() => send(draft)}
              disabled={!draft.trim() || busy}
              aria-label="Send"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-white disabled:opacity-25"
            >
              <ArrowUp size={16} strokeWidth={2} />
            </button>
          </div>
        </div>
    </>,
  )
}
