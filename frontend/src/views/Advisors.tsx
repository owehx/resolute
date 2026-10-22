import { MessageSquareText } from 'lucide-react'
import { useState } from 'react'
import { AdvisorChat } from '../components/AdvisorChat'
import { Card, Monogram, Pill } from '../components/ui'
import type { Advisor } from '../lib/api'

const FEED_LABEL: Record<string, string> = {
  nws: 'NWS alerts',
  fema: 'FEMA',
  quakes: 'USGS',
  debt: 'Treasury',
  labor: 'BLS',
  eos: 'Federal Register',
  storms: 'NHC',
  fires: 'NIFC wildfires',
  cyber: 'CISA KEV',
  swpc: 'Space weather',
  yields: 'Treasury yields',
  congress: 'Congress.gov',
}

export function Advisors({ advisors, chief, desks }: { advisors: Advisor[]; chief: Advisor | null; desks: Record<string, string> }) {
  const [chat, setChat] = useState<Advisor | null>(null)
  return (
    <div className="space-y-4">
      {chat && <AdvisorChat advisor={chat} onClose={() => setChat(null)} />}
      {chief && (
        <Card className="flex flex-col gap-4 p-6 md:flex-row md:items-center">
          <Monogram text={chief.short} color="#1b1b1b" size={52} />
          <div className="min-w-0 flex-1">
            <div className="text-[18px] font-[540] tracking-[-0.02em]">{chief.name}</div>
            <p className="mt-1 max-w-[680px] text-[13.5px] text-ink-2">
              {chief.mandate} Reads every advisor's position and writes the decision memo — recommendation, options,
              where the council splits, and the next 72 hours.
            </p>
          </div>
          <Pill tone="accent">Orchestrator</Pill>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {advisors.map((a) => (
          <Card key={a.id} className="flex flex-col p-5">
            <div className="flex items-center gap-3">
              <Monogram text={a.short} color={a.color} size={40} />
              <div className="min-w-0">
                <div className="truncate text-[14px] font-[530]">{a.name}</div>
                <div className="truncate text-[12.5px] text-ink-3">{a.office}</div>
              </div>
            </div>
            <p className="mt-4 text-[13.5px] text-ink">{a.mandate}</p>
            <p className="mt-1.5 text-[13px] text-ink-2">{a.lens}</p>
            <button
              onClick={() => setChat(a)}
              className="mt-4 flex h-9 w-full items-center justify-center gap-2 rounded-full bg-soft text-[13px] font-[500] text-ink hover:bg-[#ededef]"
            >
              <MessageSquareText size={14} strokeWidth={1.75} /> Speak privately
            </button>
            <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
              {a.feeds.map((f) => (
                <Pill key={f} tone="accent">
                  {FEED_LABEL[f] ?? f}
                </Pill>
              ))}
              {a.desks.map((d) => (
                <Pill key={d}>{desks[d] ?? d} desk</Pill>
              ))}
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}
