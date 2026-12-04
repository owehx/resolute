/**
 * The decision log. Every council session is kept: what was asked, how the room
 * split, what the Chief of Staff recommended, and what the President decided.
 * Follow-ups are grouped under the session they continue.
 */
import { CornerDownRight, Gavel, Search, Trash2, Users } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Avatar, Card, Pill, STANCE_TONE, Segmented, Skeleton, cx } from '../components/ui'
import { getJSON, go, send, when, type Advisor, type SavedSession } from '../lib/api'

type Filter = 'all' | 'open' | 'decided'

export function Decisions({
  advisors,
  active,
  version,
  onChanged,
}: {
  advisors: Advisor[]
  active: boolean
  version: number
  onChanged: () => void
}) {
  const roster = useMemo(() => Object.fromEntries(advisors.map((a) => [a.id, a])), [advisors])
  const [items, setItems] = useState<SavedSession[] | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')

  useEffect(() => {
    if (!active) return
    getJSON<{ sessions: SavedSession[] }>('/api/sessions')
      .then((r) => setItems(r.sessions))
      .catch(() => setItems([]))
  }, [active, version])

  const strike = async (id: string) => {
    if (!confirm('Strike this session from the record? Its follow-ups stay.')) return
    await send(`/api/sessions/${id}`, 'DELETE')
    setItems((all) => all?.filter((s) => s.id !== id) ?? null)
    onChanged()
  }

  if (!items) {
    return (
      <div className="mx-auto max-w-[980px] space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
    )
  }

  const decided = items.filter((s) => s.decision).length
  const avgConf = (() => {
    const xs = items.map((s) => s.confidence).filter((x): x is number => x != null)
    return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null
  })()
  const seats: Record<string, number> = {}
  items.forEach((s) => s.advisors.forEach((a) => (seats[a] = (seats[a] ?? 0) + 1)))
  const mostSeated = Object.entries(seats).sort((a, b) => b[1] - a[1])[0]

  const needle = q.trim().toLowerCase()
  const shown = items.filter(
    (s) =>
      (filter === 'all' || (filter === 'decided' ? s.decision : !s.decision)) &&
      (!needle ||
        s.question.toLowerCase().includes(needle) ||
        s.memo.toLowerCase().includes(needle) ||
        s.decision?.choice.toLowerCase().includes(needle)),
  )
  // Roots first; follow-ups sit right under the session they continue.
  const roots = shown.filter((s) => !s.parent_id || !shown.some((x) => x.id === s.parent_id))
  const kids = (id: string) => shown.filter((s) => s.parent_id === id).sort((a, b) => a.created_at - b.created_at)

  return (
    <div className="mx-auto max-w-[980px] pb-8">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sessions convened" value={items.length} />
        <Stat label="Decided" value={decided} sub={items.length ? `${items.length - decided} awaiting your call` : undefined} />
        <Stat label="Average confidence" value={avgConf != null ? `${avgConf}%` : '—'} sub="Chief of Staff, per memo" />
        <Stat
          label="Most seated"
          value={mostSeated ? (roster[mostSeated[0]]?.short ?? mostSeated[0]) : '—'}
          sub={mostSeated ? `${roster[mostSeated[0]]?.person ?? ''} · ${mostSeated[1]} sessions` : undefined}
        />
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <Segmented<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'open', label: 'Awaiting decision' },
            { value: 'decided', label: 'Decided' },
          ]}
        />
        <label className="flex h-9 w-full items-center gap-2 rounded-full bg-panel px-3.5 ring-1 ring-line sm:w-[300px]">
          <Search size={14} strokeWidth={1.75} className="text-ink-3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search questions, memos, decisions"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3"
          />
        </label>
      </div>

      {items.length === 0 ? (
        <Card className="mt-5 flex flex-col items-center px-6 py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-soft text-ink-2">
            <Gavel size={20} strokeWidth={1.75} />
          </span>
          <h2 className="mt-4 text-[18px] font-[540] tracking-[-0.02em]">No decisions on the record yet</h2>
          <p className="mt-1 max-w-[420px] text-[13.5px] text-ink-2">
            Every question you put to the council is kept here, with the memo, the split and the call you made.
          </p>
          <button onClick={() => go('council')} className="mt-5 h-10 rounded-full bg-ink px-5 text-[13.5px] font-[500] text-white">
            Convene the council
          </button>
        </Card>
      ) : shown.length === 0 ? (
        <p className="mt-8 text-center text-[13.5px] text-ink-3">Nothing matches.</p>
      ) : (
        <div className="mt-4 space-y-3">
          {roots.map((s) => (
            <div key={s.id}>
              <Row s={s} roster={roster} onStrike={strike} />
              {kids(s.id).length > 0 && (
                <div className="mt-2 ml-6 space-y-2 border-l-2 border-line pl-4">
                  {kids(s.id).map((k) => (
                    <Row key={k.id} s={k} roster={roster} onStrike={strike} child />
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className="mt-1 text-[26px] leading-none font-[540] tracking-[-0.03em] tnum">{value}</div>
      {sub && <div className="mt-1.5 truncate text-[12px] text-ink-3">{sub}</div>}
    </Card>
  )
}

function recommendation(memo: string): string {
  const m = memo.match(/#+\s*Recommendation\s*\n+([\s\S]*?)(?=\n#+\s|$)/i)
  return (m ? m[1] : memo).replace(/[*_#>`|]/g, '').replace(/\s+/g, ' ').trim()
}

function Row({
  s,
  roster,
  onStrike,
  child,
}: {
  s: SavedSession
  roster: Record<string, Advisor>
  onStrike: (id: string) => void
  child?: boolean
}) {
  const rec = recommendation(s.memo)
  return (
    <Card className="group transition-shadow hover:shadow-[0_1px_0_#ebebed,0_8px_24px_-12px_rgba(0,0,0,.12)]">
      <button onClick={() => go(`council/${s.id}`)} className="block w-full px-5 pt-4 pb-3 text-left">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[12px] text-ink-3">
              {child && <CornerDownRight size={12} strokeWidth={2} />}
              {when(s.created_at)}
              {s.seconds != null && <span>· {Math.round(s.seconds)}s</span>}
            </div>
            <div className="mt-0.5 text-[15px] leading-snug font-[540] tracking-[-0.01em]">{s.question}</div>
            {rec && <p className="mt-1.5 line-clamp-2 text-[13px] text-ink-2">{rec}</p>}
          </div>
          {s.confidence != null && (
            <div className="hidden shrink-0 text-right sm:block">
              <div className="text-[20px] leading-none font-[540] tnum">{s.confidence}%</div>
              <div className="mt-1 text-[11px] text-ink-3">confidence</div>
            </div>
          )}
        </div>
      </button>
      <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
        <div className="flex -space-x-1.5">
          {s.advisors.slice(0, 8).map((id) =>
            roster[id] ? (
              <span key={id} className="rounded-full ring-2 ring-panel">
                <Avatar id={id} color={roster[id].color} size={24} title={roster[id].person} />
              </span>
            ) : null,
          )}
        </div>
        <span className="flex items-center gap-1 text-[12px] text-ink-3">
          <Users size={12} strokeWidth={1.75} /> {s.advisors.length}
        </span>
        {(['SUPPORT', 'CONDITIONAL', 'OPPOSE'] as const).map((k) =>
          s.tally?.[k] ? (
            <Pill key={k} tone={STANCE_TONE[k]}>
              {s.tally[k]} {k.charAt(0) + k.slice(1).toLowerCase()}
            </Pill>
          ) : null,
        )}
        <span className="flex-1" />
        {s.decision ? (
          <Pill tone="good" className="max-w-full">
            <Gavel size={11} strokeWidth={2} /> <span className="truncate">{s.decision.choice}</span>
          </Pill>
        ) : (
          <Pill tone="warn">Awaiting your call</Pill>
        )}
        <button
          onClick={() => onStrike(s.id)}
          aria-label="Strike from the record"
          className={cx('flex h-7 w-7 items-center justify-center rounded-full text-ink-3 opacity-0 transition-opacity hover:bg-soft hover:text-bad group-hover:opacity-100')}
        >
          <Trash2 size={13} strokeWidth={1.75} />
        </button>
      </div>
    </Card>
  )
}
