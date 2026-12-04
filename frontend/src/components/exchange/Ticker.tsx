/**
 * A trading-terminal tape: the week's biggest movers, scrolling. Amber LED type on
 * black, tabular numbers, a seamless loop (the run is rendered twice).
 */
export type Tick = { id: string; name: string; outcome?: string; p: number; d7: number; onClick?: () => void }

const pctText = (p: number) => (p >= 0.995 ? '>99' : p < 0.01 ? '<1' : `${Math.round(p * 100)}`)

export function Ticker({ items, lead }: { items: Tick[]; lead?: { label: string; value: string } }) {
  if (!items.length && !lead) return null
  const run = (dup: boolean) => (
    <div className="flex shrink-0 items-center" aria-hidden={dup}>
      {items.map((t) => {
        const pts = Math.round(t.d7 * 100)
        return (
          <button
            key={t.id + (dup ? '-b' : '')}
            onClick={t.onClick}
            tabIndex={dup ? -1 : 0}
            className="flex items-center gap-2 px-5 font-mono text-[12px] whitespace-nowrap tabular-nums hover:bg-white/5"
          >
            <span className="tracking-[0.06em] text-amber-300/90 uppercase">{t.name}</span>
            {t.outcome && <span className="text-white/45">{t.outcome}</span>}
            <span className="font-[700] text-white">{pctText(t.p)}%</span>
            <span className="text-white/60">
              {pts > 0 ? '▲' : pts < 0 ? '▼' : '■'}
              {pts ? Math.abs(pts) : ''}
            </span>
            <span className="ml-3 h-3 w-px bg-white/10" />
          </button>
        )
      })}
    </div>
  )
  return (
    <div className="relative flex h-10 items-stretch overflow-hidden rounded-xl bg-black ring-1 ring-white/8">
      {lead && (
        <div className="relative z-10 flex shrink-0 items-center gap-2 bg-black pr-4 pl-4 font-mono text-[12px] tabular-nums shadow-[12px_0_16px_-6px_#000]">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-400" />
          </span>
          <span className="tracking-[0.08em] text-white/55 uppercase">{lead.label}</span>
          <span className="font-[700] text-amber-300">{lead.value}</span>
        </div>
      )}
      <div className="group flex min-w-0 flex-1 overflow-hidden">
        <div className="ticker-run flex items-center group-hover:[animation-play-state:paused]">
          {run(false)}
          {run(true)}
        </div>
      </div>
      <style>{`
        .ticker-run { animation: ticker-scroll ${Math.max(30, items.length * 5)}s linear infinite; }
        @keyframes ticker-scroll { from { transform: translateX(0) } to { transform: translateX(-50%) } }
        @media (prefers-reduced-motion: reduce) { .ticker-run { animation: none } }
      `}</style>
    </div>
  )
}
