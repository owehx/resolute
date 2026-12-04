import { Info } from 'lucide-react'
import { useEffect, useState } from 'react'
import { REPO_URL } from '../lib/demo'

/** The recorded-demo pill, and a short notice whenever something needs the live AI. */
export function DemoBadge({ className = '' }: { className?: string }) {
  return (
    <a
      href={REPO_URL}
      target="_blank"
      rel="noreferrer"
      title="This public build replays responses recorded from the real backend. Clone the repo to run it live."
      className={`inline-flex items-start gap-1.5 rounded-2xl bg-panel px-3 py-1.5 text-[11.5px] leading-snug text-ink-2 ring-1 ring-line transition-colors hover:text-ink ${className}`}
    >
      <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#d97706]" />
      <span>
        Recorded demo · run it live:{' '}
        <span className="font-[520] whitespace-nowrap">github.com/owehx/resolute</span>
      </span>
    </a>
  )
}

export function DemoNotice() {
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const on = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail)
      clearTimeout(t)
      t = setTimeout(() => setMsg(null), 6000)
    }
    window.addEventListener('resolute:demo-notice', on)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resolute:demo-notice', on)
    }
  }, [])
  if (!msg) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[100] flex justify-center px-4">
      <div className="pointer-events-auto flex max-w-[560px] items-start gap-3 rounded-2xl bg-[#111827] px-4 py-3 text-[13px] text-white shadow-lg">
        <Info size={16} className="mt-0.5 shrink-0" />
        <div className="leading-snug">
          <div className="font-[540]">{msg}</div>
          <div className="mt-0.5 text-white/70">
            This public build replays real recorded runs (try the suggested examples). To ask anything, run it on your
            machine:{' '}
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
              github.com/owehx/resolute
            </a>
          </div>
        </div>
        <button onClick={() => setMsg(null)} className="ml-1 text-white/60 hover:text-white" aria-label="Dismiss">
          ×
        </button>
      </div>
    </div>
  )
}
