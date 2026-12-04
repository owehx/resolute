/**
 * City Lab: a real U.S. neighborhood as a 3D twin, built live from OpenStreetMap and a
 * digital elevation model. Run a storm surge, a grid failure or a hazardous release on
 * it, read off who is affected, and hand the numbers to the council as a decision.
 */
import { AlertTriangle, Building2, Droplets, Loader2, MapPin, Pause, Play, RotateCw, Search, Users, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CityScene, type Mode } from '../components/city/CityScene'
import { congestion, type Live, type Plane } from '../components/city/LiveLayers'
import {
  FACILITY,
  HAZARD,
  blackoutQuestion,
  floodQuestion,
  fmt,
  hazardQuestion,
  loadCity,
  loadPresets,
  onMap,
  searchPlaces,
  simulateBlackout,
  simulateFlood,
  simulateHazard,
  type CityModel,
  type HazardKind,
  type Place,
  type Preset,
} from '../components/city/model'
import { Card, Pill, Segmented, cx } from '../components/ui'

const SURGES = [
  { label: 'King tide', m: 0.6 },
  { label: 'Isabel 2003', m: 2.4 },
  { label: 'Cat 3 surge', m: 3.5 },
  { label: 'Sandy 2012', m: 4.2 },
  { label: 'Cat 5 surge', m: 6 },
]

type Where = { key: string; label: string; area: string; blurb?: string; req: Parameters<typeof loadCity>[0]; cached?: boolean }

function remembered(): string | null {
  try {
    return localStorage.getItem('resolute:city')
  } catch {
    return null
  }
}

export function CityLab({ active }: { active: boolean }) {
  const [presets, setPresets] = useState<Preset[]>([])
  const [where, setWhere] = useState<Where | null>(null)
  const [model, setModel] = useState<CityModel | null>(null)
  const [loading, setLoading] = useState<{ since: number; cached: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [, tick] = useState(0)

  const [mode, setMode] = useState<Mode>('flood')
  const [level, setLevel] = useState(2.4)
  const [playing, setPlaying] = useState(false)
  const [chosen, setChosen] = useState<number[]>([])
  const [cascade, setCascade] = useState(true)
  const [blackoutStarted, setBlackoutStarted] = useState(0)
  const [hazardKind, setHazardKind] = useState<HazardKind>('chemical')
  const [radius, setRadius] = useState(HAZARD.chemical.defaultR)
  const [at, setAt] = useState<[number, number] | null>(null)
  const abort = useRef<AbortController | null>(null)
  const [live, setLive] = useState<Live | null>(null)
  const [planes, setPlanes] = useState<{ list: Plane[]; at: number }>({ list: [], at: 0 })
  const [layers, setLayers] = useState<Layers>({ traffic: true, air: true, weather: true, night: 'auto' })

  // Live weather + traffic (60 s) and aircraft (12 s) around the open city.
  useEffect(() => {
    if (!model || !active) return
    const [lat, lon] = model.center
    let gone = false
    const getLive = () =>
      fetch(`/api/city/live?lat=${lat}&lon=${lon}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => !gone && d && setLive(d))
        .catch(() => {})
    const getAir = () =>
      fetch(`/api/city/air?lat=${lat}&lon=${lon}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => !gone && d?.planes && setPlanes({ list: d.planes.filter((x: Plane) => !x.on_ground), at: performance.now() }))
        .catch(() => {})
    setLive(null)
    setPlanes({ list: [], at: 0 })
    getLive()
    getAir()
    const a = setInterval(getLive, 60_000)
    const b = setInterval(getAir, 12_000)
    return () => {
      gone = true
      clearInterval(a)
      clearInterval(b)
    }
  }, [model, active])

  const wx = live?.weather
  const mph = live?.traffic.live && live.traffic.avg_mph ? live.traffic.avg_mph : Math.round(32 - 22 * congestion(wx?.local_time))
  const night = layers.night === 'on' || (layers.night === 'auto' && wx ? !wx.is_day : false)
  // City streets: the time-of-day model, pulled toward what the live sensors measure.
  const modelCong = congestion(wx?.local_time)
  const streetCong = live?.traffic.live && live.traffic.avg_mph ? 0.5 * modelCong + 0.5 * Math.min(1, Math.max(0, 1 - live.traffic.avg_mph / 60)) : modelCong
  const liveLine = live
    ? ` Right now: ${wx ? `${Math.round(wx.temp_f ?? 0)}°F, ${wx.conditions.toLowerCase()}; ` : ''}traffic averaging ${Math.round(mph)} mph (${live.traffic.live ? live.traffic.source : 'modeled'})${live.traffic.incidents?.length ? `; ${live.traffic.incidents.length} active road incidents nearby (closest: ${live.traffic.incidents[0].label.toLowerCase()} ${(live.traffic.incidents[0].d / 1609).toFixed(1)} mi away)` : ''}${live.traffic.signs?.[0] ? `; overhead signs read "${live.traffic.signs[0].text}"` : ''}${live.bikes ? `; ${live.bikes.bikes} bikeshare bikes at ${live.bikes.docks.length} nearby docks` : ''}${planes.list.length ? `; ${planes.list.length} aircraft overhead` : ''}.`
    : ''

  // Presets, then the last city (or Baltimore).
  useEffect(() => {
    if (!active || presets.length) return
    loadPresets()
      .then((ps) => {
        setPresets(ps)
        if (!where) {
          const p = ps.find((x) => x.id === remembered()) ?? ps[0]
          if (p) open(fromPreset(p))
        }
      })
      .catch(() => setError('Could not reach the server.'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // A clock for the loading messages.
  useEffect(() => {
    if (!loading) return
    const t = setInterval(() => tick((n) => n + 1), 500)
    return () => clearInterval(t)
  }, [loading])

  const fromPreset = (p: Preset): Where => ({
    key: p.id,
    label: `${p.name}, ${p.state}`,
    area: p.area,
    blurb: p.blurb,
    req: { preset: p.id },
    cached: p.cached,
  })

  const open = async (w: Where) => {
    abort.current?.abort()
    const ctrl = new AbortController()
    abort.current = ctrl
    setWhere(w)
    setError(null)
    setModel(null)
    setLoading({ since: Date.now(), cached: !!w.cached })
    try {
      const m = await loadCity(w.req, ctrl.signal)
      setModel(m)
      setChosen([])
      setAt(null)
      setPresets((ps) => ps.map((p) => (p.id === w.key ? { ...p, cached: true } : p)))
      try {
        if ('preset' in w.req) localStorage.setItem('resolute:city', w.key)
      } catch {
        /* storage blocked */
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(String(e?.message ?? e))
    } finally {
      if (abort.current === ctrl) setLoading(null)
    }
  }

  // Default hazard spot: the busiest building near the middle.
  useEffect(() => {
    if (!model || at) return
    let best: [number, number] = [0, 0]
    let score = -1
    for (const b of model.buildings) {
      const s = b[2] / (1 + Math.hypot(b[6], b[7]) / 150)
      if (s > score) {
        score = s
        best = [b[6], b[7]]
      }
    }
    setAt(best)
  }, [model, at])

  // Play the surge: 0 → the chosen level over ~3.5 s.
  const playTarget = useRef(level)
  useEffect(() => {
    if (!playing) return
    const start = performance.now()
    const target = playTarget.current
    let raf = 0
    const step = (now: number) => {
      const k = Math.min((now - start) / 3500, 1)
      setLevel(+(target * (1 - Math.pow(1 - k, 2))).toFixed(2))
      if (k < 1) raf = requestAnimationFrame(step)
      else setPlaying(false)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  const flood = useMemo(() => (model ? simulateFlood(model, level) : null), [model, level])
  const blackout = useMemo(() => (model ? simulateBlackout(model, chosen, cascade) : null), [model, chosen, cascade])
  const hazard = useMemo(() => (model && at ? simulateHazard(model, at, radius) : null), [model, at, radius])

  const toggleSub = (i: number) => {
    setChosen((c) => (c.includes(i) ? c.filter((x) => x !== i) : [...c, i]))
    setBlackoutStarted(performance.now())
  }

  const brief = () => {
    if (!model) return
    const q =
      mode === 'flood' && flood
        ? floodQuestion(model, flood)
        : mode === 'blackout' && blackout
          ? blackoutQuestion(model, blackout)
          : hazard
            ? hazardQuestion(model, hazard, hazardKind)
            : ''
    if (!q) return
    sessionStorage.setItem('resolute:seed', q + liveLine)
    window.location.hash = 'council'
  }

  const affected =
    mode === 'flood' ? (flood?.buildings ?? 0) : mode === 'blackout' ? (blackout?.buildings ?? 0) : (hazard?.buildings ?? 0)

  return (
    <div className="flex flex-col gap-3 pb-2 lg:h-[calc(100dvh-132px)] lg:min-h-[640px]">
      <CityBar presets={presets} current={where?.key ?? null} onPick={open} busy={!!loading} />

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[350px_minmax(0,1fr)]">
        {/* Controls */}
        <aside className="scroll-thin order-2 min-h-0 space-y-3 overflow-y-auto lg:order-1 lg:pr-1">
          <Card className="px-5 py-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[12px] font-[500] text-accent">{where?.area ?? 'City twin'}</div>
                <div className="truncate text-[19px] font-[560] tracking-[-0.02em]">{where?.label ?? 'Choose a city'}</div>
              </div>
              {model && <Pill tone="good">Live data</Pill>}
            </div>
            {where?.blurb && <p className="mt-1.5 text-[12.5px] leading-snug text-ink-2">{where.blurb}</p>}
            {model && (
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Mini label="Buildings" value={model.stats.buildings.toLocaleString()} />
                <Mini label="People (est.)" value={fmt(model.stats.people)} />
                <Mini label="Tallest" value={`${Math.round(model.stats.tallest)} m`} />
              </div>
            )}
          </Card>

          <Card className="px-4 py-4">
            <Segmented<Mode>
              value={mode}
              onChange={(m) => {
                setMode(m)
                if (m === 'blackout') setBlackoutStarted(performance.now())
              }}
              options={[
                { value: 'flood', label: 'Storm surge' },
                { value: 'blackout', label: 'Grid failure' },
                { value: 'hazard', label: 'Hazard zone' },
              ]}
            />

            {mode === 'flood' && (
              <div className="mt-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-[13px] font-[520]">Water level</span>
                  <span className="text-[22px] font-[560] tracking-[-0.02em] tnum">{level.toFixed(1)} m</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={0.1}
                  value={level}
                  onChange={(e) => {
                    setPlaying(false)
                    setLevel(+e.target.value)
                  }}
                  className="mt-2 w-full accent-[#2c7bc0]"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {SURGES.map((s) => (
                    <button
                      key={s.label}
                      onClick={() => {
                        playTarget.current = s.m
                        setPlaying(true)
                      }}
                      className={cx(
                        'rounded-full px-2.5 py-1 text-[11.5px] font-[500] transition-colors',
                        Math.abs(level - s.m) < 0.05 ? 'bg-[#2c7bc0] text-white' : 'bg-soft text-ink-2 hover:text-ink',
                      )}
                    >
                      {s.label} · {s.m} m
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => {
                    if (playing) return setPlaying(false)
                    playTarget.current = level > 0.2 ? level : 3.5
                    setPlaying(true)
                  }}
                  className="mt-3 flex h-8 items-center gap-1.5 rounded-full bg-soft px-3 text-[12.5px] font-[500] text-ink-2 hover:text-ink"
                >
                  {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause' : 'Play the surge rising'}
                </button>
              </div>
            )}

            {mode === 'blackout' && model && (
              <div className="mt-4">
                <div className="text-[13px] font-[520]">Knock out substations</div>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  Click them on the map or here. Each building is fed by its nearest substation.
                  {model.substations_estimated && ' (No substation data for this city — zones are estimated.)'}
                </p>
                <div className="scroll-thin mt-2 max-h-[190px] space-y-1 overflow-y-auto">
                  {model.substations
                    .map((s, i) => ({ s, i }))
                    .sort((a, b) => b.s[5] - a.s[5])
                    .map(({ s, i }) => {
                      const on = chosen.includes(i)
                      const tripped = blackout?.cascaded.includes(i)
                      return (
                        <button
                          key={i}
                          onClick={() => toggleSub(i)}
                          className={cx(
                            'flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                            on ? 'bg-bad-soft text-bad' : tripped ? 'bg-warn-soft text-warn' : 'bg-soft hover:bg-[#ededef]',
                          )}
                        >
                          <Zap size={13} strokeWidth={2} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {s[0] || `Substation ${i + 1}`}
                            {!onMap(model, s[1], s[2]) && <span className="text-ink-3"> · off map</span>}
                          </span>
                          <span className="shrink-0 text-[11.5px] tnum opacity-75">{s[5] ? `~${fmt(s[5])}` : '—'}</span>
                        </button>
                      )
                    })}
                </div>
                <label className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={cascade}
                    onChange={(e) => {
                      setCascade(e.target.checked)
                      setBlackoutStarted(performance.now())
                    }}
                    className="accent-[#e5484d]"
                  />
                  Cascade: shifted load can overload a neighbour
                </label>
                {chosen.length > 0 && (
                  <button
                    onClick={() => setChosen([])}
                    className="mt-2 flex h-8 items-center gap-1.5 rounded-full bg-soft px-3 text-[12.5px] font-[500] text-ink-2 hover:text-ink"
                  >
                    <RotateCw size={13} /> Restore power
                  </button>
                )}
              </div>
            )}

            {mode === 'hazard' && (
              <div className="mt-4">
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(HAZARD) as HazardKind[]).map((k) => (
                    <button
                      key={k}
                      onClick={() => {
                        setHazardKind(k)
                        setRadius(HAZARD[k].defaultR)
                      }}
                      className={cx(
                        'rounded-full px-2.5 py-1 text-[12px] font-[500]',
                        hazardKind === k ? 'text-white' : 'bg-soft text-ink-2 hover:text-ink',
                      )}
                      style={hazardKind === k ? { background: HAZARD[k].color } : undefined}
                    >
                      {HAZARD[k].label}
                    </button>
                  ))}
                </div>
                <div className="mt-3 flex items-baseline justify-between">
                  <span className="text-[13px] font-[520]">Evacuation radius</span>
                  <span className="text-[20px] font-[560] tnum">{radius} m</span>
                </div>
                <input
                  type="range"
                  min={80}
                  max={900}
                  step={10}
                  value={radius}
                  onChange={(e) => setRadius(+e.target.value)}
                  className="mt-2 w-full accent-[#e5484d]"
                />
                <p className="mt-1 flex items-center gap-1.5 text-[12px] text-ink-3">
                  <MapPin size={12} /> Click anywhere in the city to move the incident.
                </p>
              </div>
            )}
          </Card>

          {model && (
            <Results
              model={model}
              mode={mode}
              flood={flood}
              blackout={blackout}
              hazard={hazard}
              affected={affected}
              onBrief={brief}
            />
          )}

          {model && (
            <div className="space-y-0.5 px-1 pb-2 text-[11px] leading-snug text-ink-3">
              {model.sources.map((s) => (
                <div key={s}>{s}</div>
              ))}
              <div>Flooding uses a bathtub model on a ~100 m elevation grid: a first-order estimate, not a hydrodynamic forecast.</div>
            </div>
          )}
        </aside>

        {/* The twin */}
        <div className="relative order-1 h-[440px] min-h-0 lg:order-2 lg:h-auto">
          {model && active && (
            <LiveHud
              live={live}
              mph={mph}
              planes={planes.list.length}
              layers={layers}
              setLayers={setLayers}
              night={night}
            />
          )}
          {model && active ? (
            <CityScene
              model={model}
              mode={mode}
              waterLevel={level}
              flood={flood}
              blackout={blackout}
              blackoutStarted={blackoutStarted}
              hazard={hazard}
              hazardKind={hazardKind}
              onPick={mode === 'hazard' ? (x, y) => setAt([x, y]) : undefined}
              onSubstation={mode === 'blackout' ? toggleSub : undefined}
              live={{
                mph,
                traffic: layers.traffic,
                planes: planes.list,
                planesAt: planes.at,
                air: layers.air,
                night,
                congestion: streetCong,
                weatherOn: layers.weather,
                weather: wx ?? null,
                sensors: live?.traffic.sensors,
                incidents: live?.traffic.incidents,
                signs: live?.traffic.signs,
                links: live?.traffic.links,
                docks: live?.bikes?.docks,
              }}
            />
          ) : (
            <Placeholder loading={loading} error={error} where={where} onRetry={() => where && open(where)} />
          )}
        </div>
      </div>
    </div>
  )
}

/* ── Pieces ───────────────────────────────────────────────────────────────── */

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-soft px-2.5 py-2">
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="text-[15px] font-[560] tracking-[-0.01em] tnum">{value}</div>
    </div>
  )
}

function Big({ icon: Icon, label, value, tone }: { icon: typeof Users; label: string; value: string; tone: string }) {
  return (
    <div className="rounded-2xl px-3 py-2.5" style={{ background: `color-mix(in srgb, ${tone} 10%, white)` }}>
      <div className="flex items-center gap-1.5 text-[11.5px] font-[500]" style={{ color: tone }}>
        <Icon size={12} strokeWidth={2} /> {label}
      </div>
      <div className="mt-0.5 text-[22px] leading-tight font-[580] tracking-[-0.02em] tnum">{value}</div>
    </div>
  )
}

function Results({
  model,
  mode,
  flood,
  blackout,
  hazard,
  affected,
  onBrief,
}: {
  model: CityModel
  mode: Mode
  flood: ReturnType<typeof simulateFlood> | null
  blackout: ReturnType<typeof simulateBlackout> | null
  hazard: ReturnType<typeof simulateHazard> | null
  affected: number
  onBrief: () => void
}) {
  const share = (n: number) => `${Math.round((n / Math.max(model.stats.buildings, 1)) * 100)}% of the model`
  return (
    <Card className="px-4 py-4">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-[13.5px] font-[560]">What the simulation shows</span>
        {affected > 0 && <Pill tone="bad">{share(affected)}</Pill>}
      </div>

      {mode === 'flood' && flood && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Big icon={Building2} label="Buildings flooded" value={flood.buildings.toLocaleString()} tone="#1e4fd6" />
            <Big icon={Users} label="People affected" value={`~${fmt(flood.people)}`} tone="#1e4fd6" />
          </div>
          <div className="mt-2 text-[12.5px] text-ink-2">
            {flood.buildings ? `Deepest water at a door: ${flood.deepest.toFixed(1)} m.` : 'Dry at this level. Raise the water.'}
          </div>
          <FacilityList title="Critical sites underwater" items={flood.facilities.map((x) => ({ f: x.f, note: `${x.depth.toFixed(1)} m` }))} />
        </>
      )}

      {mode === 'blackout' && blackout && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Big icon={Building2} label="Buildings dark" value={blackout.buildings.toLocaleString()} tone="#e5484d" />
            <Big icon={Users} label="Without power" value={`~${fmt(blackout.people)}`} tone="#e5484d" />
          </div>
          <div className="mt-2 text-[12.5px] text-ink-2">
            {blackout.failed.length
              ? `${blackout.failed.length} substation${blackout.failed.length === 1 ? '' : 's'} down${blackout.cascaded.length ? `, ${blackout.cascaded.length} from overload` : ''}.`
              : 'Every substation is up. Knock one out.'}
          </div>
          <FacilityList title="Hospitals on backup generators" items={blackout.hospitals.map((f) => ({ f, note: 'backup' }))} />
        </>
      )}

      {mode === 'hazard' && hazard && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Big icon={Building2} label="Buildings to clear" value={hazard.buildings.toLocaleString()} tone="#e5484d" />
            <Big icon={Users} label="People to move" value={`~${fmt(hazard.people)}`} tone="#e5484d" />
          </div>
          {hazard.landmark && <div className="mt-2 text-[12.5px] text-ink-2">Near {hazard.landmark}.</div>}
          <FacilityList title="Nearest hospitals outside the zone" items={hazard.hospitals.map((x) => ({ f: x.f, note: `${(x.d / 1000).toFixed(1)} km` }))} />
          <FacilityList title="Where people go (schools, shelters)" items={hazard.muster.map((x) => ({ f: x.f, note: `${(x.d / 1000).toFixed(1)} km` }))} />
        </>
      )}

      <button
        onClick={onBrief}
        disabled={!affected}
        className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-full bg-ink text-[13.5px] font-[520] text-white transition-opacity hover:opacity-90 disabled:opacity-25"
      >
        <Users size={15} strokeWidth={1.75} /> Brief the council on this
      </button>
      <p className="mt-1.5 text-center text-[11.5px] text-ink-3">The numbers go to the Cabinet as a decision.</p>
    </Card>
  )
}

function FacilityList({ title, items }: { title: string; items: { f: CityModel['facilities'][number]; note: string }[] }) {
  if (!items.length) return null
  return (
    <div className="mt-3">
      <div className="mb-1 text-[11.5px] font-[500] text-ink-3">{title}</div>
      <div className="space-y-1">
        {items.slice(0, 6).map(({ f, note }, i) => (
          <div key={i} className="flex items-center gap-2 text-[12.5px]">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: FACILITY[f[0]]?.color ?? '#999' }} />
            <span className="min-w-0 flex-1 truncate">{f[1]}</span>
            <span className="shrink-0 text-ink-3 tnum">{note}</span>
          </div>
        ))}
        {items.length > 6 && <div className="text-[11.5px] text-ink-3">and {items.length - 6} more</div>}
      </div>
    </div>
  )
}

function Placeholder({
  loading,
  error,
  where,
  onRetry,
}: {
  loading: { since: number; cached: boolean } | null
  error: string | null
  where: Where | null
  onRetry: () => void
}) {
  const s = loading ? (Date.now() - loading.since) / 1000 : 0
  const line = !loading
    ? ''
    : loading.cached
      ? 'Opening the city twin…'
      : s < 3
        ? 'Pulling every building from OpenStreetMap…'
        : s < 7
          ? 'Sampling ground elevation (Copernicus DEM)…'
          : s < 30
            ? 'Finding substations and hospitals…'
            : 'The public map servers are busy — still trying mirrors…'
  return (
    <div className="flex h-full flex-col items-center justify-center rounded-[20px] bg-[#e9edf1] px-6 text-center ring-1 ring-line">
      {error ? (
        <>
          <AlertTriangle size={22} className="text-bad" />
          <div className="mt-3 text-[14px] font-[540]">Could not build {where?.label ?? 'this city'}</div>
          <p className="mt-1 max-w-[420px] text-[12.5px] text-ink-2">{error}</p>
          <button onClick={onRetry} className="mt-4 flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] text-white">
            <RotateCw size={13} /> Try again
          </button>
        </>
      ) : loading ? (
        <>
          <div className="relative flex h-16 w-16 items-center justify-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-accent/15" />
            <Building2 size={26} strokeWidth={1.5} className="text-accent" />
          </div>
          <div className="mt-4 text-[14.5px] font-[540]">Building {where?.label ?? 'the city'}</div>
          <p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <Loader2 size={13} className="animate-spin" /> {line}
          </p>
          {!loading.cached && <p className="mt-3 text-[11.5px] text-ink-3">First visit takes 10–60 s. After that it opens instantly.</p>}
        </>
      ) : (
        <>
          <Droplets size={22} className="text-ink-3" />
          <div className="mt-3 text-[14px] font-[540]">Pick a city above</div>
        </>
      )}
    </div>
  )
}

function CityBar({
  presets,
  current,
  onPick,
  busy,
}: {
  presets: Preset[]
  current: string | null
  onPick: (w: Where) => void
  busy: boolean
}) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Place[] | null>(null)
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults(null)
      return
    }
    const t = setTimeout(() => {
      setSearching(true)
      searchPlaces(q.trim())
        .then(setResults)
        .catch(() => setResults([]))
        .finally(() => setSearching(false))
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="scroll-thin flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5">
        {presets.map((p) => (
          <button
            key={p.id}
            disabled={busy && current === p.id}
            onClick={() =>
              onPick({ key: p.id, label: `${p.name}, ${p.state}`, area: p.area, blurb: p.blurb, req: { preset: p.id }, cached: p.cached })
            }
            className={cx(
              'flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] whitespace-nowrap transition-colors',
              current === p.id ? 'bg-ink font-[500] text-white' : 'bg-panel text-ink-2 ring-1 ring-line hover:text-ink',
            )}
            title={p.blurb}
          >
            {p.name}
            <span className={cx('text-[11.5px]', current === p.id ? 'text-white/60' : 'text-ink-3')}>{p.area.split(' & ')[0]}</span>
            {!p.cached && <span className={cx('h-1.5 w-1.5 rounded-full', current === p.id ? 'bg-white/50' : 'bg-[#c9c9ce]')} title="Not built yet" />}
          </button>
        ))}
      </div>
      <div className="relative w-full sm:w-[260px]">
        <label className="flex h-8 items-center gap-2 rounded-full bg-panel px-3 ring-1 ring-line">
          {searching ? <Loader2 size={13} className="animate-spin text-ink-3" /> : <Search size={13} className="text-ink-3" />}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Any U.S. city or town…"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-ink-3"
          />
        </label>
        {results && (
          <div className="absolute top-9 right-0 left-0 z-40 rounded-2xl bg-panel p-1 shadow-[0_12px_40px_rgba(0,0,0,.14)] ring-1 ring-line">
            {results.length === 0 && <div className="px-3 py-2 text-[12.5px] text-ink-3">No U.S. places found.</div>}
            {results.map((r) => (
              <button
                key={`${r.lat},${r.lon}`}
                onClick={() => {
                  setQ('')
                  setResults(null)
                  onPick({
                    key: `${r.lat},${r.lon}`,
                    label: `${r.name}, ${r.state}`,
                    area: 'Town center',
                    req: { lat: r.lat, lon: r.lon, name: `${r.name}, ${r.state}`, area: 'Town center' },
                  })
                }}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-[12.5px] hover:bg-soft"
              >
                <span className="truncate">
                  {r.name}, <span className="text-ink-3">{r.state}</span>
                </span>
                {r.population ? <span className="shrink-0 text-[11.5px] text-ink-3">{fmt(r.population)}</span> : null}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/* ── Live HUD ─────────────────────────────────────────────────────────────── */

type Layers = { traffic: boolean; air: boolean; weather: boolean; night: 'auto' | 'on' | 'off' }

function LiveHud({
  live,
  mph,
  planes,
  layers,
  setLayers,
  night,
}: {
  live: Live | null
  mph: number
  planes: number
  layers: Layers
  setLayers: (f: (l: Layers) => Layers) => void
  night: boolean
}) {
  const wx = live?.weather
  const time = wx?.local_time ? new Date(wx.local_time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null
  const chip = (on: boolean) =>
    cx('rounded-full px-2.5 py-1 text-[11.5px] font-[520] backdrop-blur transition-colors', on ? 'bg-white/90 text-ink' : 'bg-black/25 text-white/80')
  const inc = live?.traffic.incidents?.[0]
  const sign = live?.traffic.signs?.[0]
  const sources = [
    live?.traffic.live ? live.traffic.source.replace(' real-time speeds', '').replace('MDOT SHA CHART sensors', 'MD CHART') : 'Traffic modeled',
    'OpenSky',
    wx?.source ?? 'Open-Meteo',
    live?.bikes ? 'Capital Bikeshare' : null,
  ].filter(Boolean)
  return (
    <div className="pointer-events-none absolute top-3 left-3 z-20 flex max-w-[calc(100%-24px)] flex-col gap-2">
      <div className={cx('pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-3 py-2 text-[12px] backdrop-blur', night ? 'bg-black/45 text-white' : 'bg-white/80 text-ink')}>
        <span className="flex items-center gap-1.5 font-[600]">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
          </span>
          Live{time ? ` · ${time}` : ''}
        </span>
        {wx && <span className="tnum">{Math.round(wx.temp_f ?? 0)}°F · {wx.conditions}</span>}
        <span className="tnum" title={live?.traffic.source}>🚗 {Math.round(mph)} mph {live?.traffic.live ? '' : '(model)'}</span>
        <span className="tnum">✈ {planes}</span>
        {live?.bikes && <span className="tnum">🚲 {live.bikes.bikes + live.bikes.ebikes}</span>}
      </div>
      <div className="pointer-events-auto flex flex-wrap gap-1.5">
        <button className={chip(layers.traffic)} onClick={() => setLayers((l) => ({ ...l, traffic: !l.traffic }))}>Traffic</button>
        <button className={chip(layers.air)} onClick={() => setLayers((l) => ({ ...l, air: !l.air }))}>Air</button>
        <button className={chip(layers.weather)} onClick={() => setLayers((l) => ({ ...l, weather: !l.weather }))}>Weather</button>
        <button
          className={chip(layers.night !== 'off')}
          onClick={() => setLayers((l) => ({ ...l, night: l.night === 'auto' ? 'on' : l.night === 'on' ? 'off' : 'auto' }))}
        >
          Night · {layers.night}
        </button>
      </div>
      {layers.traffic && (
        <div className={cx('flex items-center gap-1.5 text-[10.5px]', night ? 'text-white/70' : 'text-ink-3')}>
          <span>Flow</span>
          <span className="h-1.5 w-20 rounded-full" style={{ background: 'linear-gradient(90deg,#22c55e,#eab308 45%,#ef4444 70%,#7f1d1d)' }} />
          <span>Jam</span>
        </div>
      )}
      <div className={cx('text-[10.5px]', night ? 'text-white/60' : 'text-ink-3')}>Live · {sources.join(' · ')}</div>
      {sign && layers.traffic && (
        <div className="pointer-events-auto w-fit max-w-[300px] rounded-lg bg-black/85 px-2.5 py-1.5 font-mono text-[11.5px] leading-tight font-[700] tracking-wide text-[#ffb21a] shadow-[0_0_12px_rgba(255,178,26,.25)]" title={sign.where}>
          {sign.lines.map((l) => (
            <div key={l}>{l}</div>
          ))}
          <div className="mt-0.5 font-sans text-[9.5px] font-[500] tracking-normal text-white/55">Sign · {(sign.d / 1609).toFixed(1)} mi</div>
        </div>
      )}
      {inc && layers.traffic && (
        <div className={cx('max-w-[340px] truncate rounded-xl px-2.5 py-1.5 text-[11.5px] backdrop-blur', night ? 'bg-black/45 text-amber-200' : 'bg-white/85 text-warn')}>
          ⚠ {inc.label} · {inc.where.slice(0, 40)} · {(inc.d / 1609).toFixed(1)} mi
        </div>
      )}
    </div>
  )
}
