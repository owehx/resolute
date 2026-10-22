/**
 * The documents offices hand the President. Each kind has its own layout,
 * because a call sheet is not a cost score and neither is a chat bubble.
 */
import { ArrowDown, ArrowRight, ArrowUp, Check, Copy, Minus, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import { cx } from './ui'

type D = Record<string, any>

const arr = (x: any): any[] => (Array.isArray(x) ? x : [])

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-2 text-[12px] font-[500] text-ink-3">{children}</div>
}

function Bullets({ items, tone }: { items: any[]; tone?: 'good' | 'bad' | 'warn' }) {
  const dot = tone === 'good' ? 'bg-good' : tone === 'bad' ? 'bg-bad' : tone === 'warn' ? 'bg-warn' : 'bg-ink-3'
  return (
    <ul className="space-y-1.5">
      {items.map((t, i) => (
        <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug">
          <span className={cx('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', dot)} />
          <span>{String(t)}</span>
        </li>
      ))}
    </ul>
  )
}

/** Big type for short figures, calmer type when a model wrote a sentence instead. */
const fit = (text: any, big: string, mid: string, small: string) => {
  const n = String(text ?? '').length
  return n <= 28 ? big : n <= 70 ? mid : small
}

function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl bg-soft p-4', className)}>{children}</div>
}

function Gauge({ value, label, invert }: { value: number; label: string; invert?: boolean }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0))
  const bad = invert ? 100 - v : v
  const color = bad >= 66 ? 'var(--color-bad)' : bad >= 33 ? 'var(--color-warn)' : 'var(--color-good)'
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[12px] font-[500] text-ink-3">{label}</span>
        <span className="tnum text-[22px] font-[540]" style={{ color }}>
          {v}%
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#e8e8ea]">
        <div className="h-full rounded-full" style={{ width: `${v}%`, background: color }} />
      </div>
    </div>
  )
}

/* ── Call sheet (State) ───────────────────────────────────────────────────── */
function CallSheet({ d }: { d: D }) {
  return (
    <div className="space-y-4">
      <div>
        <div className="text-[12px] font-[500] text-ink-3">Call sheet</div>
        <div className="mt-0.5 text-[20px] font-[560] tracking-[-0.02em]">{d.counterpart}</div>
        <p className="mt-1 text-[14px] text-ink-2">{d.objective}</p>
      </div>
      <div className="rounded-2xl bg-ink p-4 text-white">
        <div className="text-[12px] text-white/60">Open with</div>
        <p className="mt-1 text-[15px] leading-snug">“{d.opener}”</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Panel>
          <Label>They will ask for</Label>
          <Bullets items={arr(d.their_asks)} />
        </Panel>
        <Panel>
          <Label>You ask for</Label>
          <Bullets items={arr(d.our_asks)} tone="good" />
        </Panel>
      </div>
      {arr(d.landmines).length > 0 && (
        <div className="rounded-2xl bg-bad-soft p-4">
          <Label>
            <span className="text-bad">Landmines — do not step on these</span>
          </Label>
          <Bullets items={arr(d.landmines)} tone="bad" />
        </div>
      )}
      {arr(d.if_they_push).length > 0 && (
        <div>
          <Label>If they push</Label>
          <div className="space-y-2">
            {arr(d.if_they_push).map((x, i) => (
              <div key={i} className="grid gap-2 md:grid-cols-2">
                <div className="rounded-2xl bg-soft px-4 py-3 text-[13.5px]">
                  <span className="text-ink-3">They say · </span>
                  {x.they_say}
                </div>
                <div className="rounded-2xl bg-accent-soft px-4 py-3 text-[13.5px]">
                  <span className="text-accent">You say · </span>
                  {x.you_say}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {d.close && (
        <p className="text-[13.5px]">
          <span className="font-[540]">Close: </span>
          {d.close}
        </p>
      )}
    </div>
  )
}

/* ── Escalation ladder (NSA, Defense) ─────────────────────────────────────── */
function Ladder({ d }: { d: D }) {
  const rungs = [...arr(d.rungs)].sort((a, b) => b.level - a.level)
  const rec = Number(d.recommended_level)
  const riskTone: Record<string, string> = { low: 'text-good', medium: 'text-warn', high: 'text-bad' }
  return (
    <div className="space-y-4">
      <div>
        <div className="text-[12px] font-[500] text-ink-3">Escalation ladder</div>
        <p className="mt-1 text-[15px] font-[500]">{d.situation}</p>
      </div>
      <div className="space-y-1.5">
        {rungs.map((r) => {
          const on = r.level === rec
          return (
            <div
              key={r.level}
              className={cx('flex gap-3 rounded-2xl px-4 py-3', on ? 'bg-ink text-white' : 'bg-soft')}
              style={{ marginLeft: `${(5 - r.level) * 14}px` }}
            >
              <span
                className={cx(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12.5px] font-[600]',
                  on ? 'bg-white text-ink' : 'bg-white text-ink-2',
                )}
              >
                {r.level}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-[520]">{r.action}</div>
                <div className={cx('mt-0.5 text-[12.5px]', on ? 'text-white/70' : 'text-ink-3')}>
                  Signal: {r.signal_sent}
                </div>
              </div>
              <div className="shrink-0 text-right text-[12px]">
                <div className={cx('font-[540] capitalize', on ? 'text-white' : riskTone[r.risk])}>{r.risk} risk</div>
                <div className={on ? 'text-white/60' : 'text-ink-3'}>{r.reversible ? 'Reversible' : 'One-way door'}</div>
              </div>
            </div>
          )
        })}
      </div>
      <Panel>
        <Label>Recommended: rung {rec}</Label>
        <p className="text-[13.5px]">{d.why}</p>
      </Panel>
      {arr(d.tripwires).length > 0 && (
        <div>
          <Label>Tripwires that move us up a rung</Label>
          <Bullets items={arr(d.tripwires)} tone="warn" />
        </div>
      )}
    </div>
  )
}

/* ── Legal ruling (Counsel) ───────────────────────────────────────────────── */
function Ruling({ d }: { d: D }) {
  const v = String(d.verdict ?? '').toUpperCase()
  const tone = v === 'NO' ? 'bad' : v === 'YES' ? 'good' : 'warn'
  const bg = { good: 'bg-good-soft text-good', bad: 'bg-bad-soft text-bad', warn: 'bg-warn-soft text-warn' }[tone]
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-4">
        <div className={cx('rounded-2xl px-5 py-3 text-center', bg)}>
          <div className="text-[11px] font-[500] opacity-80">Ruling</div>
          <div className="text-[26px] leading-tight font-[640] tracking-[-0.02em]">{v || '—'}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-ink-3">{d.question}</div>
          <p className="mt-1 text-[16px] leading-snug font-[520]">{d.headline}</p>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-[1fr_220px]">
        <div className="space-y-2">
          <Label>The authority</Label>
          {arr(d.authority).map((a, i) => (
            <div key={i} className="rounded-2xl bg-soft px-4 py-3">
              <div className="text-[13px] font-[540]">{a.source}</div>
              <div className="text-[13px] text-ink-2">{a.says}</div>
            </div>
          ))}
        </div>
        <Panel className="space-y-3">
          <Gauge value={d.litigation_risk} label="Litigation risk" />
          {arr(d.likely_challengers).length > 0 && (
            <div>
              <div className="text-[12px] font-[500] text-ink-3">Who sues</div>
              <div className="mt-1 text-[13px]">{arr(d.likely_challengers).join(' · ')}</div>
            </div>
          )}
        </Panel>
      </div>
      {arr(d.safer_path).length > 0 && (
        <div>
          <Label>The safer path</Label>
          <ol className="space-y-1.5">
            {arr(d.safer_path).map((s, i) => (
              <li key={i} className="flex gap-2.5 text-[13.5px]">
                <span className="tnum flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-[600] text-accent">
                  {i + 1}
                </span>
                {s}
              </li>
            ))}
          </ol>
        </div>
      )}
      {arr(d.precedent).length > 0 && <p className="text-[12.5px] text-ink-3">Precedent: {arr(d.precedent).join(' · ')}</p>}
    </div>
  )
}

/* ── Intelligence estimate (DNI, State) ───────────────────────────────────── */
function Estimate({ d }: { d: D }) {
  const conf: Record<string, string> = { high: 'bg-ink text-white', moderate: 'bg-[#dedee2] text-ink', low: 'bg-soft text-ink-2' }
  return (
    <div className="space-y-4">
      <div>
        <div className="text-[12px] font-[500] text-ink-3">Estimate · {d.subject}</div>
        <p className="mt-1 text-[16px] leading-snug font-[520]">{d.bottom_line}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Panel>
          <Label>Known</Label>
          <Bullets items={arr(d.known)} tone="good" />
        </Panel>
        <Panel className="md:col-span-2">
          <Label>Assessed</Label>
          <ul className="space-y-2">
            {arr(d.assessed).map((a, i) => (
              <li key={i} className="flex items-start gap-2.5 text-[13.5px]">
                <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-[540] capitalize', conf[a.confidence] ?? conf.low)}>
                  {a.confidence}
                </span>
                <span>{a.claim}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Unknown — the gaps</Label>
          <Bullets items={arr(d.unknown)} tone="warn" />
        </div>
        <div>
          <Label>Watch for</Label>
          <Bullets items={arr(d.watch_for)} />
        </div>
      </div>
    </div>
  )
}

/* ── Cost score (Treasury, OMB) ───────────────────────────────────────────── */
function Score({ d }: { d: D }) {
  return (
    <div className="space-y-4">
      <div className="text-[12px] font-[500] text-ink-3">Score · {d.proposal}</div>
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_220px]">
        <div className="rounded-2xl bg-ink p-4 text-white">
          <div className="text-[12px] text-white/60">Cost</div>
          <div className={cx('mt-1 leading-tight font-[600] tracking-[-0.02em]', fit(d.headline_cost, 'text-[24px]', 'text-[17px]', 'text-[14px] font-[480]'))}>
            {d.headline_cost}
          </div>
        </div>
        <Panel>
          <div className="text-[12px] text-ink-3">Per household</div>
          <div className={cx('mt-1 leading-tight font-[560]', fit(d.per_household, 'text-[20px]', 'text-[15px]', 'text-[13.5px] font-[460]'))}>
            {d.per_household}
          </div>
        </Panel>
        <Panel>
          <Gauge value={d.congress_odds} label="Odds Congress funds it" invert />
        </Panel>
      </div>
      <div className="overflow-hidden rounded-2xl bg-soft">
        {arr(d.lines).map((l, i) => (
          <div key={i} className={cx('grid grid-cols-[1fr_auto] gap-x-4 px-4 py-2.5', i > 0 && 'border-t border-white')}>
            <div className="text-[13.5px] font-[480]">{l.item}</div>
            <div className="tnum text-right text-[13.5px] font-[540]">{l.cost}</div>
            {l.note && <div className="col-span-2 text-[12.5px] text-ink-3">{l.note}</div>}
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Who pays</Label>
          <p className="text-[13.5px]">{d.who_pays}</p>
        </div>
        {arr(d.offsets).length > 0 && (
          <div>
            <Label>Ways to pay for it</Label>
            <Bullets items={arr(d.offsets)} tone="good" />
          </div>
        )}
      </div>
      {d.verdict && <p className="rounded-2xl bg-accent-soft px-4 py-3 text-[13.5px] text-accent">{d.verdict}</p>}
    </div>
  )
}

/* ── Kitchen-table test (NEC, Energy) ─────────────────────────────────────── */
function Kitchen({ d }: { d: D }) {
  const Icon = ({ dir }: { dir: string }) =>
    dir === 'up' ? (
      <ArrowUp size={15} strokeWidth={2} className="text-bad" />
    ) : dir === 'down' ? (
      <ArrowDown size={15} strokeWidth={2} className="text-good" />
    ) : (
      <Minus size={15} strokeWidth={2} className="text-ink-3" />
    )
  return (
    <div className="space-y-4">
      <div>
        <div className="text-[12px] font-[500] text-ink-3">Kitchen-table test · {d.proposal}</div>
        <p className="mt-1 text-[16px] leading-snug font-[520]">{d.headline}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {arr(d.impacts).map((x, i) => (
          <div key={i} className="flex items-start gap-3 rounded-2xl bg-soft px-4 py-3">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white">
              <Icon dir={x.direction} />
            </span>
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="text-[14px] font-[520]">{x.item}</span>
                <span className="tnum text-[13px] font-[540] text-ink-2">{x.size}</span>
              </div>
              <div className="text-[12.5px] text-ink-3">{x.who_feels_it}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Winners</Label>
          <Bullets items={arr(d.winners)} tone="good" />
        </div>
        <div>
          <Label>Losers</Label>
          <Bullets items={arr(d.losers)} tone="bad" />
        </div>
      </div>
      {d.the_line && (
        <div className="rounded-2xl bg-ink p-4 text-white">
          <div className="text-[12px] text-white/60">Say it like this</div>
          <p className="mt-1 text-[15px]">“{d.the_line}”</p>
        </div>
      )}
    </div>
  )
}

/* ── Triage (DHS, HHS) ────────────────────────────────────────────────────── */
function Triage({ d }: { d: D }) {
  const places = [...arr(d.places)].sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0))
  return (
    <div className="space-y-4">
      <p className="text-[16px] leading-snug font-[520]">{d.headline}</p>
      <div className="space-y-2">
        {places.map((p, i) => (
          <div key={i} className="grid gap-3 rounded-2xl bg-soft px-4 py-3 md:grid-cols-[180px_1fr]">
            <div>
              <div className="flex gap-0.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <span
                    key={n}
                    className="h-1.5 w-5 rounded-full"
                    style={{ background: n <= p.severity ? (p.severity >= 4 ? 'var(--color-bad)' : 'var(--color-warn)') : '#e3e3e6' }}
                  />
                ))}
              </div>
              <div className="mt-1.5 text-[14px] font-[540]">{p.place}</div>
              <div className="text-[12.5px] text-ink-3">{p.threat}</div>
            </div>
            <div>
              <div className="text-[13.5px]">
                <span className="font-[540]">Do now: </span>
                {p.do_now}
              </div>
              <div className="mt-1 text-[12.5px] text-ink-3">
                {p.people && <>{p.people} · </>}Owner: {p.owner}
              </div>
            </div>
          </div>
        ))}
      </div>
      {arr(d.pre_position).length > 0 && (
        <Panel>
          <Label>Pre-position</Label>
          <Bullets items={arr(d.pre_position)} />
        </Panel>
      )}
    </div>
  )
}

/* ── Signals board (Energy, DNI, OSTP, NEC, Treasury) ─────────────────────── */
function Signals({ d }: { d: D }) {
  const dot: Record<string, string> = { green: 'bg-good', amber: 'bg-warn', red: 'bg-bad' }
  return (
    <div className="space-y-4">
      <p className="text-[16px] leading-snug font-[520]">{d.headline}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {arr(d.signals).map((s, i) => (
          <div key={i} className="rounded-2xl bg-soft px-4 py-3">
            <div className="flex items-center gap-2">
              <span className={cx('h-2.5 w-2.5 rounded-full', dot[s.status] ?? 'bg-ink-3')} />
              <span className="text-[13.5px] font-[540]">{s.name}</span>
              <span className="tnum ml-auto text-[12.5px] font-[500] text-ink-2">{s.reading}</span>
            </div>
            <p className="mt-1 text-[12.5px] text-ink-3">{s.meaning}</p>
          </div>
        ))}
      </div>
      {arr(d.actions).length > 0 && (
        <div>
          <Label>What to do</Label>
          <Bullets items={arr(d.actions)} tone="good" />
        </div>
      )}
    </div>
  )
}

/* ── 60-second explainer (OSTP, HHS) ──────────────────────────────────────── */
function Explainer({ d }: { d: D }) {
  return (
    <div className="space-y-4">
      <div className="text-[12px] font-[500] text-ink-3">In sixty seconds · {d.topic}</div>
      <p className="text-[16px] leading-relaxed">{d.sixty_seconds}</p>
      {d.analogy && (
        <div className="rounded-2xl bg-accent-soft px-4 py-3 text-[14px] text-accent">
          <span className="font-[560]">Think of it like this: </span>
          {d.analogy}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Why it matters to you</Label>
          <Bullets items={arr(d.why_it_matters_to_you)} />
        </div>
        <div>
          <Label>Ask next</Label>
          <Bullets items={arr(d.ask_next)} />
        </div>
      </div>
      {d.the_decision && (
        <div className="rounded-2xl bg-ink p-4 text-white">
          <div className="text-[12px] text-white/60">The decision in front of you</div>
          <p className="mt-1 text-[15px]">{d.the_decision}</p>
        </div>
      )}
    </div>
  )
}

/* ── Press-conference prep (Comms) ────────────────────────────────────────── */
function Briefing({ d }: { d: D }) {
  const [open, setOpen] = useState<number | null>(0)
  return (
    <div className="space-y-4">
      <div className="text-[12px] font-[500] text-ink-3">Press prep · {d.event}</div>
      <div className="rounded-2xl bg-ink p-4 text-white">
        <div className="text-[12px] text-white/60">Opening statement</div>
        <p className="mt-1 text-[14.5px] leading-relaxed">{d.opening_statement}</p>
      </div>
      <div className="space-y-1.5">
        {arr(d.questions).map((q, i) => (
          <div key={i} className="rounded-2xl bg-soft">
            <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-start gap-3 px-4 py-3 text-left">
              <span className="tnum mt-0.5 text-[12px] font-[600] text-ink-3">Q{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="text-[14px] font-[520]">“{q.q}”</span>
                {q.from && <span className="block text-[12px] text-ink-3">{q.from}</span>}
              </span>
            </button>
            {open === i && (
              <div className="space-y-2 px-4 pb-4 pl-11">
                <p className="text-[13.5px]">
                  <span className="font-[540] text-good">Answer · </span>
                  {q.answer}
                </p>
                {q.avoid && (
                  <p className="text-[13px] text-bad">
                    <span className="font-[540]">Don’t say · </span>
                    {q.avoid}
                  </p>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      {d.if_cornered && (
        <Panel>
          <Label>If you're cornered</Label>
          <p className="text-[13.5px]">{d.if_cornered}</p>
        </Panel>
      )}
    </div>
  )
}

/* ── Social post (Comms) ──────────────────────────────────────────────────── */
export function PostCard({ text, label, onUse }: { text: string; label?: string; onUse?: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="rounded-2xl bg-panel p-4 ring-1 ring-line">
      <div className="flex items-center gap-2.5">
        <img src="/portraits/president.jpg" alt="" className="h-9 w-9 rounded-full object-cover" style={{ objectPosition: '50% 22%' }} />
        <div className="leading-tight">
          <div className="text-[13.5px] font-[560]">The President</div>
          <div className="text-[12px] text-ink-3">@POTUS{label ? ` · ${label}` : ''}</div>
        </div>
        <div className="ml-auto flex gap-1">
          {onUse && (
            <button onClick={onUse} className="h-7 rounded-full bg-accent-soft px-3 text-[12px] font-[500] text-accent">
              Check this one
            </button>
          )}
          <button
            onClick={() => {
              navigator.clipboard?.writeText(text)
              setCopied(true)
              setTimeout(() => setCopied(false), 1400)
            }}
            className="flex h-7 items-center gap-1 rounded-full bg-soft px-3 text-[12px] font-[500] text-ink-2"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <p className="mt-3 text-[15px] leading-snug whitespace-pre-wrap">{text}</p>
      <div className="mt-2 text-right text-[11.5px] text-ink-3 tnum">{text.length} characters</div>
    </div>
  )
}

function Post({ d, onCheck }: { d: D; onCheck?: (t: string) => void }) {
  const versions = arr(d.versions).length ? arr(d.versions) : [{ label: 'Draft', text: d.draft }]
  return (
    <div className="space-y-3">
      {versions.map((v, i) => (
        <PostCard key={i} text={v.text} label={v.label} onUse={onCheck ? () => onCheck(v.text) : undefined} />
      ))}
      {d.why && <p className="text-[13px] text-ink-2">{d.why}</p>}
    </div>
  )
}

/* ── Options (NSA, Defense, OMB) ──────────────────────────────────────────── */
function Options({ d }: { d: D }) {
  return (
    <div className="space-y-4">
      <p className="text-[16px] leading-snug font-[520]">{d.decision}</p>
      <div className="grid gap-3 md:grid-cols-2">
        {arr(d.options).map((o, i) => (
          <div key={i} className="flex flex-col rounded-2xl bg-soft p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-[12px] font-[600]">
                {String.fromCharCode(65 + i)}
              </span>
              <span className="text-[14.5px] font-[560]">{o.name}</span>
            </div>
            <p className="mt-2 text-[13.5px]">{o.what}</p>
            <div className="mt-3 space-y-1 text-[12.5px]">
              <div className="flex gap-1.5">
                <ArrowUp size={13} className="mt-0.5 shrink-0 text-good" /> {o.upside}
              </div>
              <div className="flex gap-1.5">
                <ArrowDown size={13} className="mt-0.5 shrink-0 text-bad" /> {o.downside}
              </div>
              {o.readiness && (
                <div className="flex gap-1.5 text-ink-3">
                  <ArrowRight size={13} className="mt-0.5 shrink-0" /> {o.readiness}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {d.recommend && (
        <div className="rounded-2xl bg-ink p-4 text-white">
          <div className="text-[12px] text-white/60">Recommendation</div>
          <p className="mt-1 text-[14.5px]">{d.recommend}</p>
        </div>
      )}
      {arr(d.red_lines).length > 0 && (
        <div>
          <Label>
            <span className="inline-flex items-center gap-1.5">
              <ShieldAlert size={13} /> Red lines
            </span>
          </Label>
          <Bullets items={arr(d.red_lines)} tone="bad" />
        </div>
      )}
    </div>
  )
}

export function OfficeDocument({ kind, data, onCheckPost }: { kind: string; data: D; onCheckPost?: (t: string) => void }) {
  switch (kind) {
    case 'callsheet':
      return <CallSheet d={data} />
    case 'ladder':
      return <Ladder d={data} />
    case 'ruling':
      return <Ruling d={data} />
    case 'estimate':
      return <Estimate d={data} />
    case 'score':
      return <Score d={data} />
    case 'kitchen':
      return <Kitchen d={data} />
    case 'triage':
      return <Triage d={data} />
    case 'signals':
      return <Signals d={data} />
    case 'explainer':
      return <Explainer d={data} />
    case 'briefing':
      return <Briefing d={data} />
    case 'post':
      return <Post d={data} onCheck={onCheckPost} />
    case 'options':
      return <Options d={data} />
    default:
      return <p className="text-[14px] whitespace-pre-wrap">{data.text ?? JSON.stringify(data, null, 2)}</p>
  }
}

export const KIND_LABEL: Record<string, string> = {
  callsheet: 'Call sheet',
  ladder: 'Escalation ladder',
  ruling: 'Legal ruling',
  estimate: 'Estimate',
  score: 'Cost score',
  kitchen: 'Kitchen-table test',
  triage: 'Triage',
  signals: 'Signals',
  explainer: 'Explainer',
  briefing: 'Press prep',
  post: 'Posts',
  options: 'Options',
  text: 'Note',
}

export { X }
