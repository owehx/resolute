import { geoNaturalEarth1, geoPath } from 'd3-geo'
import { useEffect, useMemo, useState } from 'react'
import { feature } from 'topojson-client'
import type { Topology } from 'topojson-specification'
import type { NewsItem, Situation } from '../lib/api'
import { Card, CardHead, cx } from './ui'

const W = 960
const H = 470

/** How headlines name a country. Anything not listed matches on its map name. */
export const ALIASES: Record<string, string[]> = {
  Russia: ['Russia', 'Kremlin', 'Moscow', 'Putin'],
  China: ['China', 'Chinese', 'Beijing', 'Xi Jinping'],
  Ukraine: ['Ukrain', 'Kyiv', 'Zelensky'],
  Israel: ['Israel', 'Netanyahu'],
  Iran: ['Iran', 'Tehran'],
  Palestine: ['Gaza', 'Palestin', 'Hamas', 'West Bank'],
  'North Korea': ['North Korea', 'Pyongyang', 'Kim Jong'],
  'South Korea': ['South Korea', 'Seoul'],
  Taiwan: ['Taiwan', 'Taipei'],
  Venezuela: ['Venezuela', 'Maduro', 'Caracas'],
  Mexico: ['Mexico', 'Mexican', 'Sheinbaum'],
  Canada: ['Canada', 'Canadian', 'Ottawa'],
  'United Kingdom': ['Britain', 'British', 'U.K.', 'London', 'Starmer'],
  France: ['France', 'French', 'Macron', 'Paris'],
  Germany: ['Germany', 'German', 'Berlin'],
  'Saudi Arabia': ['Saudi', 'Riyadh'],
  Lebanon: ['Lebanon', 'Hezbollah', 'Beirut'],
  Yemen: ['Yemen', 'Houthi'],
  Turkey: ['Turkey', 'Turkish', 'Erdogan', 'Türkiye'],
  Japan: ['Japan', 'Japanese', 'Tokyo'],
  India: ['India\\b', 'Indian', 'Modi', 'New Delhi'],
  Pakistan: ['Pakistan', 'Islamabad'],
  Syria: ['Syria', 'Damascus'],
  Iraq: ['Iraq', 'Baghdad'],
  Afghanistan: ['Afghan', 'Taliban', 'Kabul'],
  Cuba: ['Cuba', 'Havana'],
  Greenland: ['Greenland'],
  Panama: ['Panama'],
  Brazil: ['Brazil', 'Lula'],
  Argentina: ['Argentin', 'Milei'],
  Colombia: ['Colombia', 'Gustavo Petro'],
  Qatar: ['Qatar', 'Doha'],
  Egypt: ['Egypt', 'Cairo'],
  Poland: ['Poland', 'Polish', 'Warsaw'],
  Philippines: ['Philippine', 'Manila'],
  Vietnam: ['Vietnam'],
  Nigeria: ['Nigeria'],
  'South Africa': ['South Africa'],
  Sudan: ['Sudan', 'Khartoum'],
  Haiti: ['Haiti'],
  'Dem. Rep. Congo': ['Congo'],
}

const SCALE = ['#f1f1f3', '#e6e8fb', '#c9cef5', '#9aa3ea', '#5e6ad2']

let worldCache: Topology | null = null

export function WorldWatch({ data, compact }: { data: Situation; compact?: boolean }) {
  const [topo, setTopo] = useState<Topology | null>(worldCache)
  const [hover, setHover] = useState<string | null>(null)

  useEffect(() => {
    if (topo) return
    fetch('/countries-110m.json')
      .then((r) => r.json())
      .then((t) => {
        worldCache = t
        setTopo(t)
      })
  }, [topo])

  const projection = useMemo(() => geoNaturalEarth1().scale(172).translate([W / 2, H / 2 + 22]), [])
  const path = useMemo(() => geoPath(projection), [projection])

  const countries = useMemo(() => {
    if (!topo) return []
    const fc = feature(topo, topo.objects.countries as any) as any
    return fc.features
      .filter((f: any) => f.properties.name !== 'Antarctica')
      .map((f: any) => ({ name: f.properties.name as string, d: path(f) as string }))
  }, [topo, path])

  const headlines: NewsItem[] = useMemo(() => Object.values(data.news).flat(), [data.news])

  const mentions = useMemo(() => {
    const out: Record<string, NewsItem[]> = {}
    for (const c of countries) {
      if (c.name === 'United States of America') continue
      const re = new RegExp(`\\b(${(ALIASES[c.name] ?? [c.name]).join('|')})`)
      const hits = headlines.filter((h) => re.test(h.title))
      if (hits.length) out[c.name] = hits
    }
    return out
  }, [countries, headlines])

  const ranked = Object.entries(mentions).sort((a, b) => b[1].length - a[1].length)
  const max = ranked[0]?.[1].length ?? 1
  const fill = (name: string) => {
    if (name === 'United States of America') return '#e2e2e5'
    const n = mentions[name]?.length ?? 0
    if (!n) return SCALE[0]
    return SCALE[Math.min(4, 1 + Math.floor((n / max) * 3.999))]
  }

  const focus = hover ?? ranked[0]?.[0]
  const storms = data.storms.items
    .map((s) => ({ s, p: projection([s.lon, s.lat]) }))
    .filter((x): x is { s: (typeof data.storms.items)[number]; p: [number, number] } => !!x.p)

  return (
    <Card>
      <CardHead
        title="World watch"
        hint={compact ? `${headlines.length} headlines` : `Where today's ${headlines.length} headlines point · plus active tropical cyclones`}
      />
      <div className={cx('grid gap-4 px-4 pb-4', !compact && 'lg:grid-cols-[minmax(0,1fr)_260px]')}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" onMouseLeave={() => setHover(null)}>
          {countries.map((c: any) => (
            <path
              key={c.name}
              d={c.d}
              fill={fill(c.name)}
              stroke="#ffffff"
              strokeWidth={0.6}
              className="transition-[fill] duration-300"
              opacity={hover && hover !== c.name && mentions[c.name] ? 0.7 : 1}
              onMouseEnter={() => mentions[c.name] && setHover(c.name)}
            />
          ))}
          {storms.map(({ s, p }) => (
            <g key={s.id} transform={`translate(${p[0]},${p[1]})`}>
              <circle r={16} fill="#e8593a" fillOpacity={0.14} />
              <path
                d="M0,-7 C5,-7 7,-2 4,1 M0,7 C-5,7 -7,2 -4,-1"
                stroke="#e8593a"
                strokeWidth={2}
                fill="none"
                strokeLinecap="round"
              />
              <circle r={2.4} fill="#e8593a" />
              <text x={20} y={4} fontSize={13} fontWeight={540} fill="#1b1b1b">
                {s.name}
              </text>
              <text x={20} y={19} fontSize={11.5} fill="#8b8b8f">
                {s.kind} · {s.wind_mph} mph
              </text>
            </g>
          ))}
        </svg>
        <div className="min-w-0">
          <div className="space-y-1">
            {ranked.slice(0, 7).map(([name, hits]) => (
              <button
                key={name}
                onMouseEnter={() => setHover(name)}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-softer"
              >
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-[480]">{name}</span>
                <span className="h-1.5 w-16 overflow-hidden rounded-full bg-soft">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${(hits.length / max) * 100}%` }} />
                </span>
                <span className="tnum w-5 text-right text-[12.5px] text-ink-3">{hits.length}</span>
              </button>
            ))}
            {!ranked.length && <p className="px-3 text-[13px] text-ink-3">No countries in today's headlines.</p>}
          </div>
          {focus && mentions[focus] && (
            <div className="mt-3 rounded-2xl bg-soft p-3">
              <div className="text-[12px] font-[500] text-ink-3">{focus} in the news</div>
              <ul className="mt-1.5 space-y-1.5">
                {mentions[focus].slice(0, 3).map((h) => (
                  <li key={h.url}>
                    <a href={h.url} target="_blank" rel="noreferrer" className="line-clamp-2 text-[12.5px] hover:underline">
                      {h.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </Card>
  )
}
