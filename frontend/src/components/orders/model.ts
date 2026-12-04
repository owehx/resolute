/**
 * Order Studio's model: the drafted text → a structured order (title, preamble,
 * sections with nested subsections), a word-level redline between versions, and
 * the shapes the gauntlet's five reviewers return.
 */

export type Block = { level: 0 | 1 | 2 | 3; text: string }
export type Section = { num: number; heading: string; blocks: Block[] }
export type ParsedOrder = { title: string; preamble: string; sections: Section[] }

/** If the engine restarted mid-stream it sends the draft again from the top: keep the last copy. */
export function lastDraft(text: string): string {
  const i = text.lastIndexOf('TITLE:')
  return i > 0 ? text.slice(i) : text
}

const SECTION = /^\s*(?:Section|Sec\.)\s+(\d+)\.\s+([^.]{1,120}?)\.(?:\s+(.*))?$/
const ITEM = /^(\s*)\(([a-zA-Z]{1,5})\)\s*(.*)$/
const ROMAN = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv)$/

export function parseOrder(raw: string): ParsedOrder {
  const text = lastDraft(raw).replace(/\r/g, '')
  const lines = text.split('\n')
  let title = ''
  const pre: string[] = []
  const sections: Section[] = []
  let lastLetter = ''
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '')
    if (!line.trim()) continue
    const t = line.match(/^\s*TITLE:\s*(.*)$/)
    if (t) {
      title = t[1].trim()
      continue
    }
    const s = line.match(SECTION)
    if (s) {
      sections.push({ num: Number(s[1]), heading: s[2].trim(), blocks: [] })
      lastLetter = ''
      if (s[3]?.trim()) pushBlock(sections[sections.length - 1], s[3].trim())
      continue
    }
    if (!sections.length) {
      pre.push(line.trim())
      continue
    }
    pushBlock(sections[sections.length - 1], line)
  }

  function pushBlock(sec: Section, line: string) {
    const m = line.match(ITEM)
    if (!m) {
      const prev = sec.blocks[sec.blocks.length - 1]
      // A wrapped continuation of the previous paragraph, or a new paragraph of body text.
      sec.blocks.push({ level: prev && prev.level > 0 && /^\s{2,}/.test(line) ? prev.level : 0, text: line.trim() })
      return
    }
    const [, indent, label, rest] = m
    let level: Block['level'] = 1
    if (/^[A-Z]+$/.test(label) && label.length === 1) level = 3
    else if (ROMAN.test(label) && (indent.length > 0 || !(label === 'i' && lastLetter === 'h') && !(label === 'v' && lastLetter === 'u') && !(label === 'x' && lastLetter === 'w'))) level = 2
    if (level === 1) lastLetter = label
    sec.blocks.push({ level, text: `(${label}) ${rest}`.trim() })
  }

  return { title, preamble: pre.join(' '), sections }
}

/* ── Redline: word-level diff between two versions ─────────────────────────── */

export type DiffPart = { kind: 'same' | 'ins' | 'del'; text: string }

function tokens(s: string): string[] {
  return lastDraft(s).match(/\n|[^\s]+/g) ?? []
}

export function diffWords(a: string, b: string): DiffPart[] {
  const x = tokens(a)
  const y = tokens(b)
  const n = x.length
  const m = y.length
  if (n * m > 9_000_000) {
    // Too large for a word diff: show it as a whole replacement.
    return [{ kind: 'del', text: x.join(' ') }, { kind: 'ins', text: y.join(' ') }]
  }
  const w = m + 1
  const dp = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] = x[i] === y[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
  const out: DiffPart[] = []
  const push = (kind: DiffPart['kind'], t: string) => {
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.text += (t === '\n' || last.text.endsWith('\n') ? '' : ' ') + t
    else out.push({ kind, text: t })
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      push('same', x[i])
      i++
      j++
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) push('del', x[i++])
    else push('ins', y[j++])
  }
  while (i < n) push('del', x[i++])
  while (j < m) push('ins', y[j++])
  return out
}

export function diffStats(parts: DiffPart[]) {
  const count = (k: DiffPart['kind']) =>
    parts.filter((p) => p.kind === k).reduce((s, p) => s + p.text.split(/\s+/).filter(Boolean).length, 0)
  return { added: count('ins'), removed: count('del') }
}

/* ── What the gauntlet returns ─────────────────────────────────────────────── */

export type Fix = { section?: number; fix: string }
export type Reviewer = { id: string; label: string; advisor: string; person: string; title: string; color: string }

export type CounselReview = {
  verdict: 'DURABLE' | 'VULNERABLE' | 'LIKELY ENJOINED'
  headline: string
  litigation_risk: number
  likely_challengers: string[]
  weakest_section: number
  authority_check: { claim: string; status: 'solid' | 'shaky' | 'missing'; section: number }[]
  fixes: Fix[]
}
export type OmbReview = {
  cost_headline: string
  per_year: string
  who_pays: string
  needs_congress: boolean
  lines: { item: string; cost: string; section: number }[]
  fixes: Fix[]
}
export type AgenciesReview = {
  headline: string
  agencies: { agency: string; task: string; deadline_days: number; readiness: 'ready' | 'strained' | 'not ready'; section: number }[]
  fixes: Fix[]
}
export type CommsReview = {
  press_headline: string
  best_line: string
  reactions: { group: string; reaction: string; sentiment: number }[]
  fixes: Fix[]
}
export type RedTeamReview = {
  headline: string
  attacks: { who: string; attack: string; severity: 'low' | 'medium' | 'high'; section: number }[]
  fixes: Fix[]
}

export type ReviewState = { status: 'waiting' | 'working' | 'done' | 'error'; data?: any; error?: string }

export type Precedent = {
  number: string | null
  title: string
  date: string | null
  url: string
  president: string | null
  authority: string | null
  sections: string[]
}

export type SavedOrder = {
  id: string
  created_at: number
  updated_at: number
  title: string
  intent: string
  text?: string
  versions?: string[] | number
  gauntlet?: Record<string, any>
  precedents?: Precedent[]
  signed_at: number | null
}

export function allFixes(reviews: Record<string, ReviewState>, reviewers: Reviewer[]) {
  const out: { from: string; section?: number; fix: string }[] = []
  for (const r of reviewers) {
    const d = reviews[r.id]?.data
    for (const f of (d?.fixes ?? []) as Fix[]) if (f?.fix) out.push({ from: r.label, section: f.section || undefined, fix: f.fix })
  }
  return out
}

export function longDate(ts = Date.now()) {
  return new Date(ts).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}
