/**
 * The Cabinet Room. A photograph of the room, the officials seated around it as
 * portraits, and the session playing out on top: whoever is speaking lights up,
 * finished officials show their stance and confidence, and during the debate an
 * arc is drawn from each official to the colleague they are answering.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useVoice } from './audio/engine'
import { VoiceRing } from './audio/room'
import { Avatar, cx } from './ui'

export type SeatState = 'empty' | 'idle' | 'waiting' | 'speaking' | 'done' | 'error'

export type ChamberSeat = {
  id: string
  short: string
  name: string
  color: string
  state: SeatState
  stance?: string | null
  confidence?: number | null
  person?: string
}

export type Arc = { from: string; to: string; color: string; live?: boolean }

const STANCE: Record<string, { label: string; color: string }> = {
  SUPPORT: { label: 'Support', color: '#16a34a' },
  OPPOSE: { label: 'Oppose', color: '#e5484d' },
  CONDITIONAL: { label: 'Conditional', color: '#d97706' },
}

/** Seats around an ellipse: the President at the left end, the Chief at the right. */
function layout(n: number) {
  const left = Math.ceil(n / 2)
  const right = n - left
  const span = (count: number, from: number, to: number) =>
    Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 1)) / (count + 1))
  return [...span(left, Math.PI * 1.1, Math.PI * 1.9), ...span(right, Math.PI * 0.9, Math.PI * 0.1)]
}

export function CabinetRoom({
  seats,
  chief,
  president = 'idle',
  arcs = [],
  onSelect,
  className,
}: {
  seats: ChamberSeat[]
  chief: SeatState
  president?: SeatState
  arcs?: Arc[]
  onSelect?: (id: string) => void
  className?: string
  active?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 400 })

  useEffect(() => {
    if (!box.current) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])

  const pos = useMemo(() => {
    const cx0 = size.w / 2
    const cy0 = size.h * 0.5
    const rx = Math.min(size.w * 0.33, size.h * 1.1)
    const ry = size.h * 0.3
    const angles = layout(seats.length)
    const map: Record<string, { x: number; y: number }> = {}
    seats.forEach((s, i) => (map[s.id] = { x: cx0 + Math.cos(angles[i]) * rx, y: cy0 + Math.sin(angles[i]) * ry }))
    map.president = { x: cx0 - rx - Math.min(size.w * 0.07, 90), y: cy0 }
    map.cos = { x: cx0 + rx + Math.min(size.w * 0.07, 90), y: cy0 }
    return map
  }, [seats, size])

  const seat = Math.max(38, Math.min(56, size.w / 19, size.h / 7))
  // Whoever is being heard aloud right now (Hear the room).
  const heard = useVoice()
  const voiceOf = heard.group?.startsWith('council:') && heard.current ? heard.current.speaker : null

  return (
    <div ref={box} className={cx('relative overflow-hidden bg-[#2a2420] select-none', className)}>
      <svg className="absolute inset-0" width={size.w} height={size.h}>
        <rect width={size.w} height={size.h} fill="#1b1d22" />
        <ellipse cx={size.w / 2} cy={size.h * 0.5} rx={Math.min(size.w * 0.33, size.h * 1.1) + 110} ry={size.h * 0.44} fill="#23262c" />
        <ellipse cx={size.w / 2} cy={size.h * 0.5} rx={Math.min(size.w * 0.33, size.h * 1.1) * 0.78} ry={size.h * 0.17} fill="#5a3a26" />
        <ellipse cx={size.w / 2} cy={size.h * 0.5} rx={Math.min(size.w * 0.33, size.h * 1.1) * 0.74} ry={size.h * 0.15} fill="#6b4630" />
      </svg>

      {/* Debate arcs */}
      <svg className="pointer-events-none absolute inset-0" width={size.w} height={size.h}>
        {arcs.map((a, i) => {
          const p = pos[a.from]
          const q = pos[a.to]
          if (!p || !q) return null
          const mx = (p.x + q.x) / 2
          const my = (p.y + q.y) / 2 - size.h * 0.18
          return (
            <path
              key={`${a.from}-${a.to}-${i}`}
              d={`M${p.x},${p.y} Q${mx},${my} ${q.x},${q.y}`}
              fill="none"
              stroke={a.color}
              strokeWidth={a.live ? 2.6 : 1.6}
              strokeOpacity={a.live ? 0.95 : 0.6}
              strokeDasharray="7 6"
              strokeLinecap="round"
              className="arc-flow"
            />
          )
        })}
      </svg>

      {/* The table's head and foot */}
      <Seat x={pos.president.x} y={pos.president.y} size={seat * 1.25} id="president" color="#c8102e" label="The President" state={president} onClick={undefined} />
      <Seat x={pos.cos.x} y={pos.cos.y} size={seat * 1.1} id="cos" color="#e8e3d8" label="Whitaker · CoS" state={voiceOf === 'cos' ? 'speaking' : chief} voice={voiceOf === 'cos'} onClick={undefined} />

      {seats.map((s) => (
        <Seat
          key={s.id}
          x={pos[s.id].x}
          y={pos[s.id].y}
          size={seat}
          id={s.id}
          color={s.color}
          label={s.person ?? s.short}
          title={s.name}
          state={voiceOf === s.id ? 'speaking' : s.state}
          voice={voiceOf === s.id}
          stance={s.stance}
          confidence={s.confidence}
          onClick={onSelect ? () => onSelect(s.id) : undefined}
        />
      ))}
    </div>
  )
}

function Seat({
  x,
  y,
  size,
  id,
  color,
  label,
  title,
  state,
  stance,
  confidence,
  onClick,
  voice,
}: {
  voice?: boolean
  x: number
  y: number
  size: number
  id: string
  color: string
  label: string
  title?: string
  state: SeatState
  stance?: string | null
  confidence?: number | null
  onClick?: () => void
}) {
  const speaking = state === 'speaking'
  const quiet = state === 'idle'
  const st = stance ? STANCE[stance] : null
  return (
    <button
      onClick={onClick}
      title={title}
      disabled={!onClick}
      className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center transition-[transform,opacity] duration-500"
      style={{ left: x, top: y, zIndex: speaking ? 5 : 2, transform: `translate(-50%, -50%) scale(${speaking ? 1.16 : 1})` }}
    >
      <span
        className={cx('relative block overflow-hidden rounded-full transition-[filter,opacity] duration-500', speaking && 'seat-speaking')}
        style={{
          width: size,
          height: size,
          boxShadow: `0 0 0 ${speaking ? 3 : 2}px ${speaking ? color : st ? st.color : 'rgba(255,255,255,0.75)'}`,
          filter: quiet ? 'grayscale(0.85)' : 'none',
          opacity: quiet ? 0.6 : state === 'waiting' ? 0.85 : 1,
          ['--seat-color' as any]: color,
        }}
      >
        <Avatar id={id} color={color} size={size} />
      </span>
      {voice && (
        <span className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2" style={{ width: size, height: size }}>
          <VoiceRing size={size} color={color} />
        </span>
      )}
      <span
        className="mt-1.5 rounded-full bg-white/95 px-2 py-0.5 text-[10.5px] leading-tight font-[560] whitespace-nowrap text-[#1b1b1b]"
        style={{ opacity: quiet ? 0.7 : 1 }}
      >
        {label}
        {speaking && <span className="ml-1 font-[480] text-[#8b8b8f]">speaking</span>}
        {st && !speaking && (
          <span className="ml-1 font-[560]" style={{ color: st.color }}>
            {st.label}
            {confidence != null ? ` ${confidence}%` : ''}
          </span>
        )}
      </span>
    </button>
  )
}
