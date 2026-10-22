import type { ReactNode } from 'react'

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ')
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cx('rounded-2xl bg-panel ring-1 ring-line', className)}>{children}</section>
}

export function CardHead({ title, hint, right }: { title: string; hint?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
      <div className="flex min-w-0 items-baseline gap-2">
        <h2 className="text-[14px] font-[540] tracking-[-0.01em]">{title}</h2>
        {hint && <span className="truncate text-[12.5px] text-ink-3">{hint}</span>}
      </div>
      {right}
    </div>
  )
}

export function Pill({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode
  tone?: 'neutral' | 'accent' | 'good' | 'bad' | 'warn'
  className?: string
}) {
  const tones = {
    neutral: 'bg-soft text-ink-2',
    accent: 'bg-accent-soft text-accent',
    good: 'bg-good-soft text-good',
    bad: 'bg-bad-soft text-bad',
    warn: 'bg-warn-soft text-warn',
  }
  return (
    <span
      className={cx(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-[500] whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="inline-flex flex-wrap gap-1 rounded-full bg-soft p-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'h-7 rounded-full px-3 text-[12.5px] font-[480] transition-colors',
            value === o.value ? 'bg-panel text-ink ring-1 ring-line' : 'text-ink-2 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Monogram({ text, color, size = 34 }: { text: string; color: string; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-[560] text-white"
      style={{ background: color, width: size, height: size, fontSize: size * 0.3, letterSpacing: '0.02em' }}
    >
      {text}
    </span>
  )
}

export function Spark({
  values,
  width = 120,
  height = 34,
  color = 'var(--color-accent)',
}: {
  values: number[]
  width?: number
  height?: number
  color?: string
}) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * width,
    height - 3 - ((v - min) / span) * (height - 6),
  ])
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const [lx, ly] = pts[pts.length - 1]
  return (
    <svg width={width} height={height} className="overflow-visible">
      <path d={d} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={lx} cy={ly} r={2.6} fill={color} />
    </svg>
  )
}

export function Meter({ value, color }: { value: number; color: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-soft">
      <div
        className="h-full rounded-full transition-[width] duration-700 ease-out"
        style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }}
      />
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-xl bg-soft', className)} />
}

export const STANCE_TONE: Record<string, 'good' | 'bad' | 'warn'> = {
  SUPPORT: 'good',
  OPPOSE: 'bad',
  CONDITIONAL: 'warn',
}

export const STANCE_COLOR: Record<string, string> = {
  SUPPORT: 'var(--color-good)',
  OPPOSE: 'var(--color-bad)',
  CONDITIONAL: 'var(--color-warn)',
}

/** Portraits that exist; any other seat shows the official's initials until its portrait is generated. */
const PORTRAITS = new Set(['president', 'cos', 'nsa'])
export const hasPortrait = (id: string) => PORTRAITS.has(id)

const INITIALS: Record<string, string> = {
  president: 'P', cos: 'DW', nsa: 'CD', state: 'EB', defense: 'RK', treasury: 'HW', nec: 'PR', dhs: 'MV',
  dni: 'AK', counsel: 'MH', energy: 'SO', hhs: 'AW', ostp: 'KM', omb: 'LB', comms: 'JH',
}

/** An official's portrait, cropped to the face, in a circle. */
export function Avatar({ id, color, size = 34, title }: { id: string; color: string; size?: number; title?: string }) {
  return (
    <span
      title={title}
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-[560] text-white"
      style={{ width: size, height: size, background: '#1f2533', fontSize: size * 0.34, letterSpacing: '0.02em' }}
    >
      {hasPortrait(id) ? (
        <img
          src={`/portraits/${id}.jpg`}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover select-none"
          style={{ objectPosition: '50% 22%' }}
        />
      ) : (
        <>
          <span className="absolute inset-x-0 bottom-0 h-[3px]" style={{ background: color }} />
          {INITIALS[id] ?? id.slice(0, 2).toUpperCase()}
        </>
      )}
    </span>
  )
}

/** A large portrait panel (office hero, roster), or a formal placeholder until the photo exists. */
export function Portrait({ id, color, className, label }: { id: string; color: string; className?: string; label?: string }) {
  return hasPortrait(id) ? (
    <img src={`/portraits/${id}.jpg`} alt={label ?? ''} className={cx('object-cover', className)} style={{ objectPosition: '50% 25%' }} draggable={false} />
  ) : (
    <div className={cx('relative flex items-center justify-center bg-[#1f2533] text-white', className)}>
      <span className="text-[40px] font-[520] tracking-[0.04em] opacity-90">{INITIALS[id] ?? ''}</span>
      <span className="absolute inset-x-0 bottom-0 h-1.5" style={{ background: color }} />
    </div>
  )
}
