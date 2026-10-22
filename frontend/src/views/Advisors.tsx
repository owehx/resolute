import { ArrowUpRight } from 'lucide-react'
import { Avatar, Card, Pill, Portrait } from '../components/ui'
import { go, type Advisor } from '../lib/api'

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
  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="grid grid-cols-5 gap-px bg-line sm:grid-cols-8 lg:grid-cols-15">
          {['president', 'cos', ...advisors.map((a) => a.id)].map((id) => (
            <Portrait key={id} id={id} color={advisors.find((a) => a.id === id)?.color ?? '#c8102e'} className="aspect-[4/5] w-full" />
          ))}
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3 px-6 py-5">
          <div>
            <div className="text-[18px] font-[540] tracking-[-0.02em]">The Cabinet</div>
            <p className="mt-1 max-w-[640px] text-[13.5px] text-ink-2">
              The President, the Chief of Staff and thirteen principals — each running an office with its own desk, its own
              live instruments and its own jobs. The officials are fictional; the data they read is real.
            </p>
          </div>
          <Pill tone="accent">Fictional officials · live federal data</Pill>
        </div>
      </Card>
      {chief && (
        <Card className="flex flex-col gap-4 p-6 md:flex-row md:items-center">
          <Avatar id="cos" color="#1b1b1b" size={72} />
          <div className="min-w-0 flex-1">
            <div className="text-[18px] font-[540] tracking-[-0.02em]">{chief.name}</div>
            <div className="text-[13px] text-ink-3">{chief.person}</div>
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
              <Avatar id={a.id} color={a.color} size={60} />
              <div className="min-w-0">
                <div className="truncate text-[14px] font-[530]">{a.name}</div>
                <div className="truncate text-[12.5px] text-ink-3">{a.person}</div>
              </div>
            </div>
            <p className="mt-4 text-[13.5px] text-ink">{a.mandate}</p>
            <p className="mt-1.5 text-[13px] text-ink-2">{a.lens}</p>
            <button
              onClick={() => go(`office/${a.id}`)}
              className="mt-4 flex h-9 w-full items-center justify-center gap-2 rounded-full bg-ink text-[13px] font-[500] text-white hover:opacity-90"
            >
              Open the office <ArrowUpRight size={14} strokeWidth={1.75} />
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
