/**
 * After the call: the grade, what you got and gave, and their hand revealed — the hidden
 * dossier set against the moments in the transcript where it showed.
 */
import { Check, Phone, RotateCw, Users, X } from 'lucide-react'
import { useRef } from 'react'
import { go } from '../../lib/api'
import { Card, cx } from '../ui'
import { clock, initials, type DebriefResult } from './types'

const GRADE: Record<string, string> = { A: '#16a34a', B: '#4fa36a', C: '#d97706', D: '#e5484d', F: '#e5484d' }

export function Debrief({ r, onAgain, onNew }: { r: DebriefResult; onAgain: () => void; onNew: () => void }) {
  const d = r.debrief
  const c = r.counterpart
  const [a, b] = c.colors
  const box = useRef<HTMLDivElement>(null)

  // Every turn the board pointed at, and why.
  const tags = new Map<number, { label: string; tone: string }[]>()
  const tag = (turn: number | null | undefined, label: string, tone: string) => {
    if (!turn) return
    tags.set(turn, [...(tags.get(turn) ?? []), { label, tone }])
  }
  tag(d.best_moment?.turn, 'Best moment', '#16a34a')
  tag(d.worst_moment?.turn, 'Worst moment', '#e5484d')
  d.red_lines?.forEach((x) => x.hit && tag(x.turn, 'Red line', '#d97706'))
  d.objectives?.forEach((x) => x.uncovered && tag(x.turn, `Uncovered ${x.id ?? ''}`.trim(), '#2a78d6'))

  const jump = (turn: number | null | undefined) => {
    if (!turn) return
    const el = box.current?.querySelector(`[data-turn="${turn}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.animate([{ background: 'rgba(94,106,210,.18)' }, { background: 'transparent' }], { duration: 1400 })
  }

  const toCouncil = () => {
    const q = d.council_question || `After my call with ${c.name} of ${c.country} about ${r.topic}, what should we do next?`
    sessionStorage.setItem('resolute:seed', q)
    go('council')
  }

  const dz = r.dossier
  const uncovered = d.objectives?.filter((o) => o.uncovered).length ?? 0
  return (
    <div className="mx-auto max-w-[1100px] space-y-4 pb-10">
      <Card className="overflow-hidden">
        <div className="relative grid gap-6 bg-[#070a12] p-6 text-white md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-center">
          <div className="pointer-events-none absolute inset-0 opacity-60" style={{ background: `radial-gradient(50% 80% at 0% 50%, ${a}30, transparent 70%)` }} />
          <div className="relative flex h-28 w-28 items-center justify-center rounded-3xl text-[68px] leading-none font-[640] tracking-[-0.05em]" style={{ background: `${GRADE[d.grade] ?? '#8b8b8f'}22`, color: GRADE[d.grade] ?? '#fff', boxShadow: `inset 0 0 0 1.5px ${GRADE[d.grade] ?? '#8b8b8f'}66` }}>
            {d.grade}
          </div>
          <div className="relative min-w-0">
            <div className="font-mono text-[11px] tracking-[0.14em] text-white/45 uppercase">After action · The Red Phone</div>
            <h2 className="mt-1 text-[22px] leading-snug font-[560] tracking-[-0.02em]">{d.verdict}</h2>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-white/60">
              <span>{c.name} · {c.country}</span>
              <span>{r.topic}</span>
              <span className="tabular-nums">{clock(r.seconds)}</span>
              <span>{uncovered}/{d.objectives?.length ?? 0} objectives uncovered</span>
            </div>
          </div>
          <div className="relative flex flex-wrap gap-2 md:flex-col">
            <button onClick={toCouncil} className="flex h-10 items-center gap-1.5 rounded-full bg-white px-4 text-[13px] font-[560] text-black hover:bg-white/90">
              <Users size={14} /> Put it to the council
            </button>
            <button onClick={onAgain} className="flex h-10 items-center gap-1.5 rounded-full bg-white/10 px-4 text-[13px] text-white/85 hover:bg-white/15">
              <RotateCw size={14} /> Call again
            </button>
            <button onClick={onNew} className="flex h-10 items-center gap-1.5 rounded-full bg-white/10 px-4 text-[13px] text-white/85 hover:bg-white/15">
              <Phone size={14} /> New call
            </button>
          </div>
        </div>
        <div className="grid gap-px bg-line md:grid-cols-3">
          <Col title="You got" items={d.got} tone="#16a34a" />
          <Col title="You gave" items={d.gave} tone="#e5484d" />
          <Col title="Next moves" items={d.next_moves} tone="#5e6ad2" />
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* their hand */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-full text-[13px] font-[600] text-white" style={{ background: `conic-gradient(${a}, ${b}, ${a})` }}>
              {initials(c.name)}
            </span>
            <div>
              <h3 className="text-[15px] font-[560]">Their hand, revealed</h3>
              <p className="text-[12px] text-ink-3">{dz.personality}</p>
            </div>
          </div>

          <Section title="Objectives">
            {(d.objectives?.length ? d.objectives : (dz.objectives ?? []).map((o) => ({ ...o, uncovered: false, turn: null, note: '' }))).map((o) => (
              <Row key={o.goal} ok={o.uncovered} text={o.goal} note={o.note} turn={o.turn} onJump={jump} okLabel="Uncovered" noLabel="Missed" />
            ))}
          </Section>
          <Section title="Red lines">
            {(d.red_lines?.length ? d.red_lines : (dz.red_lines ?? []).map((l) => ({ line: l, hit: false, turn: null, note: '' }))).map((l) => (
              <Row key={l.line} ok={!l.hit} warn={l.hit} text={l.line} note={l.note} turn={l.turn} onJump={jump} okLabel="Not tested" noLabel="You hit it" />
            ))}
          </Section>
          <Grid2>
            <Mini title="Leverage" items={dz.leverage} />
            <Mini title="Would trade" items={dz.would_trade} />
            <Mini title="Bluffs" items={dz.bluffs} />
            <Mini title="Tells" items={dz.tells} spotted={d.tells_spotted} />
          </Grid2>
          {dz.walkaway && <p className="mt-3 text-[12px] text-ink-3">Walk-away: {dz.walkaway}</p>}
        </Card>

        {/* the call */}
        <Card className="flex max-h-[760px] flex-col">
          <div className="flex items-baseline justify-between px-5 pt-4 pb-2">
            <h3 className="text-[15px] font-[560]">The call</h3>
            <span className="text-[12px] text-ink-3">{r.transcript.length} turns</span>
          </div>
          <div className="flex flex-wrap gap-3 px-5 pb-2 text-[11.5px]">
            {d.best_moment?.turn && <button onClick={() => jump(d.best_moment?.turn)} className="text-good hover:underline">Best · turn {d.best_moment.turn}</button>}
            {d.worst_moment?.turn && <button onClick={() => jump(d.worst_moment?.turn)} className="text-bad hover:underline">Worst · turn {d.worst_moment.turn}</button>}
          </div>
          <div ref={box} className="scroll-thin min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-4">
            {r.transcript.length === 0 && <p className="px-2 py-6 text-center text-[13px] text-ink-3">Nothing was said.</p>}
            {r.transcript.map((t, i) => {
              const turn = i + 1
              const marks = tags.get(turn) ?? []
              return (
                <div key={turn} data-turn={turn} className={cx('rounded-xl px-3 py-2', marks.length > 0 && 'bg-soft')}>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="w-6 text-ink-3 tabular-nums">{turn}</span>
                    <span className="font-[600]" style={{ color: t.who === 'you' ? '#1b1b1b' : a }}>{t.who === 'you' ? 'You' : c.name}</span>
                    {marks.map((m) => (
                      <span key={m.label} className="rounded-full px-1.5 py-px text-[10.5px] font-[560] text-white" style={{ background: m.tone }}>{m.label}</span>
                    ))}
                  </div>
                  <p className="mt-0.5 pl-6 text-[13px] leading-relaxed text-ink-2">{t.text}</p>
                </div>
              )
            })}
          </div>
          {(d.best_moment?.why || d.worst_moment?.why) && (
            <div className="space-y-1 border-t border-line px-5 py-3 text-[12px]">
              {d.best_moment?.why && <p><b className="font-[600] text-good">Best.</b> <span className="text-ink-2">{d.best_moment.why}</span></p>}
              {d.worst_moment?.why && <p><b className="font-[600] text-bad">Worst.</b> <span className="text-ink-2">{d.worst_moment.why}</span></p>}
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}

function Col({ title, items, tone }: { title: string; items?: string[]; tone: string }) {
  return (
    <div className="bg-panel p-5">
      <div className="mb-2 flex items-center gap-2 text-[12.5px] font-[600]">
        <span className="h-2 w-2 rounded-full" style={{ background: tone }} /> {title}
      </div>
      {items?.length ? (
        <ul className="space-y-1.5 text-[13px] leading-snug text-ink-2">
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-ink-3">Nothing</p>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="mb-1.5 text-[11.5px] font-[600] tracking-wide text-ink-3 uppercase">{title}</div>
      <div className="space-y-1">{children}</div>
    </div>
  )
}

function Row({ ok, warn, text, note, turn, onJump, okLabel, noLabel }: { ok: boolean; warn?: boolean; text: string; note?: string; turn: number | null; onJump: (t: number | null) => void; okLabel: string; noLabel: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl px-2 py-1.5 hover:bg-soft">
      <span className={cx('mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-white', warn ? 'bg-warn' : ok ? 'bg-good' : 'bg-[#c9c9ce]')}>
        {ok && !warn ? <Check size={11} strokeWidth={3} /> : <X size={11} strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] leading-snug">{text}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-[11.5px] text-ink-3">
          <span>{warn ? noLabel : ok ? okLabel : noLabel}</span>
          {turn ? <button onClick={() => onJump(turn)} className="text-accent hover:underline">turn {turn}</button> : null}
          {note && <span className="text-ink-2">{note}</span>}
        </div>
      </div>
    </div>
  )
}

function Grid2({ children }: { children: React.ReactNode }) {
  return <div className="mt-4 grid gap-3 sm:grid-cols-2">{children}</div>
}

function Mini({ title, items, spotted }: { title: string; items?: string[]; spotted?: string[] }) {
  if (!items?.length) return null
  return (
    <div className="rounded-xl bg-soft p-3">
      <div className="mb-1 text-[11px] font-[600] tracking-wide text-ink-3 uppercase">{title}</div>
      <ul className="space-y-1 text-[12.5px] leading-snug text-ink-2">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      {spotted?.length ? <p className="mt-1.5 text-[11.5px] text-good">You caught: {spotted.join('; ')}</p> : null}
    </div>
  )
}
