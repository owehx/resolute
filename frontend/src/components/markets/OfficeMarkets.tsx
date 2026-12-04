/**
 * An office's own prediction markets: what traders expect on this portfolio.
 * Click a market for its full chart; "All markets" goes to the Markets screen.
 */
import { ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { MarketDrawer, money, pct, type MarketEvent } from '../../views/Markets'
import { getJSON, go } from '../../lib/api'
import { Card, CardHead } from '../ui'
import { SERIES_COLORS } from './ProbabilityChart'

/** The outcome worth a headline: the leader, or for a date ladder the date nearest a coin flip. */
function lead(e: MarketEvent) {
  if (e.kind !== 'ladder') return { label: e.kind === 'binary' ? 'Yes' : e.outcomes[0].label, o: e.outcomes[0] }
  const o = [...e.outcomes].sort((a, b) => Math.abs(a.p - 0.5) - Math.abs(b.p - 0.5))[0]
  return { label: `By ${o.label}`, o }
}

export function OfficeMarkets({ office, name }: { office: string; name: string }) {
  const [events, setEvents] = useState<MarketEvent[] | null>(null)
  const [open, setOpen] = useState<MarketEvent | null>(null)
  useEffect(() => {
    setEvents(null)
    getJSON<{ events: MarketEvent[] }>(`/api/markets/office/${office}`)
      .then((r) => setEvents(r.events))
      .catch(() => setEvents([]))
  }, [office])
  if (events && !events.length) return null
  return (
    <Card>
      <CardHead
        title="What the markets say"
        hint={`Polymarket odds on ${name}'s portfolio`}
        right={
          <button onClick={() => go('markets')} className="flex items-center gap-1 text-[12px] font-[500] text-accent hover:underline">
            All markets <ArrowRight size={12} />
          </button>
        }
      />
      <div className="space-y-1 px-3 pb-3">
        {!events
          ? [0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-soft" />)
          : events.map((e) => {
              const { label, o } = lead(e)
              const pts = Math.round(o.d7 * 100)
              return (
                <button key={e.id} onClick={() => setOpen(e)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-soft">
                  {e.image ? (
                    <img src={e.image} alt="" className="h-8 w-8 shrink-0 rounded-lg object-cover ring-1 ring-line" loading="lazy" />
                  ) : (
                    <span className="h-8 w-8 shrink-0 rounded-lg bg-soft" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 text-[13px] font-[520]">{e.title.replace(/\.\.\.\?$|…\?$/, '…')}</span>
                    <span className="mt-1 flex items-center gap-2">
                      <span className="h-1.5 flex-1 rounded-full bg-soft">
                        <span className="block h-1.5 rounded-full" style={{ width: `${Math.max(2, o.p * 100)}%`, background: SERIES_COLORS[0] }} />
                      </span>
                      <span className="shrink-0 truncate text-[11.5px] text-ink-3">{label}</span>
                    </span>
                  </span>
                  <span className="w-[54px] shrink-0 text-right">
                    <span className="block text-[15px] leading-none font-[600] tnum">{pct(o.p)}</span>
                    <span className="mt-1 block text-[10.5px] text-ink-3 tnum">
                      {pts ? `${pts > 0 ? '▲' : '▼'} ${Math.abs(pts)} wk` : money(e.volume)}
                    </span>
                  </span>
                </button>
              )
            })}
      </div>
      {open && <MarketDrawer e={open} onClose={() => setOpen(null)} />}
    </Card>
  )
}
