/** The gauntlet: five offices review the draft at once; every finding points at a section. */
import { Avatar, Pill, cx } from '../ui'
import type { AgenciesReview, CommsReview, CounselReview, OmbReview, RedTeamReview, ReviewState, Reviewer } from './model'

function Sec({ n, onPick }: { n?: number; onPick: (n: number) => void }) {
  if (!n) return null
  return (
    <button onClick={() => onPick(n)} className="shrink-0 rounded-md bg-soft px-1.5 py-0.5 text-[11px] font-[600] text-accent tnum hover:bg-accent-soft">
      §{n}
    </button>
  )
}

const TONE = { solid: 'good', shaky: 'warn', missing: 'bad', ready: 'good', strained: 'warn', 'not ready': 'bad', low: 'neutral', medium: 'warn', high: 'bad' } as const

export function GauntletCard({ r, state, onPick }: { r: Reviewer; state?: ReviewState; onPick: (n: number) => void }) {
  const d = state?.data
  return (
    <section className="rounded-2xl bg-panel p-4 ring-1 ring-line">
      <div className="flex items-center gap-2.5">
        <Avatar id={r.advisor} color={r.color} size={30} />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-[560]">{r.label}</div>
          <div className="truncate text-[11.5px] text-ink-3">{r.person}</div>
        </div>
        {(!state || state.status === 'waiting' || state.status === 'working') && <Pill tone="accent">Reviewing</Pill>}
        {state?.status === 'error' && <Pill tone="bad">Unavailable</Pill>}
      </div>
      {(!state || state.status !== 'done') && state?.status !== 'error' && (
        <div className="mt-3 space-y-2">
          {[80, 62, 72].map((w, i) => (
            <div key={i} className="h-2.5 animate-pulse rounded-full bg-soft" style={{ width: `${w}%` }} />
          ))}
        </div>
      )}
      {state?.status === 'done' && d && <div className="mt-3 text-[12.5px]">{body(r.id, d, onPick)}</div>}
    </section>
  )
}

function body(id: string, d: any, onPick: (n: number) => void) {
  switch (id) {
    case 'counsel': {
      const c = d as CounselReview
      const risk = Math.max(0, Math.min(100, Number(c.litigation_risk) || 0))
      return (
        <>
          <div className="flex items-center gap-2">
            <Pill tone={c.verdict === 'DURABLE' ? 'good' : c.verdict === 'VULNERABLE' ? 'warn' : 'bad'}>{c.verdict}</Pill>
            <Sec n={c.weakest_section} onPick={onPick} />
          </div>
          <p className="mt-2 font-[520]">{c.headline}</p>
          <div className="mt-2.5 flex items-center justify-between text-[11.5px] text-ink-3">
            <span>Litigation risk</span>
            <span className="font-[600] text-ink tnum">{risk}%</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-soft">
            <div className="h-1.5 rounded-full" style={{ width: `${risk}%`, background: risk > 60 ? 'var(--color-bad)' : risk > 35 ? 'var(--color-warn)' : 'var(--color-good)' }} />
          </div>
          <ul className="mt-2.5 space-y-1.5">
            {(c.authority_check ?? []).slice(0, 4).map((a, i) => (
              <li key={i} className="flex items-start gap-2">
                <Pill tone={TONE[a.status] ?? 'neutral'} className="h-5 px-1.5 text-[10.5px]">{a.status}</Pill>
                <span className="min-w-0 flex-1 text-ink-2">{a.claim}</span>
                <Sec n={a.section} onPick={onPick} />
              </li>
            ))}
          </ul>
          {!!c.likely_challengers?.length && (
            <div className="mt-2.5 flex flex-wrap gap-1">
              {c.likely_challengers.slice(0, 4).map((x) => (
                <span key={x} className="rounded-full bg-soft px-2 py-0.5 text-[11px] text-ink-2">{x}</span>
              ))}
            </div>
          )}
        </>
      )
    }
    case 'omb': {
      const o = d as OmbReview
      return (
        <>
          <div className="text-[22px] leading-none font-[600] tracking-[-0.02em]">{o.cost_headline}</div>
          <div className="mt-1 text-[11.5px] text-ink-3">{o.per_year}</div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Pill tone={o.needs_congress ? 'warn' : 'good'}>{o.needs_congress ? 'Needs Congress' : 'Existing funds'}</Pill>
          </div>
          <p className="mt-2 text-ink-2">{o.who_pays}</p>
          <ul className="mt-2 space-y-1">
            {(o.lines ?? []).slice(0, 4).map((l, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{l.item}</span>
                <span className="font-[600] tnum">{l.cost}</span>
                <Sec n={l.section} onPick={onPick} />
              </li>
            ))}
          </ul>
        </>
      )
    }
    case 'agencies': {
      const a = d as AgenciesReview
      return (
        <>
          <p className="font-[520]">{a.headline}</p>
          <ul className="mt-2 space-y-1.5">
            {(a.agencies ?? []).slice(0, 6).map((x, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <span className="font-[560]">{x.agency}</span> <span className="text-ink-3">· D+{x.deadline_days}</span>
                  <span className="block text-ink-2">{x.task}</span>
                </span>
                <Pill tone={TONE[x.readiness] ?? 'neutral'} className="h-5 px-1.5 text-[10.5px]">{x.readiness}</Pill>
                <Sec n={x.section} onPick={onPick} />
              </li>
            ))}
          </ul>
        </>
      )
    }
    case 'comms': {
      const c = d as CommsReview
      return (
        <>
          <div className="text-[10.5px] font-[600] tracking-[0.14em] text-ink-3">TOMORROW'S FRONT PAGE</div>
          <p className="mt-1 text-[17px] leading-snug font-[700]" style={{ fontFamily: "'Iowan Old Style', Palatino, Georgia, serif" }}>
            {c.press_headline}
          </p>
          {c.best_line && <p className="mt-2 border-l-2 border-accent pl-2 italic text-ink-2">“{c.best_line}”</p>}
          <ul className="mt-2.5 space-y-1.5">
            {(c.reactions ?? []).slice(0, 5).map((x, i) => {
              const s = Math.max(-2, Math.min(2, Number(x.sentiment) || 0))
              return (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_64px] items-center gap-2">
                  <span className="min-w-0">
                    <span className="font-[560]">{x.group}</span> <span className="text-ink-2">{x.reaction}</span>
                  </span>
                  <span className="relative h-1.5 rounded-full bg-soft" title={`Sentiment ${s > 0 ? '+' : ''}${s}`}>
                    <span className="absolute top-0 h-1.5 rounded-full" style={{ left: s >= 0 ? '50%' : `${50 + s * 25}%`, width: `${Math.abs(s) * 25}%`, background: s >= 0 ? 'var(--color-good)' : 'var(--color-bad)' }} />
                    <span className="absolute top-[-2px] left-1/2 h-[10px] w-px bg-ink-3" />
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )
    }
    case 'redteam': {
      const t = d as RedTeamReview
      return (
        <>
          <p className="font-[520]">{t.headline}</p>
          <ul className="mt-2 space-y-1.5">
            {(t.attacks ?? []).slice(0, 5).map((x, i) => (
              <li key={i} className="flex items-start gap-2">
                <Pill tone={TONE[x.severity] ?? 'neutral'} className="h-5 px-1.5 text-[10.5px]">{x.severity}</Pill>
                <span className="min-w-0 flex-1">
                  <span className="font-[560]">{x.who}:</span> <span className="text-ink-2">{x.attack}</span>
                </span>
                <Sec n={x.section} onPick={onPick} />
              </li>
            ))}
          </ul>
        </>
      )
    }
  }
  return <pre className={cx('whitespace-pre-wrap text-[11px]')}>{JSON.stringify(d, null, 1)}</pre>
}
