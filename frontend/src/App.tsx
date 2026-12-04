import { Building2, ChartNoAxesCombined, FileText, Gavel, Globe2, LayoutGrid, Map, MessagesSquare, Phone, RefreshCw, ScrollText, Send, Swords, Users } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Boundary } from './components/Boundary'
import { DemoBadge, DemoNotice } from './components/DemoBadge'
import { Avatar, cx } from './components/ui'
import { getJSON, timeAgo, type Advisor, type Health, type Situation } from './lib/api'
import { publish } from './lib/commands'
import { DEMO } from './lib/demo'
import { VoiceAgent } from './voice/VoiceAgent'
import { Advisors } from './views/Advisors'
import { CityLab } from './views/CityLab'
import { Council } from './views/Council'
import { DailyBrief } from './views/DailyBrief'
import { Decisions } from './views/Decisions'
import { Earth } from './views/Earth'
import { Markets } from './views/Markets'
import { WarGame } from './views/WarGame'
import { Office } from './views/Office'
import { OrderStudio } from './views/OrderStudio'
import { RedPhone } from './views/RedPhone'
import { Roundtable } from './views/Roundtable'
import { PostCheck } from './views/PostCheck'
import { SituationRoom } from './views/SituationRoom'

type View = 'situation' | 'earth' | 'markets' | 'city' | 'council' | 'roundtable' | 'redphone' | 'orders' | 'wargame' | 'decisions' | 'brief' | 'post' | 'advisors' | 'office'

const NAV: { id: Exclude<View, 'office'>; label: string; icon: typeof Map; title: string; sub: string }[] = [
  { id: 'situation', label: 'Situation Room', icon: Map, title: 'Situation Room', sub: 'Live federal data' },
  { id: 'earth', label: 'Earth', icon: Globe2, title: 'Earth', sub: 'The planet, live' },
  { id: 'markets', label: 'Public opinion', icon: ChartNoAxesCombined, title: 'Public opinion', sub: 'Live, from the markets' },
  { id: 'city', label: 'City Lab', icon: Building2, title: 'City Lab', sub: 'Real cities in 3D' },
  { id: 'council', label: 'Council', icon: Users, title: 'Council Chamber', sub: 'Ask. Debate. Decide.' },
  { id: 'roundtable', label: 'Roundtable', icon: MessagesSquare, title: 'Roundtable', sub: 'The council, talking it out' },
  { id: 'redphone', label: 'Red Phone', icon: Phone, title: 'The Red Phone', sub: 'Call a foreign leader' },
  { id: 'orders', label: 'Order Studio', icon: ScrollText, title: 'Order Studio', sub: 'Draft, test, sign' },
  { id: 'wargame', label: 'War game', icon: Swords, title: 'War game', sub: 'Play a crisis forward' },
  { id: 'decisions', label: 'Decisions', icon: Gavel, title: 'Decision log', sub: 'Every call you made' },
  { id: 'brief', label: 'Daily Brief', icon: FileText, title: "President's Daily Brief", sub: 'From this morning’s feeds' },
  { id: 'post', label: 'Before you post', icon: Send, title: 'Before you post', sub: 'Five offices check it first' },
  { id: 'advisors', label: 'Offices', icon: LayoutGrid, title: 'The Cabinet', sub: 'Thirteen offices' },
]

type Route = { view: View; office: string | null; session: string | null }

function fromHash(): Route {
  const h = window.location.hash.slice(1)
  if (h.startsWith('office/')) return { view: 'office', office: h.slice(7), session: null }
  if (h.startsWith('council/')) return { view: 'council', office: null, session: h.slice(8) }
  return { view: NAV.some((n) => n.id === h) ? (h as View) : 'situation', office: null, session: null }
}

export default function App() {
  const [route, setRoute] = useState(fromHash)
  const [data, setData] = useState<Situation | null>(null)
  const [updated, setUpdated] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [roster, setRoster] = useState<{ advisors: Advisor[]; chief: Advisor | null }>({ advisors: [], chief: null })
  const [health, setHealth] = useState<Health | null>(null)
  const [record, setRecord] = useState(0)
  const [seed, setSeed] = useState<string | null>(null)
  const [, tick] = useState(0)
  const view = route.view

  // Tell the voice aide what is on screen.
  useEffect(() => {
    publish({ page: route.view === 'advisors' ? 'offices' : route.view, office: route.office })
  }, [route.view, route.office])

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      setData(await getJSON<Situation>('/api/situation'))
      setUpdated(new Date().toISOString())
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    load()
    getJSON<{ advisors: Advisor[]; chief: Advisor }>('/api/advisors').then(setRoster)
    getJSON<Health>('/api/health').then(setHealth).catch(() => {})
    // The server proves the engine with one tiny call at startup; pick that result up early.
    const early = setTimeout(() => getJSON<Health>('/api/health').then(setHealth).catch(() => {}), 7000)
    const poll = setInterval(load, 5 * 60_000)
    const clock = setInterval(() => {
      tick((t) => t + 1)
      getJSON<Health>('/api/health').then(setHealth).catch(() => {})
    }, 30_000)
    const onHash = () => {
      const r = fromHash()
      setRoute(r)
      // A council question handed over from an office's instruments.
      const handed = sessionStorage.getItem('resolute:seed')
      if (r.view === 'council' && handed) {
        sessionStorage.removeItem('resolute:seed')
        setSeed(handed)
      }
      document.querySelector('[data-scroll]')?.scrollTo({ top: 0 })
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      clearTimeout(early)
      clearInterval(poll)
      clearInterval(clock)
      window.removeEventListener('hashchange', onHash)
    }
  }, [load])

  const go = (hash: string) => {
    window.location.hash = hash
  }

  const recordChanged = () => {
    setRecord((n) => n + 1)
    getJSON<Health>('/api/health').then(setHealth).catch(() => {})
  }

  const ask = (q: string) => {
    setSeed(q)
    go('council')
  }

  const toPost = (draft: string) => {
    sessionStorage.setItem('resolute:post', draft)
    go('post')
  }

  const officeAdvisor = roster.advisors.find((a) => a.id === route.office)
  const current =
    view === 'office'
      ? { title: officeAdvisor?.person ?? 'Office', sub: officeAdvisor ? `${officeAdvisor.name} · ${officeAdvisor.office}` : '' }
      : NAV.find((n) => n.id === view)!

  return (
    <div className="flex h-full min-h-0">
      {/* Sidebar */}
      <aside className="hidden w-[240px] shrink-0 flex-col px-3 py-4 md:flex">
        <div className="flex items-center gap-2.5 px-2.5">
          <Avatar id="president" color="#c8102e" size={34} />
          <div className="leading-tight">
            <div className="text-[14px] font-[560] tracking-[-0.01em]">Resolute</div>
            <div className="text-[11.5px] text-ink-3">Office of the President</div>
          </div>
        </div>

        <nav className="mt-6 space-y-0.5">
          {NAV.map((n) => (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              className={cx(
                'flex h-9 w-full items-center gap-2.5 rounded-full px-3 text-[13.5px] transition-colors',
                view === n.id ? 'bg-[#e1e1e3] font-[500] text-ink' : 'text-ink-2 hover:bg-[#e7e7e9]',
              )}
            >
              <n.icon size={16} strokeWidth={1.75} />
              <span className="flex-1 text-left">{n.label}</span>
              {n.id === 'decisions' && health?.record && health.record.sessions - health.record.decided > 0 && (
                <span className="rounded-full bg-warn-soft px-1.5 text-[11px] font-[540] text-warn tnum" title="Awaiting your decision">
                  {health.record!.sessions - health.record!.decided}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="mt-7 px-3 text-[12px] font-[500] text-ink-3">Offices</div>
        <div className="scroll-thin mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {roster.advisors.map((a) => (
            <button
              key={a.id}
              onClick={() => go(`office/${a.id}`)}
              className={cx(
                'flex h-9 w-full items-center gap-2.5 rounded-full px-2 text-left text-[12.5px] transition-colors',
                route.office === a.id && view === 'office' ? 'bg-[#e1e1e3] text-ink' : 'text-ink-2 hover:bg-[#e7e7e9]',
              )}
            >
              <Avatar id={a.id} color={a.color} size={26} />
              <span className="min-w-0 leading-tight">
                <span className="block truncate font-[500] text-ink">{a.person}</span>
                <span className="block truncate text-[11px] text-ink-3">{a.name.replace(/^Director, |^Secretary of (the )?/, '')}</span>
              </span>
            </button>
          ))}
        </div>
        {DEMO && <DemoBadge className="mx-1 mt-3 max-w-full" />}
      </aside>

      {/* Main panel */}
      <main className="flex min-w-0 flex-1 flex-col py-2 pr-2 pl-2 md:pl-0">
        <div className="flex min-h-0 flex-1 flex-col rounded-[18px] bg-[#f7f7f8] ring-1 ring-line">
          <header className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-4">
            <div>
              <h1 className="text-[20px] font-[540] tracking-[-0.025em]">{current.title}</h1>
              <p className="text-[13px] text-ink-3">{current.sub}</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex gap-1 md:hidden">
                {NAV.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => go(n.id)}
                    aria-label={n.label}
                    className={cx(
                      'flex h-9 w-9 items-center justify-center rounded-full',
                      view === n.id ? 'bg-ink text-white' : 'bg-panel text-ink-2 ring-1 ring-line',
                    )}
                  >
                    <n.icon size={16} strokeWidth={1.75} />
                  </button>
                ))}
              </div>
              {view === 'situation' && (
                <button
                  onClick={load}
                  className="hidden h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-[12.5px] text-ink-2 ring-1 ring-line hover:text-ink sm:flex"
                >
                  <RefreshCw size={13} strokeWidth={1.75} className={cx(refreshing && 'animate-spin')} />
                  {updated ? `Updated ${timeAgo(updated)}` : 'Loading'}
                </button>
              )}
            </div>
          </header>
          <div
            data-scroll
            className={cx('min-h-0 flex-1 px-6 pb-6', view === 'council' || view === 'roundtable' || view === 'earth' ? 'overflow-hidden' : 'scroll-thin overflow-y-auto')}
          >
            {/* Views stay mounted so their 3D scenes and running work survive navigation. */}
            <div className={cx('h-full', view !== 'situation' && 'hidden')}>
              <Boundary name="Situation Room"><SituationRoom data={data} onAsk={ask} /></Boundary>
            </div>
            <div className={cx('h-full', view !== 'earth' && 'hidden')}>
              <Boundary name="Earth"><Earth active={view === 'earth'} /></Boundary>
            </div>
            <div className={cx(view !== 'markets' && 'hidden')}>
              <Boundary name="Markets"><Markets active={view === 'markets'} /></Boundary>
            </div>
            <div className={cx('h-full', view !== 'city' && 'hidden')}>
              <Boundary name="City Lab"><CityLab active={view === 'city'} /></Boundary>
            </div>
            <div className={cx('h-full', view !== 'council' && 'hidden')}>
              <Boundary name="Council"><Council
                advisors={roster.advisors}
                seed={seed}
                onSeedUsed={() => setSeed(null)}
                openId={route.session}
                onRecordChanged={recordChanged}
                active={view === 'council'}
              /></Boundary>
            </div>
            <div className={cx('h-full', view !== 'roundtable' && 'hidden')}>
              <Boundary name="Roundtable"><Roundtable advisors={roster.advisors} active={view === 'roundtable'} /></Boundary>
            </div>
            <div className={cx('h-full', view !== 'redphone' && 'hidden')}>
              <Boundary name="Red Phone"><RedPhone active={view === 'redphone'} /></Boundary>
            </div>
            <div className={cx(view !== 'orders' && 'hidden')}>
              <Boundary name="Order Studio"><OrderStudio active={view === 'orders'} /></Boundary>
            </div>
            <div className={cx(view !== 'wargame' && 'hidden')}>
              <Boundary name="War game"><WarGame advisors={roster.advisors} active={view === 'wargame'} /></Boundary>
            </div>
            <div className={cx(view !== 'decisions' && 'hidden')}>
              <Boundary name="Decisions"><Decisions advisors={roster.advisors} active={view === 'decisions'} version={record} onChanged={recordChanged} /></Boundary>
            </div>
            <div className={cx(view !== 'brief' && 'hidden')}>
              <Boundary name="Daily Brief"><DailyBrief active={view === 'brief'} onRecordChanged={recordChanged} /></Boundary>
            </div>
            <div className={cx(view !== 'post' && 'hidden')}>
              <Boundary name="Before you post"><PostCheck advisors={roster.advisors} active={view === 'post'} /></Boundary>
            </div>
            <div className={cx(view !== 'advisors' && 'hidden')}>
              <Boundary name="Offices"><Advisors advisors={roster.advisors} chief={roster.chief} desks={data?.desks ?? {}} /></Boundary>
            </div>
            {view === 'office' && route.office && (
              <Boundary name="Office"><Office id={route.office} advisors={roster.advisors} data={data} onPost={toPost} /></Boundary>
            )}
          </div>
        </div>
      </main>
      {DEMO ? (
        <>
          <DemoNotice />
          <DemoBadge className="fixed bottom-3 left-1/2 z-50 max-w-[92vw] -translate-x-1/2 shadow-sm md:hidden" />
        </>
      ) : (
        <VoiceAgent />
      )}
    </div>
  )
}
