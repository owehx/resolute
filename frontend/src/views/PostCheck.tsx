/**
 * Before you post. The President drafts a post; five offices check it at once —
 * press, legal, markets, allies, security — and the verdicts land side by side
 * with a fix and, where one is needed, better words.
 */
import { ArrowUpRight, Check, Loader2, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Avatar, Card, cx } from '../components/ui'
import { go, stream, type Advisor } from '../lib/api'
import { handle } from '../lib/commands'

type Review = { status: 'waiting' | 'working' | 'done' | 'error'; data?: any; error?: string }

const LENS: Record<string, string> = {
  comms: 'Press & public',
  counsel: 'Legal',
  treasury: 'Markets',
  state: 'Allies',
  nsa: 'Security',
}

const EXAMPLES = [
  'Big news: starting Monday, 25% tariffs on every car made in Europe. They have ripped us off for decades. No more!',
  'The Fed should cut rates by a full point TODAY. Jerome is costing American families a fortune!',
  'Our great Navy is moving two carrier groups toward the Taiwan Strait this week. China should take note.',
]

const VERDICT = {
  GO: { label: 'Go', cls: 'bg-good-soft text-good' },
  CAUTION: { label: 'Caution', cls: 'bg-warn-soft text-warn' },
  STOP: { label: 'Stop', cls: 'bg-bad-soft text-bad' },
} as const

export function PostCheck({ advisors, active }: { advisors: Advisor[]; active: boolean }) {
  const byId = Object.fromEntries(advisors.map((a) => [a.id, a]))
  const [draft, setDraft] = useState('')
  const [checked, setChecked] = useState('')
  const [reviews, setReviews] = useState<Record<string, Review>>({})
  const [running, setRunning] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!active) return
    const seeded = sessionStorage.getItem('resolute:post')
    if (seeded) {
      sessionStorage.removeItem('resolute:post')
      setDraft(seeded)
      check(seeded)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const check = async (text: string) => {
    if (!text.trim() || running) return
    setChecked(text.trim())
    setRunning(true)
    setReviews(Object.fromEntries(Object.keys(LENS).map((id) => [id, { status: 'waiting' }])))
    const set = (id: string, r: Review) => setReviews((all) => ({ ...all, [id]: r }))
    try {
      await stream('/api/post-check', { draft: text.trim() }, (e) => {
        if (e.type === 'review_start') set(e.id, { status: 'working' })
        if (e.type === 'review') set(e.id, { status: 'done', data: e.data })
        if (e.type === 'review_error') set(e.id, { status: 'error', error: e.error })
      })
    } finally {
      setRunning(false)
    }
  }

  /* ── Voice / command bus ── */
  const latest = useRef({ check, running })
  latest.current = { check, running }
  useEffect(
    () =>
      handle('check_post', (c) => {
        const text = c.draft?.trim()
        if (!text || text.length < 3) return { ok: false, message: 'I need the words of the post to check.' }
        if (!window.location.hash.startsWith('#post')) go('post')
        if (latest.current.running) return { ok: false, message: 'A check is already running; give it a few seconds.' }
        setDraft(text)
        latest.current.check(text)
        return { ok: true, message: 'Five offices are checking it now: press, legal, markets, allies and security.' }
      }),
    [],
  )

  const done = Object.values(reviews).filter((r) => r.status === 'done')
  const worst = done.some((r) => r.data?.verdict === 'STOP')
    ? 'STOP'
    : done.some((r) => r.data?.verdict === 'CAUTION')
      ? 'CAUTION'
      : done.length
        ? 'GO'
        : null
  const finished = !running && done.length > 0
  const rewrite = reviews.comms?.data?.rewrite as string | undefined

  return (
    <div className="mx-auto max-w-[1180px] space-y-4 pb-8">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* The draft */}
        <Card className="p-5">
          <div className="flex items-center gap-3">
            <Avatar id="president" color="#c8102e" size={46} />
            <div className="leading-tight">
              <div className="text-[15px] font-[560]">The President</div>
              <div className="text-[12.5px] text-ink-3">@POTUS · draft</div>
            </div>
          </div>
          <textarea
            ref={box}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={5}
            placeholder="Write the post. Nothing goes out from here — it only gets checked."
            className="mt-4 block w-full resize-none bg-transparent text-[19px] leading-snug outline-none placeholder:text-ink-3"
          />
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className={cx('tnum text-[12.5px]', draft.length > 500 ? 'text-bad' : 'text-ink-3')}>{draft.length} characters</span>
            <button
              onClick={() => check(draft)}
              disabled={!draft.trim() || running}
              className="flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-[14px] font-[500] text-white disabled:opacity-30"
            >
              {running ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} strokeWidth={1.75} />}
              Check before posting
            </button>
          </div>
        </Card>

        <Card className="p-5">
          <div className="text-[14px] font-[540]">Five offices, twenty seconds</div>
          <p className="mt-1 text-[13px] text-ink-2">
            A post can move markets, start a lawsuit or rattle an ally. Each office reads it through its own lens before
            it goes anywhere.
          </p>
          <div className="mt-4 space-y-2">
            {Object.entries(LENS).map(([id, lens]) =>
              byId[id] ? (
                <div key={id} className="flex items-center gap-2.5">
                  <Avatar id={id} color={byId[id].color} size={28} />
                  <span className="text-[13px] font-[500]">{lens}</span>
                  <span className="truncate text-[12.5px] text-ink-3">{byId[id].person}</span>
                </div>
              ) : null,
            )}
          </div>
        </Card>
      </div>

      {!checked && (
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              onClick={() => {
                setDraft(e)
                check(e)
              }}
              className="max-w-[380px] rounded-2xl bg-panel px-4 py-3 text-left text-[13px] text-ink-2 ring-1 ring-line hover:text-ink"
            >
              “{e}”
            </button>
          ))}
        </div>
      )}

      {checked && (
        <>
          {worst && (
            <div
              className={cx(
                'flex flex-wrap items-center gap-3 rounded-2xl px-5 py-4',
                worst === 'STOP' ? 'bg-bad-soft' : worst === 'CAUTION' ? 'bg-warn-soft' : 'bg-good-soft',
              )}
            >
              <span className={cx('text-[22px] font-[620] tracking-[-0.02em]', VERDICT[worst].cls.split(' ')[1])}>
                {worst === 'STOP' ? "Don't post this" : worst === 'CAUTION' ? 'Post it with changes' : 'Clear to post'}
              </span>
              <span className="text-[13px] text-ink-2">
                {finished ? `${done.length} of 5 offices reviewed` : `${done.length} of 5 in…`}
              </span>
              {rewrite && finished && (
                <button
                  onClick={() => {
                    setDraft(rewrite)
                    box.current?.focus()
                  }}
                  className="ml-auto flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-[500] text-white"
                >
                  Use the Communications rewrite <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {Object.keys(LENS).map((id) => (
              <ReviewCard key={id} advisor={byId[id]} lens={LENS[id]} review={reviews[id]} onUse={(t) => setDraft(t)} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function ReviewCard({
  advisor,
  lens,
  review,
  onUse,
}: {
  advisor?: Advisor
  lens: string
  review?: Review
  onUse: (t: string) => void
}) {
  if (!advisor || !review) return null
  const d = review.data
  const v = d?.verdict as keyof typeof VERDICT | undefined
  return (
    <Card className={cx('flex flex-col p-5 transition-opacity', review.status === 'waiting' && 'opacity-50')}>
      <div className="flex items-center gap-3">
        <Avatar id={advisor.id} color={advisor.color} size={40} />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-[540]">{lens}</div>
          <div className="truncate text-[12px] text-ink-3">{advisor.person}</div>
        </div>
        {v && VERDICT[v] ? (
          <span className={cx('rounded-full px-3 py-1 text-[12.5px] font-[600]', VERDICT[v].cls)}>{VERDICT[v].label}</span>
        ) : review.status === 'error' ? (
          <span className="text-[12px] text-bad">Unavailable</span>
        ) : (
          <Loader2 size={15} className="animate-spin text-ink-3" />
        )}
      </div>
      {d && (
        <div className="mt-3 space-y-2">
          <p className="text-[14.5px] leading-snug font-[520]">{d.headline}</p>
          <p className="text-[13px] text-ink-2">{d.why}</p>
          {d.fix && (
            <p className="rounded-xl bg-soft px-3 py-2 text-[13px]">
              <span className="font-[540]">Fix · </span>
              {d.fix}
            </p>
          )}
          {d.rewrite && (
            <button
              onClick={() => onUse(d.rewrite)}
              className="block w-full rounded-xl bg-accent-soft px-3 py-2 text-left text-[13px] text-accent hover:opacity-90"
            >
              <span className="font-[540]">
                <Check size={12} className="mr-1 inline" />
                Use these words ·{' '}
              </span>
              “{d.rewrite}”
            </button>
          )}
        </div>
      )}
      {review.status === 'error' && <p className="mt-3 text-[12.5px] text-bad">{review.error}</p>}
    </Card>
  )
}
