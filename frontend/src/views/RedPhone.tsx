/**
 * The Red Phone: call a (fictional) foreign leader, live, by voice. They have a hidden
 * agenda; the staff whispers; afterwards the board grades the call and reveals their hand.
 */
import { Phone, PhoneCall } from 'lucide-react'
import { useEffect, useState } from 'react'
import { CallScreen } from '../components/redphone/CallScreen'
import { Debrief } from '../components/redphone/Debrief'
import { initials, type Counterpart, type DebriefResult, type Prepared } from '../components/redphone/types'
import { Card, Pill, Segmented, cx } from '../components/ui'
import { getJSON } from '../lib/api'

type Stage = 'setup' | 'preparing' | 'prep' | 'call' | 'scoring' | 'debrief'
type Difficulty = 'open' | 'tough' | 'hostile'

// Kept for the visit, so switching tabs never loses a call in progress or its debrief.
const kept: { stage: Stage; prepared: Prepared | null; result: DebriefResult | null } = { stage: 'setup', prepared: null, result: null }

export function RedPhone({ active }: { active: boolean }) {
  const [setup, setSetup] = useState<{ counterparts: Counterpart[]; hottest: string | null } | null>(null)
  const [stage, setStageRaw] = useState<Stage>(kept.stage)
  const [who, setWho] = useState<string>('china')
  const [topic, setTopic] = useState('')
  const [difficulty, setDifficulty] = useState<Difficulty>('tough')
  const [interpreter, setInterpreter] = useState(false)
  const [prepared, setPrepared] = useState<Prepared | null>(kept.prepared)
  const [result, setResult] = useState<DebriefResult | null>(kept.result)
  const [error, setError] = useState<string | null>(null)

  const setStage = (s: Stage) => {
    kept.stage = s
    setStageRaw(s)
  }

  useEffect(() => {
    if (!active || setup) return
    getJSON<{ counterparts: Counterpart[]; hottest: string | null }>('/api/redphone/setup')
      .then((s) => {
        setSetup(s)
        if (s.hottest) setWho(s.hottest)
      })
      .catch(() => setError('Could not reach the switchboard.'))
  }, [active, setup])

  const cp = setup?.counterparts.find((c) => c.id === who)

  const prepare = async (fromHeadlines = false) => {
    setError(null)
    setStage('preparing')
    let country = who
    let t = topic
    if (fromHeadlines && setup) {
      const hot = setup.counterparts.find((c) => c.id === setup.hottest) ?? setup.counterparts[0]
      country = hot.id
      t = hot.topics?.[0] ?? hot.default_topic
      setWho(country)
      setTopic(t)
    }
    try {
      const res = await fetch('/api/redphone/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ country, topic: t, difficulty }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail ?? `${res.status}`)
      const p = (await res.json()) as Prepared
      kept.prepared = p
      setPrepared(p)
      setStage('prep')
    } catch (err: any) {
      setError(String(err?.message ?? err))
      setStage('setup')
    }
  }

  const onEnd = async (transcript: { who: 'you' | 'them'; text: string }[], seconds: number) => {
    if (!prepared) return
    setStage('scoring')
    try {
      const res = await fetch(`/api/redphone/${prepared.id}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript, seconds }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail ?? `${res.status}`)
      const r = (await res.json()) as DebriefResult
      kept.result = r
      setResult(r)
      setStage('debrief')
    } catch (err: any) {
      setError(`Scoring failed: ${String(err?.message ?? err)}`)
      setStage('prep')
    }
  }

  const reset = () => {
    kept.prepared = null
    kept.result = null
    setPrepared(null)
    setResult(null)
    setStage('setup')
  }

  if (stage === 'call' && prepared) {
    return <CallScreen call={prepared} interpreter={interpreter} onEnd={onEnd} onCancel={() => setStage('prep')} />
  }

  if (stage === 'scoring') {
    return (
      <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
        <span className="h-10 w-10 animate-spin rounded-full border-2 border-line border-t-ink" />
        <p className="mt-4 text-[15px] font-[540]">The board is scoring the call</p>
        <p className="mt-1 text-[12.5px] text-ink-3">Their hand comes next</p>
      </div>
    )
  }

  if (stage === 'debrief' && result) {
    return (
      <Debrief
        r={result}
        onAgain={() => {
          kept.result = null
          setResult(null)
          setWho(result.counterpart.id)
          setTopic(result.topic)
          prepare()
        }}
        onNew={reset}
      />
    )
  }

  if ((stage === 'prep' || stage === 'preparing') && (prepared || stage === 'preparing')) {
    const p = prepared
    const c = p?.counterpart ?? cp
    if (stage === 'preparing' || !p || !c) {
      return (
        <div className="flex min-h-[420px] flex-col items-center justify-center text-center">
          <span className="h-10 w-10 animate-spin rounded-full border-2 border-line border-t-ink" />
          <p className="mt-4 text-[15px] font-[540]">Preparing the call</p>
          <p className="mt-1 text-[12.5px] text-ink-3">State is drafting your call sheet</p>
        </div>
      )
    }
    const sheet = p.callsheet
    return (
      <div className="mx-auto max-w-[1000px] space-y-4 pb-10">
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-5 bg-[#070a12] p-6 text-white">
            <Seal c={c} size={72} />
            <div className="min-w-0 flex-1">
              <div className="font-mono text-[11px] tracking-[0.14em] text-white/45 uppercase">Ready to call · fictional</div>
              <h2 className="mt-0.5 text-[24px] font-[580] tracking-[-0.03em]">{c.name}</h2>
              <p className="text-[13px] text-white/60">{c.title}</p>
              <p className="mt-1 text-[12.5px] text-white/50">{p.topic}{p.mood ? ` · Mood: ${p.mood}` : ''}</p>
            </div>
            <button
              onClick={() => setStage('call')}
              className="flex h-12 items-center gap-2 rounded-full bg-[#e5484d] px-6 text-[14px] font-[580] shadow-[0_10px_30px_-10px_rgba(229,72,77,.7)] hover:bg-[#d93f44]"
            >
              <PhoneCall size={17} /> Place the call
            </button>
          </div>
          <div className="grid gap-px bg-line md:grid-cols-2">
            <Block title="Goal" items={[sheet.objective ?? '']} />
            <Block title="Opener" items={[sheet.opener ?? '']} />
            <Block title="They'll ask" items={sheet.their_asks} />
            <Block title="We ask" items={sheet.our_asks} />
            <Block title="Landmines" items={sheet.landmines} />
            <div className="bg-panel p-5">
              <div className="mb-2 text-[12px] font-[600] text-ink-3 uppercase">If they push</div>
              {(sheet.if_they_push ?? []).map((x) => (
                <div key={x.they_say} className="mb-2 text-[13px] leading-snug">
                  <p className="text-ink-3">“{x.they_say}”</p>
                  <p className="text-ink">→ {x.you_say}</p>
                </div>
              ))}
            </div>
          </div>
        </Card>
        {error && <p className="rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{error}</p>}
        <button onClick={reset} className="text-[12.5px] text-ink-3 hover:text-ink">Choose someone else</button>
      </div>
    )
  }

  // ── Setup ───────────────────────────────────────────────────────────────────
  return (
    <div className="mx-auto max-w-[1000px] space-y-4 pb-10">
      <div className="relative overflow-hidden rounded-[22px] bg-[#070a12] p-7 text-white">
        <div className="pointer-events-none absolute inset-0 opacity-50" style={{ background: 'radial-gradient(40% 70% at 85% 30%, #e5484d33, transparent 70%)' }} />
        <div className="relative flex items-center gap-2 font-mono text-[11px] tracking-[0.14em] text-white/45 uppercase">
          <Phone size={13} className="text-[#e5484d]" /> Secure line
        </div>
        <h1 className="relative mt-2 text-[34px] leading-tight font-[600] tracking-[-0.04em]">The Red Phone</h1>
        <p className="relative mt-1 text-[14px] text-white/60">They have an agenda. You won't see it until you hang up.</p>
        <button
          onClick={() => prepare(true)}
          disabled={!setup}
          className="relative mt-5 flex h-11 items-center gap-2 rounded-full bg-white px-5 text-[13.5px] font-[560] text-black disabled:opacity-40"
        >
          <PhoneCall size={15} /> From today's headlines
        </button>
      </div>

      <Card className="p-5">
        <div className="mb-3 text-[13px] font-[560]">Who</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {(setup?.counterparts ?? []).map((c) => (
            <button
              key={c.id}
              onClick={() => {
                setWho(c.id)
                setTopic('')
              }}
              className={cx('relative overflow-hidden rounded-2xl bg-soft p-3 text-left ring-1 transition-colors', who === c.id ? 'ring-2 ring-ink' : 'ring-transparent hover:bg-[#ededef]')}
            >
              <span className="absolute inset-x-0 top-0 h-[3px]" style={{ background: `linear-gradient(90deg, ${c.colors[0]}, ${c.colors[1]})` }} />
              <div className="flex items-center gap-2.5">
                <Seal c={c} size={34} />
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-[560]">{c.country}</div>
                  <div className="truncate text-[11.5px] text-ink-3">{c.name}</div>
                </div>
              </div>
              {c.headlines ? <Pill tone="accent" className="mt-2 h-5 text-[10.5px]">{c.headlines} in the news</Pill> : null}
            </button>
          ))}
          {!setup && [0, 1, 2, 3].map((i) => <div key={i} className="h-[74px] animate-pulse rounded-2xl bg-soft" />)}
        </div>

        {cp && (
          <>
            <div className="mt-5 mb-2 text-[13px] font-[560]">About</div>
            <div className="flex flex-wrap gap-1.5">
              {[...(cp.topics ?? []), cp.default_topic].map((t) => (
                <button key={t} onClick={() => setTopic(t)} className={cx('max-w-full truncate rounded-full px-3 py-1.5 text-[12.5px]', topic === t ? 'bg-ink text-white' : 'bg-soft text-ink-2 hover:text-ink')}>
                  {t}
                </button>
              ))}
            </div>
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder={cp.default_topic}
              className="mt-2 h-10 w-full rounded-xl bg-soft px-3 text-[13.5px] outline-none focus:ring-1 focus:ring-[#cfd3f3]"
            />
          </>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Segmented<Difficulty>
            value={difficulty}
            onChange={setDifficulty}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'tough', label: 'Tough' },
              { value: 'hostile', label: 'Hostile' },
            ]}
          />
          <button onClick={() => setInterpreter((v) => !v)} className={cx('h-9 rounded-full px-3.5 text-[12.5px] font-[500]', interpreter ? 'bg-accent-soft text-accent' : 'bg-soft text-ink-2')}>
            Interpreter {interpreter ? 'on' : 'off'}
          </button>
          <span className="flex-1" />
          <button
            onClick={() => prepare()}
            disabled={!cp}
            className="flex h-11 items-center gap-2 rounded-full bg-ink px-5 text-[13.5px] font-[540] text-white disabled:opacity-30"
          >
            <Phone size={15} /> Prepare the call
          </button>
        </div>
        {error && <p className="mt-3 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad">{error}</p>}
        <p className="mt-4 text-[11.5px] text-ink-3">Every leader here is a fictional character.</p>
      </Card>
    </div>
  )
}

function Seal({ c, size }: { c: Counterpart; size: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full p-[2px]" style={{ width: size, height: size, background: `conic-gradient(from 210deg, ${c.colors[0]}, ${c.colors[1]}, ${c.colors[0]})` }}>
      <span className="flex h-full w-full items-center justify-center rounded-full bg-[#0b0f18] font-[600] text-white" style={{ fontSize: size * 0.32 }}>
        {initials(c.name)}
      </span>
    </span>
  )
}

function Block({ title, items }: { title: string; items?: string[] }) {
  const list = (items ?? []).filter(Boolean)
  return (
    <div className="bg-panel p-5">
      <div className="mb-2 text-[12px] font-[600] text-ink-3 uppercase">{title}</div>
      <ul className="space-y-1.5 text-[13px] leading-snug text-ink">
        {list.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  )
}
