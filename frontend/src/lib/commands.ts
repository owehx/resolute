/**
 * The command bus: how the voice aide (or anything else) drives a view.
 *
 * Views register handlers for the commands they own (`handle`), and publish what is
 * on screen (`publish`) so the aide can see it (`getContext`). The aide sends a
 * command (`send`) and gets a result it can speak. Views are mounted (hidden) at
 * startup, except Office, which mounts on its route — `send` waits briefly for a
 * handler to appear so "navigate then act" works.
 */

export type Command =
  | { type: 'ask_council'; question: string; advisors?: string[] }
  | { type: 'follow_up'; question: string }
  | { type: 'record_decision'; choice: string; note?: string }
  | { type: 'start_wargame'; scenario: string; custom?: string }
  | { type: 'focus_globe'; place: string }
  | { type: 'check_post'; draft: string }
  | { type: 'write_daily_brief' }
  | { type: 'run_office_tool'; office: string; tool: string; input?: string }

export type CommandType = Command['type']
export type CommandResult = { ok: boolean; message: string; data?: unknown }
type Handler<T extends CommandType> = (c: Extract<Command, { type: T }>) => Promise<CommandResult> | CommandResult

const handlers = new Map<CommandType, Handler<any>>()
const waiters = new Map<CommandType, (() => void)[]>()

/** Register the handler for one command type. Returns an unregister function. */
export function handle<T extends CommandType>(type: T, fn: Handler<T>): () => void {
  handlers.set(type, fn)
  waiters.get(type)?.forEach((w) => w())
  waiters.delete(type)
  return () => {
    if (handlers.get(type) === fn) handlers.delete(type)
  }
}

/** Send a command; waits up to `timeoutMs` for a handler to register. Never throws. */
export async function send(c: Command, timeoutMs = 5000): Promise<CommandResult> {
  if (!handlers.has(c.type)) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, timeoutMs)
      const list = waiters.get(c.type) ?? []
      list.push(() => {
        clearTimeout(t)
        resolve()
      })
      waiters.set(c.type, list)
    })
  }
  const fn = handlers.get(c.type)
  if (!fn) return { ok: false, message: `Nothing on screen can handle "${c.type}" right now.` }
  try {
    return await fn(c as never)
  } catch (err: any) {
    return { ok: false, message: String(err?.message ?? err) }
  }
}

/* ── What is on screen, for the aide ───────────────────────────────────────── */

export type ScreenContext = {
  page?: string
  office?: string | null
  council?: {
    id?: string
    question: string
    phase: string
    options?: string[]
    decision?: { choice: string; note?: string } | null
    memoExcerpt?: string
  } | null
  wargame?: { title?: string; turn?: number; headline?: string; options?: string[] } | null
  [key: string]: unknown
}

let ctx: ScreenContext = {}
const listeners = new Set<(c: ScreenContext) => void>()

export function publish(patch: Partial<ScreenContext>) {
  ctx = { ...ctx, ...patch }
  listeners.forEach((l) => l(ctx))
}

export function getContext(): ScreenContext {
  return ctx
}

export function subscribe(fn: (c: ScreenContext) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// For headless tests and the console: drive the app without a microphone.
if (typeof window !== 'undefined') (window as any).__resolute = { send, getContext }
