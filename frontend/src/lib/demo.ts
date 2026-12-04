/**
 * Demo replay (build with VITE_DEMO=1).
 *
 * The AI behind Resolute runs on a local machine, so the public build serves
 * responses recorded from a real backend instead: every GET comes from
 * /demo/api/*.json, a few representative streams are replayed from
 * /demo/sse/*.json at their recorded pace, and anything else gets a clear
 * "this is a recorded demo" notice instead of an error.
 */

export const DEMO = import.meta.env.VITE_DEMO === '1'
export const REPO_URL = 'https://github.com/owehx/resolute'
export const NOTICE = 'Live AI runs locally — this is a recorded demo.'

type Recording = { file: string; path: string; body: any }
type Stream = { path: string; body: any; events: [number, any][] }

const realFetch = window.fetch.bind(window)
let index: Promise<Recording[]> | null = null
const recordings = (): Promise<Recording[]> =>
  (index ??= realFetch('/demo/sse/index.json').then((r) => r.json() as Promise<Recording[]>))

/** Same rule the recorder used to name files: the URL after /api/, with anything unusual as `_`. */
const keyOf = (pathAndQuery: string) => pathAndQuery.replace(/^\/api\//, '').replace(/[^A-Za-z0-9._-]/g, '_')

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

export function notify(message = NOTICE) {
  window.dispatchEvent(new CustomEvent('resolute:demo-notice', { detail: message }))
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

/** Which recording, if any, answers this POST. */
async function match(path: string, body: any): Promise<Recording | null> {
  const all = await recordings()
  const on = all.filter((r) => r.path === path)
  if (!on.length) return null
  if (path === '/api/council') return /export control|chip/.test(norm(body?.question)) ? on[0] : null
  if (path === '/api/brief') return on[0]
  if (path === '/api/post-check') return on.find((r) => norm(r.body.draft) === norm(body?.draft)) ?? null
  if (/^\/api\/offices\/[^/]+\/run$/.test(path))
    return on.find((r) => r.body.tool === body?.tool && norm(r.body.input) === norm(body?.input)) ?? null
  if (path === '/api/wargame/start') return on.find((r) => r.body.scenario === body?.scenario && !body?.custom) ?? null
  if (path === '/api/wargame/turn') return body?.history?.length === 1 ? on[0] : null
  return null
}

/** Replay a recorded stream as server-sent events, at the recorded pace (a little brisker). */
function replay(rec: Stream, signal?: AbortSignal | null): Response {
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setTimeout> | undefined
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      let i = 0
      let prev = 0
      const abort = () => {
        clearTimeout(timer)
        try {
          ctrl.error(new DOMException('Aborted', 'AbortError'))
        } catch {
          /* already closed */
        }
      }
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort)
      const next = () => {
        if (i >= rec.events.length) {
          signal?.removeEventListener('abort', abort)
          ctrl.close()
          return
        }
        const [t, e] = rec.events[i++]
        // Keep the rhythm of the real run, compressed, with long waits clipped.
        const gap = Math.min(1200, Math.max(0, (t - prev) * 1000 * 0.7))
        prev = t
        timer = setTimeout(() => {
          ctrl.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
          next()
        }, gap)
      }
      next()
    },
    cancel() {
      clearTimeout(timer)
    },
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

/** An SSE answer that every streaming view understands as a polite stop. */
function noticeStream(): Response {
  const events = [
    // Before-you-post reports per office; everything else reads the plain error.
    ...['comms', 'counsel', 'treasury', 'state', 'nsa'].map((id) => ({ type: 'review_error', id, error: NOTICE })),
    { type: 'error', error: NOTICE, id: 'demo' },
    { type: 'done', saved: false },
  ]
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

const STREAMING = [
  /^\/api\/council$/,
  /^\/api\/brief$/,
  /^\/api\/post-check$/,
  /^\/api\/offices\/[^/]+\/run$/,
  /^\/api\/advisors\/[^/]+\/chat$/,
  /^\/api\/wargame\/(start|turn|report)$/,
  /^\/api\/orders\/(draft|gauntlet|revise)$/,
  /^\/api\/roundtable\/(turn|close)$/,
]

async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : null
  const raw = req ? req.url : String(input)
  const url = new URL(raw, window.location.origin)
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init)

  const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
  const path = url.pathname

  if (method === 'GET') {
    // The voice aide needs a live key; the demo has none.
    if (path === '/api/voice/status') return json({ enabled: false })
    const r = await realFetch(`/demo/api/${keyOf(path + url.search)}.json`)
    const type = r.headers.get('Content-Type') ?? ''
    if (r.ok && type.includes('json')) return r
    return json({ detail: 'Not in the recorded demo' }, 404)
  }

  let body: any = null
  try {
    body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
  } catch {
    /* not JSON */
  }

  const rec = method === 'POST' ? await match(path, body) : null
  if (rec) {
    const data: Stream = await realFetch(`/demo/sse/${rec.file}`).then((r) => r.json())
    return replay(data, init?.signal ?? req?.signal)
  }

  notify()
  if (STREAMING.some((re) => re.test(path))) return noticeStream()
  return json({ detail: NOTICE }, 503)
}

export function installDemo() {
  window.fetch = demoFetch as typeof window.fetch
}
