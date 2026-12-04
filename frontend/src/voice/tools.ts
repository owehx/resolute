/**
 * The aide's hands: every tool in backend/app/api_voice.py `_tools()`, run in the
 * browser. Navigation moves the hash; actions go over the command bus to the view
 * that owns them; reads hit our API and come back as compact text the model can
 * quote. Every tool returns {ok, message, data} and never throws.
 */
import { getContext, send, type Command } from '../lib/commands'
import type { ToolResult } from './realtime'

const ROUTE: Record<string, string> = {
  situation: 'situation',
  earth: 'earth',
  markets: 'markets',
  opinion: 'markets',
  city: 'city',
  council: 'council',
  redphone: 'redphone',
  orders: 'orders',
  wargame: 'wargame',
  decisions: 'decisions',
  brief: 'brief',
  post: 'post',
  offices: 'advisors',
  advisors: 'advisors',
}

const PAGE_NAME: Record<string, string> = {
  situation: 'Situation Room',
  earth: 'Earth',
  markets: 'Public opinion',
  city: 'City Lab',
  council: 'Council',
  redphone: 'Red Phone',
  orders: 'Order Studio',
  wargame: 'War game',
  decisions: 'Decisions',
  brief: 'Daily Brief',
  post: 'Before you post',
  advisors: 'Offices',
}

/* ── what is on screen, in one line for the model ─────────────────────────── */

let roster: Record<string, { person: string; name: string }> = {}
if (typeof window !== 'undefined')
  fetch('/api/advisors')
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d?.advisors) roster = Object.fromEntries(d.advisors.map((a: any) => [a.id, { person: a.person, name: a.name }]))
    })
    .catch(() => {})

export function currentOffice(): string | null {
  const c = getContext()
  return (c.office as string | null | undefined) ?? null
}

export function describeScreen(): string {
  const c = getContext()
  const page = c.page === 'office' ? 'an office' : (PAGE_NAME[ROUTE[c.page ?? ''] ?? ''] ?? c.page ?? 'the app')
  const parts = [`[Screen] The President is now on ${page}.`]
  if (c.office) {
    const a = roster[c.office]
    parts.push(a ? `Office of ${a.person}, ${a.name} (office id ${c.office}).` : `Office id ${c.office}.`)
  }
  if (c.page === 'council' && c.council) {
    const k = c.council
    parts.push(`Council session on screen: "${k.question}" (${k.phase}).`)
    if (k.options?.length) parts.push(`Memo options: ${k.options.join(' | ')}.`)
    if (k.decision) parts.push(`Decided: ${k.decision.choice}.`)
  }
  if (c.page === 'wargame' && c.wargame?.headline) {
    const g = c.wargame
    parts.push(`War game "${g.title ?? ''}", turn ${g.turn ?? '?'}: ${g.headline}.`)
    if (g.options?.length) parts.push(`Options: ${g.options.join(' | ')}.`)
  }
  if (c.page === 'redphone' && (c as any).redphone?.live) parts.push('A diplomatic call is live on the Red Phone.')
  return parts.join(' ').slice(0, 700)
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

const pct = (p: number | null | undefined) =>
  p == null ? '?' : p >= 0.995 ? '>99%' : p <= 0.005 ? '<1%' : `${Math.round(p * 100)}%`
const pts = (d: number | undefined) => (d && Math.abs(d) >= 0.02 ? ` (${d > 0 ? '+' : ''}${Math.round(d * 100)} this week)` : '')
const clip = (s: string, n = 2500) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

async function json<T>(path: string, timeoutMs = 12_000): Promise<T> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(path, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`${res.status} ${path}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(t)
  }
}

function go(hash: string) {
  if (window.location.hash !== `#${hash}`) window.location.hash = hash
}

/** Wait for the hashchange to land so views have published their context. */
const settle = (ms = 350) => new Promise((r) => setTimeout(r, ms))

async function screen() {
  await settle(150)
  return getContext()
}

async function bus(c: Command, page: string): Promise<ToolResult> {
  go(page)
  await settle()
  const r = await send(c, 6000)
  return { ...r, data: { result: r.data, screen: getContext() } }
}

type MarketEvent = { title: string; kind?: string; volume?: number; outcomes: { label: string; p: number; d7?: number }[] }

function eventLine(e: MarketEvent): string {
  const outs = e.outcomes.slice(0, e.kind === 'binary' ? 1 : 3)
  const odds = outs.map((o) => `${e.kind === 'binary' ? 'Yes' : e.kind === 'ladder' ? `by ${o.label}` : o.label} ${pct(o.p)}${pts(o.d7)}`)
  return `- ${e.title}: ${odds.join('; ')}`
}

/* ── the tools ───────────────────────────────────────────────────────────── */

type Args = Record<string, any>

const TOOLS: Record<string, (a: Args) => Promise<ToolResult>> = {
  async navigate({ page }) {
    const hash = ROUTE[String(page)] ?? null
    if (!hash) return { ok: false, message: `There is no page called ${page}.` }
    go(hash)
    return { ok: true, message: `Opened ${PAGE_NAME[hash] ?? hash}.`, data: await screen() }
  },

  async open_office({ office }) {
    if (!office) return { ok: false, message: 'Which office?' }
    go(`office/${office}`)
    let name = String(office)
    try {
      const r = await json<{ advisor: { person: string; name: string } }>(`/api/offices/${office}`)
      name = `${r.advisor.person}, ${r.advisor.name}`
    } catch {
      return { ok: false, message: `No office called ${office}.` }
    }
    return { ok: true, message: `Opened the office of ${name}.`, data: await screen() }
  },

  ask_council: ({ question, advisors }) =>
    bus({ type: 'ask_council', question: String(question ?? ''), advisors: Array.isArray(advisors) ? advisors : undefined }, 'council'),
  follow_up: ({ question }) => bus({ type: 'follow_up', question: String(question ?? '') }, 'council'),
  record_decision: ({ choice, note }) => bus({ type: 'record_decision', choice: String(choice ?? ''), note: note ? String(note) : undefined }, 'council'),
  start_wargame: ({ scenario, custom }) =>
    bus({ type: 'start_wargame', scenario: String(scenario ?? 'news'), custom: custom ? String(custom) : undefined }, 'wargame'),
  focus_globe: ({ place }) => bus({ type: 'focus_globe', place: String(place ?? '') }, 'earth'),
  check_post: ({ draft }) => bus({ type: 'check_post', draft: String(draft ?? '') }, 'post'),
  write_daily_brief: () => bus({ type: 'write_daily_brief' }, 'brief'),
  run_office_tool: ({ office, tool, input }) =>
    bus({ type: 'run_office_tool', office: String(office ?? ''), tool: String(tool ?? ''), input: input ? String(input) : undefined }, `office/${office}`),

  async get_briefing({ topic }) {
    const t = ['all', 'homeland', 'economy', 'security', 'politics'].includes(topic) ? topic : 'all'
    const r = await json<{ text: string }>(`/api/voice/snapshot?topic=${t}`)
    return { ok: true, message: `Live ${t} briefing.`, data: clip(r.text, 3500) }
  },

  async get_markets({ topic, office }) {
    const t = String(topic ?? 'board')
    if (t === 'midterms') {
      const m = await json<any>('/api/markets/midterms')
      const s = m.score ?? {}
      const lines = [
        `2026 midterms vs Polymarket on election morning (${m.election_day}):`,
        m.house && `House: ${m.house.winner} won; market had ${pct(m.house.morning)}.`,
        m.senate && `Senate: ${m.senate.winner} won; market had ${pct(m.senate.morning)}.`,
        `Favourite won ${s.called_right} of ${s.races} races; Brier score ${s.brier} (0 perfect, 0.25 coin flip).`,
        s.upsets?.length && `Biggest upsets: ${s.upsets.slice(0, 4).map((u: any) => `${u.where} ${u.office} (${u.winner}, had ${pct(u.morning)})`).join('; ')}.`,
      ].filter(Boolean)
      return { ok: true, message: 'Midterms scorecard.', data: clip(lines.join('\n')) }
    }
    if (t === '2028') {
      const f = await json<any>('/api/markets/2028')
      const side = (k: 'D' | 'R', label: string) =>
        f[k]?.candidates?.length
          ? `${label}: ` + f[k].candidates.slice(0, 5).map((c: any) => `${c.name} ${pct(c.nomination)} nomination${c.presidency != null ? ` / ${pct(c.presidency)} presidency` : ''}`).join('; ')
          : ''
      return { ok: true, message: '2028 field.', data: clip([side('D', 'Democrats'), side('R', 'Republicans')].filter(Boolean).join('\n')) }
    }
    if (t === 'office' && office) {
      const r = await json<{ events: MarketEvent[] }>(`/api/markets/office/${office}`)
      return { ok: true, message: `Markets on the ${office} portfolio.`, data: clip(r.events.map(eventLine).join('\n') || 'No live markets on this portfolio.') }
    }
    const b = await json<{ sections: { title: string; events: MarketEvent[] }[] }>('/api/markets')
    const text = b.sections.map((s) => `${s.title}:\n${s.events.map(eventLine).join('\n')}`).join('\n')
    return { ok: true, message: 'Market watch board.', data: clip(text || 'No markets right now.') }
  },

  async search_markets({ query }) {
    const q = String(query ?? '').trim()
    if (!q) return { ok: false, message: 'Search for what?' }
    const r = await json<{ events: MarketEvent[] }>(`/api/markets/search?q=${encodeURIComponent(q)}`)
    const events = (r.events ?? []).slice(0, 5)
    if (!events.length) return { ok: true, message: `No live markets on "${q}".`, data: '' }
    return { ok: true, message: `${events.length} markets on "${q}".`, data: clip(events.map(eventLine).join('\n')) }
  },

  async get_public_opinion() {
    try {
      const r = await json<any>('/api/opinion')
      const a = r.approval ?? {}
      const lines = [
        a.consensus != null ? `Presidential approval, priced live: ${a.consensus}%${a.spread != null ? ` (exchanges within ${a.spread} pts)` : ''}.` : '',
        ...(a.sources ?? []).map((s: any) => {
          const top = [...(s.brackets ?? [])].sort((x: any, y: any) => y.p - x.p)[0]
          return `${s.source}${s.basis ? ` (${s.basis})` : ''}: expected ${s.expected}%, most likely ${top?.label} at ${pct(top?.p)}.`
        }),
        ...(r.outlook ?? []).map((o: any) => `${o.title}: ${o.outcomes.slice(0, 4).map((x: any) => `${x.label} ${pct(x.p)}`).join('; ')}`),
      ].filter(Boolean)
      return { ok: true, message: 'Public opinion, from the markets.', data: clip(lines.join('\n')) }
    } catch {
      // Until the opinion endpoint exists (or if it fails), read the approval markets directly.
      return TOOLS.search_markets({ query: 'approval rating' })
    }
  },

  async list_decisions() {
    const r = await json<{ sessions: any[] }>('/api/sessions')
    const rows = (r.sessions ?? []).slice(0, 8).map((s) => {
      const when = new Date(s.created_at * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      return `- id ${s.id} · ${when} · "${s.question}" · ${s.decision ? `decided: ${s.decision.choice}` : 'awaiting decision'}${s.confidence != null ? ` · CoS confidence ${s.confidence}%` : ''}`
    })
    return { ok: true, message: `${rows.length} recent sessions.`, data: rows.join('\n') || 'No sessions yet.' }
  },

  async open_decision({ id }) {
    if (!id) return { ok: false, message: 'Which session?' }
    try {
      await json(`/api/sessions/${id}`)
    } catch {
      return { ok: false, message: `No session ${id} in the record.` }
    }
    go(`council/${id}`)
    return { ok: true, message: 'Opened that session.', data: await screen() }
  },
}

export async function runTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const fn = TOOLS[name]
  if (!fn) return { ok: false, message: `Unknown tool ${name}.` }
  try {
    return await fn(args as Args)
  } catch (err: any) {
    return { ok: false, message: `${name} failed: ${String(err?.message ?? err)}` }
  }
}

/** A short, human label for the action log ("Opened Treasury", "Convening…"). */
export function toolLabel(name: string, args: Record<string, unknown>): string {
  const a = args as Args
  switch (name) {
    case 'navigate':
      return `Open ${PAGE_NAME[ROUTE[a.page] ?? ''] ?? a.page}`
    case 'open_office':
      return `Open ${a.office}`
    case 'ask_council':
      return 'Convene council'
    case 'follow_up':
      return 'Follow up'
    case 'record_decision':
      return 'Record decision'
    case 'get_briefing':
      return `Read ${a.topic && a.topic !== 'all' ? a.topic : 'briefing'}`
    case 'get_markets':
      return `Markets · ${a.topic ?? 'board'}`
    case 'search_markets':
      return `Odds · ${a.query ?? ''}`
    case 'get_public_opinion':
      return 'Public opinion'
    case 'list_decisions':
      return 'Decision log'
    case 'open_decision':
      return 'Open session'
    case 'run_office_tool':
      return `${a.office} · ${a.tool}`
    case 'start_wargame':
      return `War game · ${a.scenario}`
    case 'write_daily_brief':
      return 'Daily Brief'
    case 'check_post':
      return 'Check post'
    case 'focus_globe':
      return `Globe · ${a.place}`
    case 'talk_to_advisor':
      return `Line to ${roster[a.office]?.person ?? a.office ?? 'official'}`
    case 'return_to_aide':
      return a.office ? `Line to ${roster[a.office]?.person ?? a.office}` : 'Back to aide'
    default:
      return name
  }
}
