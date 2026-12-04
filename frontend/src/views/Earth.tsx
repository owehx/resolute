/**
 * Earth: the whole planet, live, on a globe you can spin. Every point is a real feed —
 * USGS, NASA EONET, the National Hurricane Center, the ISS, and where today's headlines
 * point — and every point can be put to the council in one click.
 */
import { geoCentroid } from 'd3-geo'
import {
  Activity,
  ArrowUpRight,
  Flame,
  Moon,
  Newspaper,
  Orbit,
  Satellite,
  Users,
  Waves,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { feature } from 'topojson-client'
import type { Topology } from 'topojson-specification'
import { DC, EVENT_COLOR, Globe, quakeColor, type Layers, type Marker } from '../components/globe/Globe'
import { ALIASES } from '../components/WorldWatch'
import { cx } from '../components/ui'
import { getJSON, go, timeAgo, type NewsItem, type Storm } from '../lib/api'
import { handle } from '../lib/commands'
import { loadTopo } from '../lib/world'

type Quake = { id: string; mag: number; place: string; time: string; lat: number; lon: number; depth: number; tsunami: boolean; alert: string | null; url: string }
type EonetEvent = { id: string; title: string; kind: string; category: string; lat: number; lon: number; date: string; magnitude: number | null; unit: string | null; source: string | null }
type Station = { lat: number; lon: number; altitude_km: number; velocity_kmh: number; visibility: string; at: number }

type World = {
  quakes: { count: number; max: number | null; strong: number; items: Quake[] }
  events: { count: number; by_kind: Record<string, number>; items: EonetEvent[] }
  storms: { count: number; items: Storm[] }
  iss: { now: Station | null; track: number[][] }
  news: Record<string, NewsItem[]>
}

const KIND_LABEL: Record<string, string> = {
  wildfire: 'Wildfires',
  volcano: 'Volcanoes',
  storm: 'Severe storms',
  flood: 'Floods',
  ice: 'Sea & lake ice',
  dust: 'Dust & haze',
  drought: 'Drought',
  heat: 'Temperature extremes',
  landslide: 'Landslides',
  snow: 'Snow',
  other: 'Other',
}

function hotspots(topo: Topology | null, news: Record<string, NewsItem[]>) {
  if (!topo) return []
  const headlines = Object.values(news).flat()
  const seen = new Set<string>()
  const unique = headlines.filter((h) => (seen.has(h.title) ? false : (seen.add(h.title), true)))
  const fc = feature(topo, topo.objects.countries as any) as any
  const out: Extract<Marker, { kind: 'hotspot' }>[] = []
  for (const f of fc.features) {
    const name = f.properties.name as string
    if (name === 'United States of America' || name === 'Antarctica') continue
    const re = new RegExp(`\\b(${(ALIASES[name] ?? [name]).join('|')})`)
    const hits = unique.filter((h) => re.test(h.title))
    if (!hits.length) continue
    let [lon, lat] = geoCentroid(f)
    if (name === 'Russia') [lon, lat] = [60, 58]
    if (name === 'France') [lon, lat] = [2.4, 46.6]
    if (name === 'Canada') [lon, lat] = [-100, 58]
    out.push({ kind: 'hotspot', id: `news:${name}`, lat, lon, count: hits.length, label: `${name} · ${hits.length} ${hits.length === 1 ? 'headline' : 'headlines'}`, data: { name, hits } })
  }
  return out.sort((a, b) => b.count - a.count).slice(0, 14)
}

export function Earth({ active }: { active: boolean }) {
  const [world, setWorld] = useState<World | null>(null)
  const [topo, setTopo] = useState<Topology | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [layers, setLayers] = useState<Layers>({ quakes: true, events: true, hotspots: true, iss: true, night: true })
  const [selected, setSelected] = useState<Marker | null>(null)
  const [focus, setFocus] = useState<[number, number] | null>(null)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    loadTopo().then(setTopo).catch(() => {})
  }, [])

  useEffect(() => {
    if (!active) return
    const load = () =>
      getJSON<World>('/api/world')
        .then((w) => {
          setWorld(w)
          setError(null)
        })
        .catch((e) => setError(String(e)))
    load()
    const feeds = setInterval(load, 5 * 60_000)
    const station = setInterval(
      () => getJSON<World['iss']>('/api/world/iss').then((iss) => setWorld((w) => (w ? { ...w, iss } : w))).catch(() => {}),
      60_000,
    )
    const clock = setInterval(() => setNow(new Date()), 1000)
    return () => {
      clearInterval(feeds)
      clearInterval(station)
      clearInterval(clock)
    }
  }, [active])

  const markers = useMemo<Marker[]>(() => {
    if (!world) return []
    const out: Marker[] = []
    for (const q of world.quakes.items)
      out.push({ kind: 'quake', id: q.id, lat: q.lat, lon: q.lon, mag: q.mag, label: `M${q.mag.toFixed(1)} · ${q.place}`, data: q })
    for (const e of world.events.items)
      out.push({ kind: 'event', id: e.id, lat: e.lat, lon: e.lon, sub: e.kind, label: e.title, data: e })
    for (const s of world.storms.items)
      out.push({ kind: 'storm', id: s.id, lat: s.lat, lon: s.lon, label: `${s.kind} ${s.name} · ${s.wind_mph} mph`, data: s })
    out.push(...hotspots(topo, world.news))
    if (world.iss.now)
      out.push({ kind: 'iss', id: 'iss', lat: world.iss.now.lat, lon: world.iss.now.lon, label: `ISS · ${world.iss.now.altitude_km} km · ${world.iss.now.velocity_kmh.toLocaleString()} km/h`, data: world.iss.now })
    return out
  }, [world, topo])

  /* ── Voice / command bus: fly to a place by name ── */
  const topoRef = useRef<Topology | null>(null)
  topoRef.current = topo
  useEffect(
    () =>
      handle('focus_globe', async (c) => {
        const place = c.place?.trim()
        if (!place) return { ok: false, message: 'Where should I fly to?' }
        if (!window.location.hash.startsWith('#earth')) go('earth')
        const hit = (await locate(place, topoRef.current ?? (await loadTopo().catch(() => null)))) ?? null
        if (!hit) return { ok: false, message: `I couldn't find "${place}" on the map.` }
        setSelected(null)
        setFocus([hit.lat, hit.lon])
        return { ok: true, message: `Flying to ${hit.name}`, data: hit }
      }),
    [],
  )

  const pick = (m: Marker | null) => {
    setSelected(m)
    if (m) setFocus([m.lat, m.lon])
  }

  const toggle = (k: keyof Layers) => setLayers((l) => ({ ...l, [k]: !l[k] }))
  const spots = markers.filter((m) => m.kind === 'hotspot') as Extract<Marker, { kind: 'hotspot' }>[]
  const strongest = markers.filter((m) => m.kind === 'quake').slice(0, 5)
  const fires = markers.filter((m) => m.kind === 'event' && (m as any).sub === 'wildfire')
  const bigFires = [...fires]
    .sort((a, b) => ((b.data as EonetEvent).magnitude ?? 0) - ((a.data as EonetEvent).magnitude ?? 0))
    .slice(0, 4)

  return (
    <div className="relative h-full min-h-[560px] overflow-hidden rounded-[22px] bg-[#05080f] ring-1 ring-line">
      {active && (
        <Globe
          markers={markers}
          track={world?.iss.track ?? []}
          layers={layers}
          selected={selected}
          focus={focus}
          onSelect={pick}
          className="absolute inset-0 md:right-[346px]"
        />
      )}

      {/* Title and clock */}
      <div className="pointer-events-none absolute top-5 left-5 text-white">
        <div className="flex items-center gap-2 text-[12px] font-[500] text-white/55">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
          </span>
          Live · {now.toUTCString().slice(17, 25)} UTC
        </div>
        <div className="mt-1 text-[24px] font-[560] tracking-[-0.03em]">The world right now</div>
        <div className="text-[12.5px] text-white/50">
          {world
            ? `${world.quakes.count} earthquakes · ${world.events.count} NASA events · ${spots.length} countries in the news`
            : error
              ? 'Feeds unavailable'
              : 'Reading USGS, NASA, NHC and the wires…'}
        </div>
      </div>

      {/* Layers */}
      <div className="absolute bottom-5 left-5 flex flex-wrap gap-1.5">
        <Chip on={layers.quakes} onClick={() => toggle('quakes')} icon={<Activity size={13} />} label="Earthquakes" n={world?.quakes.count} color="#f97316" />
        <Chip on={layers.events} onClick={() => toggle('events')} icon={<Flame size={13} />} label="NASA events" n={world?.events.count} color="#ff7a1a" />
        <Chip on={layers.hotspots} onClick={() => toggle('hotspots')} icon={<Newspaper size={13} />} label="Headlines" n={spots.length} color="#818cf8" />
        <Chip on={layers.iss} onClick={() => toggle('iss')} icon={<Satellite size={13} />} label="Space station" color="#fde68a" />
        <Chip on={layers.night} onClick={() => toggle('night')} icon={<Moon size={13} />} label="Day & night" color="#94a3b8" />
      </div>

      {/* Side panel */}
      <aside className="scroll-thin absolute top-4 right-4 bottom-4 hidden w-[330px] overflow-y-auto rounded-[18px] bg-[#0b1120]/80 p-4 text-white ring-1 ring-white/10 backdrop-blur-md md:block">
        {selected ? (
          <Detail m={selected} onClose={() => setSelected(null)} />
        ) : (
          <Overview
            world={world}
            spots={spots}
            strongest={strongest}
            bigFires={bigFires}
            onPick={pick}
          />
        )}
      </aside>

      {/* Phone: the selection as a sheet */}
      {selected && (
        <div className="absolute inset-x-3 bottom-16 rounded-2xl bg-[#0b1120]/90 p-4 text-white ring-1 ring-white/10 backdrop-blur md:hidden">
          <Detail m={selected} onClose={() => setSelected(null)} />
        </div>
      )}
    </div>
  )
}

function Chip({ on, onClick, icon, label, n, color }: { on: boolean; onClick: () => void; icon: React.ReactNode; label: string; n?: number; color: string }) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-[500] ring-1 backdrop-blur transition-colors',
        on ? 'bg-white/12 text-white ring-white/20' : 'bg-black/30 text-white/40 ring-white/5',
      )}
    >
      <span style={{ color: on ? color : undefined }}>{icon}</span>
      {label}
      {n != null && <span className="text-white/50 tnum">{n}</span>}
    </button>
  )
}

function Overview({
  world,
  spots,
  strongest,
  bigFires,
  onPick,
}: {
  world: World | null
  spots: Extract<Marker, { kind: 'hotspot' }>[]
  strongest: Marker[]
  bigFires: Marker[]
  onPick: (m: Marker) => void
}) {
  if (!world) {
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-xl bg-white/5" />
        ))}
      </div>
    )
  }
  const iss = world.iss.now
  return (
    <div className="space-y-5">
      <Section title="Where the headlines point" icon={<Newspaper size={13} />}>
        {spots.slice(0, 6).map((s) => (
          <Row key={s.id} onClick={() => onPick(s)} dot="#818cf8" title={s.data.name} meta={`${s.count} ${s.count === 1 ? 'story' : 'stories'}`} bar={s.count / (spots[0]?.count || 1)} />
        ))}
        {!spots.length && <p className="text-[12.5px] text-white/40">No foreign country leads the wires right now.</p>}
      </Section>

      <Section title="Strongest earthquakes" icon={<Activity size={13} />}>
        {strongest.map((q) => (
          <Row key={q.id} onClick={() => onPick(q)} dot={quakeColor((q as any).mag)} title={`M${(q as any).mag.toFixed(1)}`} meta={(q.data as Quake).place} sub={timeAgo((q.data as Quake).time)} />
        ))}
      </Section>

      <Section title="NASA is tracking" icon={<Flame size={13} />}>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(world.events.by_kind)
            .sort((a, b) => b[1] - a[1])
            .map(([k, n]) => (
              <span key={k} className="flex items-center gap-1.5 rounded-full bg-white/6 px-2.5 py-1 text-[12px]">
                <span className="h-2 w-2 rounded-full" style={{ background: EVENT_COLOR[k] ?? EVENT_COLOR.other }} />
                {KIND_LABEL[k] ?? k} <span className="text-white/45 tnum">{n}</span>
              </span>
            ))}
        </div>
        <div className="mt-2 space-y-0.5">
          {bigFires.map((f) => (
            <Row key={f.id} onClick={() => onPick(f)} dot={EVENT_COLOR.wildfire} title={(f.data as EonetEvent).title.replace(/^Wildfire\s*/i, '')} meta={(f.data as EonetEvent).magnitude ? `${Math.round((f.data as EonetEvent).magnitude!).toLocaleString()} ${(f.data as EonetEvent).unit ?? ''}` : ''} />
          ))}
        </div>
      </Section>

      {world.storms.items.length > 0 && (
        <Section title="Tropical cyclones" icon={<Waves size={13} />}>
          {world.storms.items.map((s) => (
            <Row key={s.id} onClick={() => onPick({ kind: 'storm', id: s.id, lat: s.lat, lon: s.lon, label: s.name, data: s })} dot="#38bdf8" title={`${s.kind} ${s.name}`} meta={`${s.wind_mph} mph`} />
          ))}
        </Section>
      )}

      {iss && (
        <Section title="International Space Station" icon={<Orbit size={13} />}>
          <button
            onClick={() => onPick({ kind: 'iss', id: 'iss', lat: iss.lat, lon: iss.lon, label: 'ISS', data: iss })}
            className="w-full rounded-xl bg-white/5 px-3 py-2.5 text-left hover:bg-white/10"
          >
            <div className="text-[13px] font-[520]">
              {iss.lat.toFixed(1)}°, {iss.lon.toFixed(1)}° · {iss.altitude_km} km up
            </div>
            <div className="text-[12px] text-white/50">
              {iss.velocity_kmh.toLocaleString()} km/h · {iss.visibility === 'daylight' ? 'in sunlight' : "in Earth's shadow"} · one orbit every ~93 min
            </div>
          </button>
        </Section>
      )}
      <p className="text-[11px] leading-relaxed text-white/30">
        USGS · NASA · NHC · ISS · News
      </p>
    </div>
  )
}

function Section({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-[600] tracking-wide text-white/45 uppercase">
        {icon} {title}
      </div>
      {children}
    </section>
  )
}

function Row({ onClick, dot, title, meta, sub, bar }: { onClick: () => void; dot: string; title: string; meta?: string; sub?: string; bar?: number }) {
  return (
    <button onClick={onClick} className="group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/8">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot, boxShadow: `0 0 8px ${dot}` }} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px]">
          <span className="font-[540]">{title}</span> {meta && <span className="text-white/55">{meta}</span>}
        </span>
        {bar != null && (
          <span className="mt-1 block h-1 rounded-full bg-white/8">
            <span className="block h-1 rounded-full bg-indigo-400" style={{ width: `${Math.max(8, bar * 100)}%` }} />
          </span>
        )}
      </span>
      {sub && <span className="shrink-0 text-[11.5px] text-white/40">{sub}</span>}
    </button>
  )
}

/* ── One selected thing, and the question it puts to the council ───────────── */

function question(m: Marker): string {
  switch (m.kind) {
    case 'quake': {
      const q = m.data as Quake
      return `A magnitude ${q.mag.toFixed(1)} earthquake struck ${q.place} (depth ${q.depth} km${q.tsunami ? ', tsunami flag raised' : ''}). Does the United States need to act — aid, evacuation of Americans, military assistance, or market and supply-chain measures?`
    }
    case 'event': {
      const e = m.data as EonetEvent
      return `NASA is tracking: ${e.title}${e.magnitude ? ` (${Math.round(e.magnitude).toLocaleString()} ${e.unit ?? ''})` : ''}. What, if anything, should the federal government do about it in the next 72 hours?`
    }
    case 'hotspot': {
      const { name, hits } = m.data as { name: string; hits: NewsItem[] }
      return `${name} is in ${hits.length} of today's headlines, including: ${hits.slice(0, 3).map((h) => `"${h.title}"`).join('; ')}. What is happening, and what should the President do?`
    }
    case 'storm': {
      const s = m.data as Storm
      return `${s.kind} ${s.name} has ${s.wind_mph} mph winds at ${s.lat}, ${s.lon}, moving ${s.speed_mph} mph. What should the federal government do now?`
    }
    case 'iss':
      return 'What are the biggest threats to U.S. assets in space right now, and what should the President do about them?'
  }
}

function Detail({ m, onClose }: { m: Marker; onClose: () => void }) {
  const brief = () => {
    sessionStorage.setItem('resolute:seed', question(m))
    go('council')
  }
  let head: { color: string; kicker: string; title: string; facts: [string, string][]; link?: string | null; body?: React.ReactNode }
  switch (m.kind) {
    case 'quake': {
      const q = m.data as Quake
      head = {
        color: quakeColor(q.mag),
        kicker: 'Earthquake · USGS',
        title: `M${q.mag.toFixed(1)} · ${q.place}`,
        facts: [
          ['When', timeAgo(q.time)],
          ['Depth', `${q.depth} km`],
          ['Tsunami flag', q.tsunami ? 'Yes' : 'No'],
          ['PAGER alert', q.alert ? q.alert.toUpperCase() : 'None'],
          ['Location', `${q.lat.toFixed(2)}°, ${q.lon.toFixed(2)}°`],
        ],
        link: q.url,
      }
      break
    }
    case 'event': {
      const e = m.data as EonetEvent
      head = {
        color: EVENT_COLOR[e.kind] ?? EVENT_COLOR.other,
        kicker: `${e.category} · NASA EONET`,
        title: e.title,
        facts: [
          ['Last observed', timeAgo(e.date)],
          ...(e.magnitude ? ([['Size', `${Math.round(e.magnitude).toLocaleString()} ${e.unit ?? ''}`]] as [string, string][]) : []),
          ['Location', `${e.lat.toFixed(2)}°, ${e.lon.toFixed(2)}°`],
        ],
        link: e.source,
      }
      break
    }
    case 'hotspot': {
      const { name, hits } = m.data as { name: string; hits: NewsItem[] }
      head = {
        color: '#818cf8',
        kicker: 'In the news',
        title: name,
        facts: [['Headlines today', String(hits.length)]],
        body: (
          <div className="mt-3 space-y-1.5">
            {hits.slice(0, 6).map((h) => (
              <a key={h.url} href={h.url} target="_blank" rel="noreferrer" className="block rounded-lg bg-white/5 px-3 py-2 text-[12.5px] leading-snug hover:bg-white/10">
                {h.title}
                <span className="mt-0.5 block text-[11px] text-white/40">
                  {h.source} · {timeAgo(h.published)}
                </span>
              </a>
            ))}
          </div>
        ),
      }
      break
    }
    case 'storm': {
      const s = m.data as Storm
      head = { color: '#38bdf8', kicker: `${s.basin} · NHC`, title: `${s.kind} ${s.name}`, facts: [['Winds', `${s.wind_mph} mph`], ['Moving', `${s.speed_mph} mph`], ['Position', `${s.lat}, ${s.lon}`]] }
      break
    }
    case 'iss': {
      const s = m.data as Station
      head = {
        color: '#fde68a',
        kicker: 'Spacecraft · live',
        title: 'International Space Station',
        facts: [
          ['Altitude', `${s.altitude_km} km`],
          ['Speed', `${s.velocity_kmh.toLocaleString()} km/h`],
          ['Over', `${s.lat.toFixed(2)}°, ${s.lon.toFixed(2)}°`],
          ['Light', s.visibility === 'daylight' ? 'In sunlight' : "In Earth's shadow"],
        ],
        
      }
      break
    }
  }
  const distance = Math.round(haversine(DC, [m.lat, m.lon]))
  return (
    <div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11.5px] font-[600] tracking-wide text-white/50 uppercase">
            <span className="h-2 w-2 rounded-full" style={{ background: head.color, boxShadow: `0 0 10px ${head.color}` }} />
            {head.kicker}
          </div>
          <h3 className="mt-1.5 text-[18px] leading-tight font-[560] tracking-[-0.02em]">{head.title}</h3>
        </div>
        <button onClick={onClose} aria-label="Close" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-white/10">
          <X size={15} />
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        {head.facts.map(([k, v]) => (
          <div key={k} className="rounded-lg bg-white/5 px-2.5 py-2">
            <dt className="text-[11px] text-white/45">{k}</dt>
            <dd className="text-[13px] font-[520]">{v}</dd>
          </div>
        ))}
        {m.kind !== 'iss' && (
          <div className="rounded-lg bg-white/5 px-2.5 py-2">
            <dt className="text-[11px] text-white/45">From Washington</dt>
            <dd className="text-[13px] font-[520] tnum">{distance.toLocaleString()} km</dd>
          </div>
        )}
      </dl>
      {head.body}
      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={brief} className="flex h-9 items-center gap-1.5 rounded-full bg-white px-3.5 text-[13px] font-[540] text-ink hover:bg-white/90">
          <Users size={14} strokeWidth={1.75} /> Brief the council
        </button>
        {head.link && (
          <a href={head.link} target="_blank" rel="noreferrer" className="flex h-9 items-center gap-1 rounded-full bg-white/10 px-3 text-[12.5px] text-white/80 hover:bg-white/15">
            Source <ArrowUpRight size={13} />
          </a>
        )}
      </div>

    </div>
  )
}

function haversine(a: [number, number], b: [number, number]) {
  const R = 6371
  const dLat = ((b[0] - a[0]) * Math.PI) / 180
  const dLon = ((b[1] - a[1]) * Math.PI) / 180
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(x))
}

/** A place name → coordinates: a country on the map first (names and aliases), then Open-Meteo geocoding. */
async function locate(place: string, topo: Topology | null): Promise<{ name: string; lat: number; lon: number } | null> {
  const q = place.toLowerCase().replace(/^the\s+/, '').trim()
  if (topo) {
    const fc = feature(topo, topo.objects.countries as any) as any
    const usa = /^(us|u\.s\.|usa|united states|america)$/.test(q)
    for (const f of fc.features) {
      const name = f.properties.name as string
      const aliases = (ALIASES[name] ?? []).map((a) => a.toLowerCase().replace(/\\b/g, ''))
      if ((usa && name === 'United States of America') || name.toLowerCase() === q || aliases.some((a) => a === q)) {
        let [lon, lat] = geoCentroid(f)
        if (name === 'Russia') [lon, lat] = [60, 58]
        if (name === 'France') [lon, lat] = [2.4, 46.6]
        if (name === 'Canada') [lon, lat] = [-100, 58]
        if (name === 'United States of America') [lon, lat] = [-98.5, 39.5]
        return { name, lat, lon }
      }
    }
  }
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=en`)
    const d = await r.json()
    const g = d?.results?.[0]
    if (g) return { name: [g.name, g.admin1, g.country].filter(Boolean).filter((x: string, i: number, a: string[]) => a.indexOf(x) === i).join(', '), lat: g.latitude, lon: g.longitude }
  } catch {
    /* offline: fall through */
  }
  return null
}
