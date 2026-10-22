import { FileText, LayoutGrid, Map, RefreshCw, Send, Users } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Avatar, cx } from './components/ui'
import { getJSON, timeAgo, type Advisor, type Situation } from './lib/api'
import { Advisors } from './views/Advisors'
import { Council } from './views/Council'
import { DailyBrief } from './views/DailyBrief'
import { Office } from './views/Office'
import { PostCheck } from './views/PostCheck'
import { SituationRoom } from './views/SituationRoom'

type View = 'situation' | 'council' | 'brief' | 'post' | 'advisors' | 'office'

const NAV: { id: Exclude<View, 'office'>; label: string; icon: typeof Map; title: string; sub: string }[] = [
  { id: 'situation', label: 'Situation Room', icon: Map, title: 'Situation Room', sub: 'Live federal data across the country' },
  { id: 'council', label: 'Council', icon: Users, title: 'Council Chamber', sub: 'Put a decision to the Cabinet — they argue it out, you get a memo' },
  { id: 'brief', label: 'Daily Brief', icon: FileText, title: "President's Daily Brief", sub: 'Written from this morning’s feeds' },
  { id: 'post', label: 'Before you post', icon: Send, title: 'Before you post', sub: 'Five offices check it before the world sees it' },
  { id: 'advisors', label: 'Offices', icon: LayoutGrid, title: 'The Cabinet', sub: 'Thirteen offices, each with its own desk' },
]

function fromHash(): { view: View; office: string | null } {
  const h = window.location.hash.slice(1)
  if (h.startsWith('office/')) return { view: 'office', office: h.slice(7) }
  return { view: NAV.some((n) => n.id === h) ? (h as View) : 'situation', office: null }
}

export default function App() {
  const [route, setRoute] = useState(fromHash)
  const [data, setData] = useState<Situation | null>(null)
  const [updated, setUpdated] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [roster, setRoster] = useState<{ advisors: Advisor[]; chief: Advisor | null }>({ advisors: [], chief: null })
  const [health, setHealth] = useState<{ provider: string; model: string } | null>(null)
  const [seed, setSeed] = useState<string | null>(null)
  const [, tick] = useState(0)
  const view = route.view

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
    getJSON<{ provider: string; model: string }>('/api/health').then(setHealth).catch(() => {})
    const poll = setInterval(load, 5 * 60_000)
    const clock = setInterval(() => {
      tick((t) => t + 1)
      getJSON<{ provider: string; model: string }>('/api/health').then(setHealth).catch(() => {})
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
      clearInterval(poll)
      clearInterval(clock)
      window.removeEventListener('hashchange', onHash)
    }
  }, [load])

  const go = (hash: string) => {
    window.location.hash = hash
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
              {n.label}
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

        <div className="mt-3 rounded-2xl bg-[#e7e7e9] px-3.5 py-3">
          <div className="text-[12px] font-[500]">Reasoning engine</div>
          <div className="mt-0.5 text-[12px] text-ink-2">
            {health
              ? health.provider === 'claude-local'
                ? `Claude (local) · ${health.model}`
                : health.provider === 'codex-local'
                  ? 'GPT via Codex (local)'
                  : `Gemini · ${health.model}`
              : 'Connecting…'}
          </div>
          <div className="text-[11.5px] text-ink-3">Claude first, Codex if Claude is out</div>
        </div>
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
            className={cx('min-h-0 flex-1 px-6 pb-6', view === 'council' ? 'overflow-hidden' : 'scroll-thin overflow-y-auto')}
          >
            {/* Views stay mounted so their 3D scenes and running work survive navigation. */}
            <div className={cx('h-full', view !== 'situation' && 'hidden')}>
              <SituationRoom data={data} onAsk={ask} />
            </div>
            <div className={cx('h-full', view !== 'council' && 'hidden')}>
              <Council advisors={roster.advisors} seed={seed} onSeedUsed={() => setSeed(null)} active={view === 'council'} />
            </div>
            <div className={cx(view !== 'brief' && 'hidden')}>
              <DailyBrief active={view === 'brief'} />
            </div>
            <div className={cx(view !== 'post' && 'hidden')}>
              <PostCheck advisors={roster.advisors} active={view === 'post'} />
            </div>
            <div className={cx(view !== 'advisors' && 'hidden')}>
              <Advisors advisors={roster.advisors} chief={roster.chief} desks={data?.desks ?? {}} />
            </div>
            {view === 'office' && route.office && (
              <Office id={route.office} advisors={roster.advisors} data={data} onPost={toPost} />
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
