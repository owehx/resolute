/**
 * The reasoning engine, at a glance: which model is thinking, how it is signed in,
 * whether its last call worked — and a button to prove it answers right now.
 */
import { ChevronDown, Loader2, Zap } from 'lucide-react'
import { useState } from 'react'
import { ENGINE_LABEL, modelLabel, send, type Health } from '../lib/api'
import { cx } from './ui'

const ALIAS: Record<string, string> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' }
const tierLabel = (t: string) => t.replace(/^(\w+)/, (m) => ALIAS[m] ?? m)

export function EnginePanel({ health, onHealth }: { health: Health | null; onHealth: (h: Health) => void }) {
  const [open, setOpen] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const e = health?.engine
  const status: 'ok' | 'warn' | 'bad' | 'idle' = !e
    ? 'idle'
    : e.benched
      ? 'warn'
      : e.last_error && (!e.last_ok || e.last_ok < Date.now() / 1000 - 600)
        ? 'bad'
        : e.last_ok
          ? 'ok'
          : 'idle'
  const dot = { ok: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-[#b9b9be]' }[status]
  const seen = e?.models_seen?.length ? e.models_seen.map(modelLabel).join(' · ') : null
  const name = e ? (ENGINE_LABEL[e.engine] ?? e.engine) : 'Connecting…'
  const headline =
    e?.engine === 'claude-local' ? `Claude · ${seen ?? tierLabel(e.tiers?.standard?.split(' ')[0] ?? e.model)}` : name

  const test = async () => {
    setTesting(true)
    setResult(null)
    try {
      const r = await send<{ ok: boolean; seconds: number; error?: string; provider: string; engine: Health['engine'] }>(
        '/api/engine/test',
        'POST',
      )
      setResult({
        ok: r.ok,
        text: r.ok ? `Answered in ${r.seconds}s via ${ENGINE_LABEL[r.provider] ?? r.provider}` : (r.error ?? 'No answer'),
      })
      if (health) onHealth({ ...health, engine: r.engine, provider: r.provider })
    } catch (err: any) {
      setResult({ ok: false, text: String(err?.message ?? err) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="mt-3 rounded-2xl bg-[#e7e7e9] px-3.5 py-3">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 text-left">
        <span className={cx('h-2 w-2 shrink-0 rounded-full', dot, status === 'ok' && 'shadow-[0_0_0_3px_rgba(22,163,74,.15)]')} />
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] font-[500]">Reasoning engine</span>
          <span className="block truncate text-[12px] text-ink-2">{headline}</span>
        </span>
        <ChevronDown size={14} strokeWidth={1.75} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} />
      </button>

      {open && e && (
        <div className="mt-2.5 space-y-1 text-[11.5px] text-ink-2">
          {e.auth && (
            <Row k="Signed in" v={e.auth === 'token' ? 'OAuth token (.env)' : 'Claude CLI login'} />
          )}
          {e.tiers && (
            <>
              <Row k="Routing" v={tierLabel(e.tiers.fast)} />
              <Row k="Advisors" v={tierLabel(e.tiers.standard)} />
              <Row k="Memo & brief" v={tierLabel(e.tiers.deep)} />
            </>
          )}
          {e.calls != null && <Row k="Calls this run" v={String(e.calls)} />}
          {e.fallback && <Row k="Fallback" v={ENGINE_LABEL[e.fallback] ?? e.fallback} />}
          {e.benched && (
            <p className="rounded-lg bg-warn-soft px-2 py-1 text-warn">
              {ENGINE_LABEL[e.benched.engine] ?? e.benched.engine} is benched for ~{e.benched.minutes} min: {e.benched.reason}
            </p>
          )}
          {e.last_error && status === 'bad' && (
            <p className="line-clamp-3 rounded-lg bg-bad-soft px-2 py-1 text-bad">{e.last_error}</p>
          )}
        </div>
      )}

      <div className="mt-2 flex items-center gap-2">
        <button
          onClick={test}
          disabled={testing || !e}
          className="flex h-7 items-center gap-1 rounded-full bg-panel px-2.5 text-[11.5px] font-[500] text-ink-2 ring-1 ring-line hover:text-ink disabled:opacity-50"
        >
          {testing ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} strokeWidth={2} />}
          {testing ? 'Testing' : 'Test'}
        </button>
        {result ? (
          <span className={cx('min-w-0 truncate text-[11.5px]', result.ok ? 'text-good' : 'text-bad')} title={result.text}>
            {result.text}
          </span>
        ) : (
          <span className="truncate text-[11.5px] text-ink-3">
            {e?.fallback ? `${name} first, ${ENGINE_LABEL[e.fallback] ?? e.fallback} if out` : ''}
          </span>
        )}
      </div>
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-ink-3">{k}</span>
      <span className="truncate text-right">{v}</span>
    </div>
  )
}
