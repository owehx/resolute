export type Advisor = {
  id: string
  name: string
  office: string
  short: string
  color: string
  mandate: string
  lens: string
  feeds: string[]
  desks: string[]
  person: string
}

export type Alert = {
  id: string
  event: string
  severity: string
  urgency: string
  headline: string | null
  area: string
  states: string[]
  sent: string
  expires: string
  rank: number
}

export type Disaster = {
  number: number
  state: string
  type: string
  incident: string
  title: string
  date: string
  areas: number
}

export type Quake = {
  id: string
  mag: number
  place: string
  time: string
  lon: number
  lat: number
  depth: number
  state: string
  url: string
}

export type NewsItem = { title: string; source: string; url: string; published: string | null; desk: string }

export type ExecutiveOrder = { title: string; date: string; number: number | null; url: string; abstract: string | null }

export type Situation = {
  weather: {
    total: number
    severe: number
    by_state: Record<string, number>
    worst_by_state: Record<string, number>
    events: [string, number][]
    alerts: Alert[]
  }
  fema: { items: Disaster[]; last_30d: number; by_state: Record<string, number> }
  quakes: { count: number; max: number | null; items: Quake[] }
  debt: {
    latest: { date: string; total: number; public: number }
    per_second: number
    series: { date: string; total: number; public: number }[]
  } | null
  labor: {
    unemployment: { value: number; prev: number; period: string; series: number[] }
    inflation: { value: number; period: string }
    kitchen?: { id: string; label: string; yoy: number | null }[]
  } | null
  executive_orders: ExecutiveOrder[]
  news: Record<string, NewsItem[]>
  desks: Record<string, string>
  storms: { count: number; items: Storm[] }
  fires: { count: number; acres: number; uncontained: number; items: Fire[] }
  cyber: { total: number; last_30d: number; ransomware_30d: number; items: Vuln[] }
  space_weather: { kp: number; max_72h: number; storm: string | null; series: number[] } | null
  yields: {
    date: string
    ten_year: number
    two_year: number
    spread: number | null
    ten_series: number[]
    curve: { tenor: string; rate: number }[]
  } | null
  congress: Bill[]
  deficit: {
    as_of: string
    fiscal_year: string
    receipts: number
    outlays: number
    deficit: number
    months: { month: string; deficit: number | null }[]
  } | null
}

export type Storm = {
  id: string
  name: string
  kind: string
  wind_mph: number
  lat: number
  lon: number
  heading: number
  speed_mph: number
  basin: string
  updated: string
  advisory: string | null
}

export type Fire = {
  name: string
  acres: number
  contained: number | null
  state: string
  lon: number
  lat: number
  discovered: string | null
}

export type Vuln = {
  cve: string
  vendor: string
  product: string
  name: string
  added: string
  due: string
  ransomware: boolean
}

export type Bill = {
  id: string
  label: string
  title: string
  chamber: string
  action: string | null
  action_date: string | null
  url: string
}

export type StateDetail = {
  abbr: string
  name: string
  alerts: Alert[]
  alert_count: number
  disasters: Disaster[]
  quakes: Quake[]
}

export async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${res.status} ${path}`)
  return res.json() as Promise<T>
}

/** POST and read a server-sent event stream, one parsed event at a time. */
export async function stream(
  path: string,
  body: unknown,
  onEvent: (e: any) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal,
  })
  if (!res.ok || !res.body) throw new Error(`${res.status} ${path}`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let cut: number
    while ((cut = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const data = chunk.split('\n').find((l) => l.startsWith('data: '))
      if (data) onEvent(JSON.parse(data.slice(6)))
    }
  }
}

export const STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts',
  MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
}

export const FIPS_TO_ABBR: Record<string, string> = {
  '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE',
  '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA',
  '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN',
  '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM',
  '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI',
  '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA',
  '54': 'WV', '55': 'WI', '56': 'WY', '72': 'PR',
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

/** Shouting feeds (FEMA titles, NWS areas) normalised for display; acronyms kept. */
export function tidy(s: string): string {
  if (s !== s.toUpperCase()) return s
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
}

export type Tool = {
  id: string
  label: string
  pitch: string
  kind: string
  placeholder: string
  example: string
  needs_input: boolean
}

/** "Dr. Anne Whitfield" → "Whitfield" */
export function surname(person: string) {
  return person.trim().split(/\s+/).pop() ?? person
}

export function go(hash: string) {
  window.location.hash = hash
}

/* ── The reasoning engine ─────────────────────────────────────────────────── */

export type Engine = {
  engine: string
  model: string
  auth?: 'token' | 'cli-login'
  tiers?: Record<'fast' | 'standard' | 'deep', string>
  models_seen?: string[]
  calls?: number
  last_ok?: number | null
  last_error?: string | null
  fallback?: string
  benched?: { engine: string; reason: string | null; minutes: number }
}

export type Health = {
  provider: string
  model: string
  engine?: Engine
  record?: { sessions: number; briefs: number; documents: number; decided: number }
}

export const ENGINE_LABEL: Record<string, string> = {
  'claude-local': 'Claude',
  'codex-local': 'GPT via Codex',
  gemini: 'Gemini',
}

/** "claude-opus-5-5" → "Opus 5.5" */
export function modelLabel(id: string): string {
  const m = id.match(/claude-(\w+)-(\d+)(?:-(\d+))?/)
  if (!m) return id
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

/* ── The record ───────────────────────────────────────────────────────────── */

export type Decision = { choice: string; note: string; at: number }

export type SavedSession = {
  id: string
  created_at: number
  parent_id: string | null
  question: string
  framing: string | null
  advisors: string[]
  positions?: Record<string, { stance: string | null; confidence: number | null; text: string }>
  exchanges?: { from: string; to: string | null; text: string }[]
  memo: string
  options: string[]
  tally: Record<string, number>
  confidence: number | null
  seconds: number | null
  engine: string | null
  decision: Decision | null
}

export type ThreadLink = { id: string; question: string; created_at: number; decision: Decision | null }

export type SavedDocument = {
  id: string
  created_at: number
  office: string
  tool: string
  input: string
  kind: string
  data: any
}

export async function send<T>(path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${res.status} ${path}`)
  return res.json() as Promise<T>
}

export function when(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (sameDay) return `Today, ${time}`
  const y = new Date(today)
  y.setDate(today.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}
