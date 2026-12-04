export type Counterpart = {
  id: string
  name: string
  title: string
  country: string
  short: string
  colors: [string, string]
  language: string
  default_topic: string
  headlines?: number
  topics?: string[]
}

export type CallSheet = {
  objective?: string
  opener?: string
  their_asks?: string[]
  our_asks?: string[]
  landmines?: string[]
  if_they_push?: { they_say: string; you_say: string }[]
  close?: string
}

export type Prepared = {
  id: string
  counterpart: Counterpart
  topic: string
  difficulty: 'open' | 'tough' | 'hostile'
  callsheet: CallSheet
  mood?: string
}

export type Dossier = {
  personality?: string
  mood?: string
  opening_position?: string
  objectives?: { id: string; goal: string; priority?: string }[]
  red_lines?: string[]
  leverage?: string[]
  would_trade?: string[]
  bluffs?: string[]
  tells?: string[]
  walkaway?: string
  native_greeting?: string
}

export type DebriefData = {
  grade: string
  verdict: string
  got?: string[]
  gave?: string[]
  red_lines?: { line: string; hit: boolean; turn: number | null; note?: string }[]
  objectives?: { id?: string; goal: string; uncovered: boolean; turn: number | null; note?: string }[]
  tells_spotted?: string[]
  best_moment?: { turn: number | null; why: string }
  worst_moment?: { turn: number | null; why: string }
  next_moves?: string[]
  council_question?: string
}

export type DebriefResult = {
  debrief: DebriefData
  dossier: Dossier
  counterpart: Counterpart
  topic: string
  transcript: { who: 'you' | 'them'; text: string }[]
  seconds: number
}

export const CAPITAL: Record<string, string> = {
  china: 'Beijing',
  russia: 'Moscow',
  iran: 'Tehran',
  israel: 'Jerusalem',
  ukraine: 'Kyiv',
  mexico: 'Mexico City',
  india: 'New Delhi',
}

export const STAFF: Record<string, { person: string; role: string; color: string }> = {
  nsa: { person: 'Claire Donovan', role: 'NSA', color: '#5e6ad2' },
  state: { person: 'Evelyn Brooks', role: 'State', color: '#2f80ed' },
  treasury: { person: 'Harold Weiss', role: 'Treasury', color: '#0f9d58' },
  dni: { person: 'Adam Kessler', role: 'DNI', color: '#7c3aed' },
  defense: { person: 'Robert Kincaid', role: 'Defense', color: '#4b5563' },
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

export function clock(s: number) {
  const m = Math.floor(s / 60)
  return `${String(m).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}
