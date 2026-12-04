/**
 * Order Studio: say what the order should do → precedents from the Federal Register →
 * a drafted order on paper → the gauntlet (Counsel, OMB, the agencies, Comms, a red team)
 * → apply the fixes (redline) → sign. Every order is kept.
 */
import { ArrowUpRight, FilePlus2, GitCompare, Loader2, Megaphone, PenLine, Printer, Sparkles, Trash2, Wand2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { GauntletCard } from '../components/orders/Gauntlet'
import { OrderPage, SIGNATURE_PATHS } from '../components/orders/OrderPage'
import {
  allFixes,
  diffStats,
  diffWords,
  lastDraft,
  longDate,
  parseOrder,
  type Precedent,
  type ReviewState,
  type Reviewer,
  type SavedOrder,
} from '../components/orders/model'
import { Card, Pill, cx } from '../components/ui'
import { getJSON, go, send, stream, when } from '../lib/api'

type Stage = 'intent' | 'drafting' | 'drafted' | 'reviewing' | 'reviewed' | 'revising' | 'signed'

type Work = {
  id?: string
  intent: string
  text: string
  versions: string[]
  precedents: Precedent[]
  query?: string
  reviewers: Reviewer[]
  reviews: Record<string, ReviewState>
  stage: Stage
  signedAt: number | null
  error?: string
}

const EMPTY: Work = { intent: '', text: '', versions: [], precedents: [], reviewers: [], reviews: {}, stage: 'intent', signedAt: null }
// Kept for the visit so switching tabs never loses a draft in progress.
let kept: Work = EMPTY

export function OrderStudio({ active }: { active: boolean }) {
  const [w, setW] = useState<Work>(kept)
  const [intent, setIntent] = useState('')
  const [examples, setExamples] = useState<{ label: string; source: string; intent: string }[]>([])
  const [saved, setSaved] = useState<SavedOrder[]>([])
  const [highlight, setHighlight] = useState<number | null>(null)
  const [redline, setRedline] = useState(false)
  const [justSigned, setJustSigned] = useState(false)
  const abort = useRef<AbortController | null>(null)

  const set = (fn: (p: Work) => Work) =>
    setW((p) => {
      kept = fn(p)
      return kept
    })

  const refresh = () => getJSON<{ orders: SavedOrder[] }>('/api/orders').then((r) => setSaved(r.orders)).catch(() => {})
  useEffect(() => {
    if (!active) return
    refresh()
    if (!examples.length) getJSON<{ examples: typeof examples }>('/api/orders/examples').then((r) => setExamples(r.examples)).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const persist = async (p: Work, signedAt?: number | null) => {
    const order = parseOrder(p.text)
    try {
      const r = await send<{ order: SavedOrder }>('/api/orders', 'POST', {
        id: p.id ?? null,
        title: order.title || 'Untitled order',
        intent: p.intent,
        text: lastDraft(p.text),
        versions: p.versions.slice(-12),
        gauntlet: Object.fromEntries(Object.entries(p.reviews).filter(([, v]) => v.status === 'done').map(([k, v]) => [k, v.data])),
        precedents: p.precedents,
        signed_at: signedAt ?? p.signedAt,
      })
      set((x) => ({ ...x, id: r.order.id }))
      refresh()
    } catch {
      /* the draft stays on screen even if the record is unavailable */
    }
  }

  const runText = async (path: string, body: unknown, next: Stage, base: Work) => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    let text = ''
    let final: Work = base
    try {
      await stream(
        path,
        body,
        (e) => {
          if (e.type === 'precedents') set((p) => ({ ...p, precedents: e.items ?? [], query: e.query }))
          if (e.type === 'draft_delta') {
            text += e.text
            set((p) => ({ ...p, text }))
          }
          if (e.type === 'draft_done')
            set((p) => {
              final = { ...p, text: e.text, versions: [...p.versions, e.text], stage: next, error: undefined }
              return final
            })
          if (e.type === 'error') set((p) => ({ ...p, error: e.error }))
        },
        ctrl.signal,
      )
      if (final.stage === next) persist(final)
      else set((p) => ({ ...p, stage: p.versions.length ? 'reviewed' : 'intent' }))
    } catch (err: any) {
      if (err?.name !== 'AbortError') set((p) => ({ ...p, error: String(err?.message ?? err), stage: p.versions.length ? 'drafted' : 'intent' }))
    }
  }

  const draft = (text: string) => {
    if (text.trim().length < 8) return
    setRedline(false)
    setJustSigned(false)
    const base: Work = { ...EMPTY, intent: text.trim(), stage: 'drafting' }
    set(() => base)
    runText('/api/orders/draft', { intent: text.trim() }, 'drafted', base)
  }

  const review = async () => {
    const text = lastDraft(w.text)
    set((p) => ({ ...p, stage: 'reviewing', reviews: {}, error: undefined }))
    setHighlight(null)
    let reviewers: Reviewer[] = []
    try {
      await stream('/api/orders/gauntlet', { text, intent: w.intent }, (e) => {
        if (e.type === 'session') {
          reviewers = e.reviewers
          set((p) => ({ ...p, reviewers, reviews: Object.fromEntries(reviewers.map((r) => [r.id, { status: 'working' }])) }))
        }
        if (e.type === 'reviewer') set((p) => ({ ...p, reviews: { ...p.reviews, [e.id]: { status: 'done', data: e.data } } }))
        if (e.type === 'reviewer_error') set((p) => ({ ...p, reviews: { ...p.reviews, [e.id]: { status: 'error', error: e.error } } }))
      })
      set((p) => {
        const next = { ...p, stage: 'reviewed' as Stage }
        persist(next)
        return next
      })
    } catch (err: any) {
      set((p) => ({ ...p, stage: 'drafted', error: String(err?.message ?? err) }))
    }
  }

  const applyFixes = () => {
    const findings = allFixes(w.reviews, w.reviewers)
    const base: Work = { ...w, stage: 'revising' }
    set(() => base)
    setRedline(true)
    runText('/api/orders/revise', { text: lastDraft(w.text), intent: w.intent, findings }, 'drafted', base)
  }

  const sign = async () => {
    const at = Date.now() / 1000
    setJustSigned(true)
    setRedline(false)
    set((p) => {
      const next = { ...p, stage: 'signed' as Stage, signedAt: at }
      persist(next, at)
      return next
    })
  }

  const announce = () => {
    const title = parseOrder(w.text).title
    sessionStorage.setItem('resolute:office-run', JSON.stringify({ office: 'comms', tool: 'post', input: `Announce the executive order: ${title}` }))
    go('office/comms')
  }

  const open = async (id: string) => {
    try {
      const r = await getJSON<{ order: SavedOrder & { text: string; versions: string[] } }>(`/api/orders/${id}`)
      const o = r.order
      const reviewers: Reviewer[] = []
      set(() => ({
        id: o.id,
        intent: o.intent,
        text: o.text,
        versions: o.versions?.length ? o.versions : [o.text],
        precedents: o.precedents ?? [],
        reviewers,
        reviews: Object.fromEntries(Object.entries(o.gauntlet ?? {}).map(([k, v]) => [k, { status: 'done', data: v }])),
        stage: o.signed_at ? 'signed' : Object.keys(o.gauntlet ?? {}).length ? 'reviewed' : 'drafted',
        signedAt: o.signed_at,
      }))
      setJustSigned(false)
      setRedline(false)
      // The reviewers' faces come with a fresh session; rebuild them for a reopened order.
      if (Object.keys(o.gauntlet ?? {}).length) set((p) => ({ ...p, reviewers: DEFAULT_REVIEWERS }))
    } catch {
      /* stays on the list */
    }
  }

  const remove = async (id: string) => {
    await send(`/api/orders/${id}`, 'DELETE').catch(() => {})
    if (w.id === id) set(() => EMPTY)
    refresh()
  }

  const busy = w.stage === 'drafting' || w.stage === 'reviewing' || w.stage === 'revising'
  const fixes = allFixes(w.reviews, w.reviewers)
  const prev = w.versions.length > 1 ? w.versions[w.versions.length - 2] : null
  const stats = prev && redline ? diffStats(diffWords(prev, w.text)) : null

  /* ── Intent ─────────────────────────────────────────────────────────────── */
  if (w.stage === 'intent') {
    return (
      <div className="mx-auto max-w-[880px] pb-10">
        <Card className="overflow-hidden">
          <div className="bg-[#0b1120] px-7 py-7 text-white">
            <div className="flex items-center gap-2 text-[12px] font-[500] text-white/55">
              <PenLine size={13} /> Order Studio
            </div>
            <h2 className="mt-1 text-[26px] font-[560] tracking-[-0.03em]">What should the order do?</h2>
          </div>
          <div className="p-5">
            <textarea
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) draft(intent)
              }}
              rows={3}
              placeholder="e.g. Protect military bases and power plants from unauthorized drones"
              className="block w-full resize-none rounded-2xl bg-soft px-4 py-3 text-[15px] outline-none placeholder:text-ink-3 focus:ring-1 focus:ring-[#cfd3f3]"
            />
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {examples.map((x) => (
                <button key={x.label} onClick={() => setIntent(x.intent)} title={x.intent} className="flex h-7 items-center gap-1.5 rounded-full bg-soft px-3 text-[12px] text-ink-2 hover:text-ink">
                  <span className="text-[10px] font-[600] tracking-wide text-accent">{x.source}</span> {x.label}
                </button>
              ))}
              <span className="flex-1" />
              <button
                onClick={() => draft(intent)}
                disabled={intent.trim().length < 8}
                className="flex h-10 items-center gap-1.5 rounded-full bg-ink px-5 text-[13.5px] font-[500] text-white disabled:opacity-25"
              >
                <Sparkles size={14} /> Draft order
              </button>
            </div>
            {w.error && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[12.5px] text-bad">{w.error}</p>}
          </div>
        </Card>
        <OrdersList saved={saved} onOpen={open} onRemove={remove} />
      </div>
    )
  }

  /* ── The desk ───────────────────────────────────────────────────────────── */
  const steps: { key: string; label: string; on: boolean; done: boolean }[] = [
    { key: 'p', label: 'Precedents', on: w.stage === 'drafting' && !w.precedents.length, done: w.precedents.length > 0 },
    { key: 'd', label: 'Draft', on: w.stage === 'drafting' || w.stage === 'revising', done: w.versions.length > 0 },
    { key: 'g', label: 'Gauntlet', on: w.stage === 'reviewing', done: Object.values(w.reviews).some((r) => r.status === 'done') },
    { key: 'r', label: 'Revise', on: w.stage === 'revising', done: w.versions.length > 1 },
    { key: 's', label: 'Signed', on: false, done: w.stage === 'signed' },
  ]

  return (
    <div className="grid gap-5 pb-10 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button onClick={() => { abort.current?.abort(); set(() => EMPTY); setIntent('') }} className="flex h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-[12.5px] text-ink-2 ring-1 ring-line hover:text-ink">
            <FilePlus2 size={13} /> New order
          </button>
          <div className="flex flex-wrap gap-1">
            {steps.map((s) => (
              <Pill key={s.key} tone={s.on ? 'accent' : s.done ? 'good' : 'neutral'} className={cx(!s.on && !s.done && 'opacity-50')}>
                {s.on ? <Loader2 size={11} className="animate-spin" /> : null}
                {s.label}
              </Pill>
            ))}
          </div>
          <span className="flex-1" />
          {w.versions.length > 1 && (
            <button onClick={() => setRedline((r) => !r)} className={cx('flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] ring-1', redline ? 'bg-accent-soft text-accent ring-[#cfd3f3]' : 'bg-panel text-ink-2 ring-line')}>
              <GitCompare size={13} /> Redline v{w.versions.length - 1}→v{w.versions.length}
              {stats && <span className="tnum text-ink-3">+{stats.added} −{stats.removed}</span>}
            </button>
          )}
          {w.stage === 'signed' && (
            <>
              <button onClick={() => printOrder(w.text, w.signedAt)} className="flex h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-[12.5px] text-ink-2 ring-1 ring-line hover:text-ink">
                <Printer size={13} /> Print
              </button>
              <button onClick={announce} className="flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[12.5px] font-[500] text-white">
                <Megaphone size={13} /> Announce
              </button>
            </>
          )}
        </div>
        <div className="rounded-[22px] bg-[#ece8df] p-4 sm:p-8">
          <OrderPage
            text={w.text}
            streaming={w.stage === 'drafting' || w.stage === 'revising'}
            signedAt={w.signedAt}
            justSigned={justSigned}
            highlight={highlight}
            redlineFrom={redline && prev && w.stage !== 'revising' ? prev : null}
          />
        </div>
        {w.error && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[12.5px] text-bad">{w.error}</p>}
      </div>

      <aside className="min-w-0 space-y-3">
        <Card className="p-4">
          <div className="text-[11.5px] font-[500] text-ink-3">The President's intent</div>
          <p className="mt-1 text-[13.5px]">{w.intent}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(w.stage === 'drafted' || (w.stage === 'reviewed' && !fixes.length)) && w.stage !== ('signed' as Stage) && (
              <button onClick={review} disabled={busy} className="flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white disabled:opacity-30">
                <Sparkles size={13} /> Run the gauntlet
              </button>
            )}
            {w.stage === 'reviewed' && fixes.length > 0 && (
              <button onClick={applyFixes} className="flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white">
                <Wand2 size={13} /> Apply {fixes.length} fixes
              </button>
            )}
            {(w.stage === 'drafted' || w.stage === 'reviewed') && (
              <button onClick={sign} className="flex h-9 items-center gap-1.5 rounded-full bg-[#1c2b5e] px-4 text-[13px] font-[500] text-white hover:opacity-90">
                <PenLine size={13} /> Sign
              </button>
            )}
            {w.stage === 'signed' && <Pill tone="good">Signed {w.signedAt ? when(w.signedAt) : ''}</Pill>}
          </div>
        </Card>

        {w.reviewers.length > 0 &&
          w.reviewers.map((r) => <GauntletCard key={r.id} r={r} state={w.reviews[r.id]} onPick={(n) => setHighlight(n === highlight ? null : n)} />)}

        <Card className="p-4">
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] font-[560]">Precedents</span>
            <span className="text-[11px] text-ink-3">Federal Register</span>
          </div>
          {!w.precedents.length ? (
            <div className="mt-2 space-y-2">
              {w.stage === 'drafting' ? [70, 85, 60].map((x, i) => <div key={i} className="h-2.5 animate-pulse rounded-full bg-soft" style={{ width: `${x}%` }} />) : <p className="text-[12px] text-ink-3">None found.</p>}
            </div>
          ) : (
            <ul className="mt-2 space-y-1">
              {w.precedents.map((p) => (
                <li key={p.url}>
                  <a href={p.url} target="_blank" rel="noreferrer" className="group flex items-start gap-2 rounded-lg px-1.5 py-1.5 hover:bg-soft">
                    <span className="mt-[1px] shrink-0 rounded-md bg-soft px-1.5 py-0.5 text-[10.5px] font-[600] text-ink-2 tnum group-hover:bg-panel">EO {p.number ?? '—'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] leading-snug">{p.title}</span>
                      <span className="text-[11px] text-ink-3">{p.date?.slice(0, 4)} · {p.president}</span>
                    </span>
                    <ArrowUpRight size={12} className="mt-1 shrink-0 text-ink-3" />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <OrdersList saved={saved} onOpen={open} onRemove={remove} compact current={w.id} />
      </aside>
    </div>
  )
}

const DEFAULT_REVIEWERS: Reviewer[] = [
  { id: 'counsel', label: 'Legal durability', advisor: 'counsel', person: 'Margaret Hollis', title: 'White House Counsel', color: '#b45309' },
  { id: 'omb', label: 'Cost', advisor: 'omb', person: 'Laura Bennett', title: 'Director, OMB', color: '#475569' },
  { id: 'agencies', label: 'Execution', advisor: 'cos', person: 'Daniel Whitaker', title: 'Chief of Staff', color: '#111827' },
  { id: 'comms', label: 'Public reaction', advisor: 'comms', person: 'Jordan Hayes', title: 'Communications Director', color: '#9333ea' },
  { id: 'redteam', label: 'Red team', advisor: 'dni', person: 'Adam Kessler', title: 'Director of National Intelligence', color: '#7c3aed' },
]

function OrdersList({ saved, onOpen, onRemove, compact, current }: { saved: SavedOrder[]; onOpen: (id: string) => void; onRemove: (id: string) => void; compact?: boolean; current?: string }) {
  if (!saved.length) return null
  return (
    <Card className={cx('p-4', !compact && 'mt-5')}>
      <div className="mb-2 text-[13px] font-[560]">Orders</div>
      <ul className="space-y-0.5">
        {saved.slice(0, compact ? 6 : 20).map((o) => (
          <li key={o.id} className={cx('group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-soft', current === o.id && 'bg-soft')}>
            <button onClick={() => onOpen(o.id)} className="min-w-0 flex-1 text-left">
              <span className="block truncate text-[13px] font-[520]">{o.title}</span>
              <span className="text-[11px] text-ink-3">{when(o.updated_at)} · v{typeof o.versions === 'number' ? o.versions : 1}</span>
            </button>
            <Pill tone={o.signed_at ? 'good' : 'neutral'}>{o.signed_at ? 'Signed' : 'Draft'}</Pill>
            <button onClick={() => onRemove(o.id)} aria-label="Discard" className="flex h-7 w-7 items-center justify-center rounded-full text-ink-3 opacity-0 hover:text-bad group-hover:opacity-100">
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/* ── Print: a standalone page with the same layout ─────────────────────────── */

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

function printOrder(text: string, signedAt: number | null) {
  const o = parseOrder(text)
  const date = longDate(signedAt ? signedAt * 1000 : Date.now())
  const body = o.sections
    .map((s) =>
      s.blocks
        .map((b, i) => {
          const head = i === 0 && b.level === 0 ? `<b>${s.num === 1 ? 'Section' : 'Sec.'} ${s.num}.</b> <i>${esc(s.heading)}.</i> ` : ''
          return `<p style="margin:${i ? '4px' : '14px'} 0 0;padding-left:${b.level * 1.6}em;${b.level ? '' : 'text-indent:2em'}">${head}${esc(b.text)}</p>`
        })
        .join('') || `<p style="margin:14px 0 0;text-indent:2em"><b>Sec. ${s.num}.</b> <i>${esc(s.heading)}.</i></p>`,
    )
    .join('')
  const sig = signedAt
    ? `<svg width="240" height="72" viewBox="0 0 310 92">${SIGNATURE_PATHS.map((d, i) => `<path d="${d}" fill="none" stroke="#1c2b5e" stroke-width="${i ? 2 : 2.6}" stroke-linecap="round"/>`).join('')}</svg>`
    : '<div style="width:240px;height:60px;border-bottom:1px dashed #999"></div>'
  const win = window.open('', '_blank', 'width=900,height=1100')
  if (!win) return
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(o.title)}</title><style>
  @page{margin:22mm 22mm} body{font:12pt/1.65 'Iowan Old Style',Palatino,Georgia,serif;color:#1d1d1f;text-align:justify}
  h1{font-size:17pt;text-align:center;margin:10px 0 18px} .hd{text-align:center;font:600 9pt Inter,sans-serif;letter-spacing:.3em;color:#1d2b4f}
  .meta{text-align:center;font-style:italic;color:#555;margin-top:12px} .foot{display:flex;justify-content:space-between;align-items:flex-end;margin-top:40px}
  </style></head><body><div class="hd">THE WHITE HOUSE</div><div class="meta">Executive Order (draft) No. — of ${date}</div><h1>${esc(o.title)}</h1>
  <p style="text-indent:2em">${esc(o.preamble)}</p>${body}
  <div class="foot"><div><b>THE WHITE HOUSE,</b><br><i>${date}.</i></div><div style="text-align:center">${sig}<div style="font:9pt Inter,sans-serif;letter-spacing:.18em;color:#666">THE PRESIDENT</div></div></div>
  </body></html>`)
  win.document.close()
  setTimeout(() => win.print(), 350)
}
