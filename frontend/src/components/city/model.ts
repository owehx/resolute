/**
 * City twin: the data a city model arrives in, and the three simulations run on it.
 * Everything here is pure (no React, no three.js), so the numbers in the side panel
 * and the colors in the 3D scene always come from the same calculation.
 */

export type Preset = {
  id: string
  name: string
  area: string
  state: string
  lat: number
  lon: number
  blurb: string
  cached: boolean
}

export type Place = { name: string; state: string; lat: number; lon: number; population: number | null }

/** [kind, height, people, name, floors, footprint m², cx, cy, measured, ground, substation] */
export type Building = [string, number, number, string, number, number, number, number, 0 | 1, number, number]
/** [building index, min height, height, flat ring x0,y0,x1,y1…] */
export type Shape = [number, number, number, number[]]
/** [kind, name, x, y, ground, substation] */
export type Facility = [FacilityKind, string, number, number, number, number]
/** [name, x, y, voltage, operator, people served] */
export type Substation = [string, number, number, string, string, number]
/** [class 0 major | 1 minor, x0, y0, x1, y1…] */
export type Road = number[]

export type FacilityKind = 'hospital' | 'clinic' | 'fire' | 'police' | 'school' | 'shelter'

export type CityModel = {
  name: string
  area: string
  center: [number, number]
  half: number
  buildings: Building[]
  shapes: Shape[]
  roads: Road[]
  facilities: Facility[]
  substations: Substation[]
  substations_estimated: boolean
  terrain: { half: number; n: number; z: number[]; source: string }
  stats: { buildings: number; shapes: number; people: number; measured_heights: number; tallest: number; ground_min: number; ground_max: number }
  sources: string[]
  built_in?: number
}

export const FACILITY: Record<FacilityKind, { label: string; color: string; glyph: string }> = {
  hospital: { label: 'Hospital', color: '#e5484d', glyph: '+' },
  clinic: { label: 'Clinic', color: '#f472b6', glyph: '+' },
  fire: { label: 'Fire station', color: '#f97316', glyph: 'F' },
  police: { label: 'Police', color: '#3b82f6', glyph: 'P' },
  school: { label: 'School', color: '#a855f7', glyph: 'S' },
  shelter: { label: 'Shelter', color: '#16a34a', glyph: 'H' },
}

export async function loadPresets(): Promise<Preset[]> {
  const r = await fetch('/api/city/presets')
  if (!r.ok) throw new Error(`${r.status}`)
  return (await r.json()).presets
}

export async function searchPlaces(q: string): Promise<Place[]> {
  const r = await fetch(`/api/city/search?q=${encodeURIComponent(q)}`)
  if (!r.ok) throw new Error(`${r.status}`)
  return (await r.json()).results
}

export async function loadCity(
  where: { preset: string } | { lat: number; lon: number; name: string; area?: string },
  signal?: AbortSignal,
): Promise<CityModel> {
  const qs =
    'preset' in where
      ? `preset=${where.preset}`
      : `lat=${where.lat}&lon=${where.lon}&name=${encodeURIComponent(where.name)}&area=${encodeURIComponent(where.area ?? '')}`
  const r = await fetch(`/api/city/model?${qs}`, { signal })
  if (!r.ok) {
    let detail = `${r.status}`
    try {
      detail = (await r.json()).detail ?? detail
    } catch {
      /* not JSON */
    }
    throw new Error(detail)
  }
  return r.json()
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

export const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by)

/** Bilinear ground elevation at local (x, y) — same formula as the server. */
export function groundAt(t: CityModel['terrain'], x: number, y: number): number {
  const { n, half, z } = t
  const fx = Math.min(Math.max(((x + half) / (2 * half)) * (n - 1), 0), n - 1.0001)
  const fy = Math.min(Math.max(((y + half) / (2 * half)) * (n - 1), 0), n - 1.0001)
  const j = Math.floor(fx)
  const i = Math.floor(fy)
  const dx = fx - j
  const dy = fy - i
  const a = z[i * n + j]
  const b = z[i * n + j + 1]
  const c = z[(i + 1) * n + j]
  const d = z[(i + 1) * n + j + 1]
  return (a * (1 - dx) + b * dx) * (1 - dy) + (c * (1 - dx) + d * dx) * dy
}

export const onMap = (m: CityModel, x: number, y: number) => Math.abs(x) <= m.terrain.half && Math.abs(y) <= m.terrain.half

export function fmt(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000).toLocaleString()}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return Math.round(n).toLocaleString()
}

export const KIND_LABEL: Record<string, string> = {
  residential: 'Residential',
  commercial: 'Commercial',
  civic: 'Civic',
  industrial: 'Industrial / parking',
  structure: 'Structure',
  mixed: 'Building',
}

/* ── 1. Storm surge / flood (bathtub model) ──────────────────────────────── */

export type FloodResult = {
  level: number
  depth: Float32Array // per building; 0 = dry
  buildings: number
  people: number
  deepest: number
  facilities: { f: Facility; depth: number }[]
}

export function simulateFlood(m: CityModel, level: number): FloodResult {
  const depth = new Float32Array(m.buildings.length)
  let buildings = 0
  let people = 0
  let deepest = 0
  m.buildings.forEach((b, i) => {
    const d = level - b[9]
    if (d > 0.05) {
      depth[i] = d
      buildings++
      people += b[2]
      deepest = Math.max(deepest, d)
    }
  })
  const facilities = m.facilities
    .filter((f) => onMap(m, f[2], f[3]) && level - f[4] > 0.05)
    .map((f) => ({ f, depth: level - f[4] }))
    .sort((a, b) => b.depth - a.depth)
  return { level, depth, buildings, people, deepest, facilities }
}

/* ── 2. Grid blackout (Voronoi service areas + load-transfer cascade) ────── */

export type BlackoutResult = {
  failed: number[] // substations, in the order they fell
  cascaded: number[] // the subset that tripped from overload
  dark: Uint8Array // per building: 1 = no power
  delay: Float32Array // per building: seconds after its substation fell (for the ripple)
  buildings: number
  people: number
  hospitals: Facility[] // hospitals / clinics now on backup generators
}

export function simulateBlackout(m: CityModel, chosen: number[], cascade: boolean): BlackoutResult {
  const subs = m.substations
  const failed = [...chosen]
  const cascaded: number[] = []
  if (cascade && failed.length && subs.length > 2) {
    // A failed substation's load transfers to its nearest live neighbour; if that pushes the
    // neighbour past 1.8× a typical load, it trips too. One round, so it stays explainable.
    const loads = subs.map((s) => s[5])
    const typical = [...loads].filter((l) => l > 0).sort((a, b) => a - b)[Math.floor(loads.filter((l) => l > 0).length / 2)] || 1
    for (const f of [...failed]) {
      const live = subs.map((_, i) => i).filter((i) => !failed.includes(i))
      if (!live.length) break
      const nb = live.reduce((a, b) => (dist(subs[a][1], subs[a][2], subs[f][1], subs[f][2]) < dist(subs[b][1], subs[b][2], subs[f][1], subs[f][2]) ? a : b))
      loads[nb] += loads[f]
      if (loads[nb] > typical * 1.8) {
        failed.push(nb)
        cascaded.push(nb)
      }
    }
  }
  const order = new Map(failed.map((s, k) => [s, k]))
  const dark = new Uint8Array(m.buildings.length)
  const delay = new Float32Array(m.buildings.length)
  let buildings = 0
  let people = 0
  m.buildings.forEach((b, i) => {
    const k = order.get(b[10])
    if (k === undefined) return
    dark[i] = 1
    buildings++
    people += b[2]
    const s = subs[b[10]]
    // Each failure starts 1.2 s after the one before; darkness spreads outward at ~600 m/s.
    delay[i] = k * 1.2 + dist(s[1], s[2], b[6], b[7]) / 600
  })
  const hospitals = m.facilities.filter((f) => (f[0] === 'hospital' || f[0] === 'clinic') && order.has(f[5]))
  return { failed, cascaded, dark, delay, buildings, people, hospitals }
}

/* ── 3. Hazard zone (chemical release / explosion / active shooter…) ─────── */

export type HazardKind = 'chemical' | 'explosion' | 'fire'

export const HAZARD: Record<HazardKind, { label: string; noun: string; color: string; defaultR: number }> = {
  chemical: { label: 'Chemical release', noun: 'chlorine release', color: '#eab308', defaultR: 450 },
  explosion: { label: 'Explosion', noun: 'large explosion', color: '#ef4444', defaultR: 250 },
  fire: { label: 'Major fire', noun: 'multi-alarm fire', color: '#f97316', defaultR: 180 },
}

export type HazardResult = {
  at: [number, number]
  radius: number
  inside: Uint8Array
  buildings: number
  people: number
  landmark: string | null
  hospitals: { f: Facility; d: number }[]
  muster: { f: Facility; d: number }[] // schools / shelters outside the zone
  insideFacilities: Facility[]
}

export function simulateHazard(m: CityModel, at: [number, number], radius: number): HazardResult {
  const inside = new Uint8Array(m.buildings.length)
  let buildings = 0
  let people = 0
  let landmark: { name: string; d: number } | null = null
  m.buildings.forEach((b, i) => {
    const d = dist(b[6], b[7], at[0], at[1])
    if (d <= radius) {
      inside[i] = 1
      buildings++
      people += b[2]
    }
    if (b[3] && (!landmark || d < landmark.d)) landmark = { name: b[3], d }
  })
  const withD = m.facilities.map((f) => ({ f, d: dist(f[2], f[3], at[0], at[1]) }))
  const hospitals = withD.filter((x) => x.f[0] === 'hospital' && x.d > radius).sort((a, b) => a.d - b.d).slice(0, 3)
  const muster = withD
    .filter((x) => (x.f[0] === 'school' || x.f[0] === 'shelter') && x.d > radius * 1.15)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
  const insideFacilities = withD.filter((x) => x.d <= radius).map((x) => x.f)
  const lm = landmark as { name: string; d: number } | null
  return { at, radius, inside, buildings, people, landmark: lm && lm.d < 250 ? lm.name : null, hospitals, muster, insideFacilities }
}

/* ── The question handed to the council ───────────────────────────────────── */

export function place(m: CityModel) {
  return m.area ? `${m.name} (${m.area})` : m.name
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export function floodQuestion(m: CityModel, r: FloodResult): string {
  const fac = r.facilities.map((x) => x.f[1]).slice(0, 4)
  return (
    `Simulation: a ${r.level.toFixed(1)} m storm surge in ${place(m)} floods ${r.buildings.toLocaleString()} buildings ` +
    `(~${fmt(r.people)} people, water up to ${r.deepest.toFixed(1)} m deep)` +
    (fac.length ? ` and puts ${list(fac)} underwater` : '') +
    `. What should the federal government do in the next 24 hours?`
  )
}

export function blackoutQuestion(m: CityModel, r: BlackoutResult): string {
  const names = r.failed.map((i) => m.substations[i][0] || `substation ${i + 1}`)
  const hosp = r.hospitals.map((f) => f[1]).slice(0, 3)
  return (
    `Simulation: ${r.failed.length} substation${r.failed.length === 1 ? '' : 's'} fail in ${place(m)}: ${list(names)}` +
    (r.cascaded.length ? `, ${r.cascaded.length} of them tripped by overload as load shifted` : '') +
    `. ${r.buildings.toLocaleString()} buildings (~${fmt(r.people)} people) lose power` +
    (hosp.length ? `, and ${list(hosp)} ${hosp.length === 1 ? 'is' : 'are'} on backup generators` : '') +
    `. Assume it may be a cyberattack. What should the federal government do in the next 12 hours?`
  )
}

export function hazardQuestion(m: CityModel, r: HazardResult, kind: HazardKind): string {
  const h = r.hospitals.map((x) => `${x.f[1]} (${(x.d / 1000).toFixed(1)} km)`).slice(0, 2)
  return (
    `Simulation: a ${HAZARD[kind].noun} in ${place(m)}${r.landmark ? ` near ${r.landmark}` : ''}. ` +
    `A ${Math.round(r.radius)} m evacuation zone covers ${r.buildings.toLocaleString()} buildings (~${fmt(r.people)} people)` +
    (h.length ? `; the nearest hospitals outside it are ${list(h)}` : '') +
    `. What should the federal government do in the next 6 hours?`
  )
}
