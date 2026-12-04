/**
 * The order on paper: a White House header with a generic emblem (not the official
 * seal), Federal Register layout in a serif face, a DRAFT watermark until signed, and
 * an animated signature flourish ("The President" — no real person's signature).
 */
import { useEffect, useRef } from 'react'
import { diffWords, longDate, parseOrder } from './model'

const SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif"
const NOISE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .35 0 0 0 0 .3 0 0 0 0 .2 0 0 0 .05 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")"

export function Emblem({ size = 64 }: { size?: number }) {
  const stars = Array.from({ length: 13 }, (_, i) => {
    const a = (i / 13) * Math.PI * 2 - Math.PI / 2
    return [50 + Math.cos(a) * 38, 50 + Math.sin(a) * 38]
  })
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <circle cx="50" cy="50" r="48" fill="none" stroke="#1d2b4f" strokeWidth="2" />
      <circle cx="50" cy="50" r="44" fill="none" stroke="#b08d3c" strokeWidth="1" />
      {stars.map(([x, y], i) => (
        <path key={i} transform={`translate(${x} ${y}) scale(.9)`} d="M0,-3 L.9,-.9 L3,-.9 L1.3,.5 L1.9,2.8 L0,1.4 L-1.9,2.8 L-1.3,.5 L-3,-.9 L-.9,-.9 Z" fill="#b08d3c" />
      ))}
      <path d="M28 44 L50 31 L72 44 Z" fill="none" stroke="#1d2b4f" strokeWidth="2" strokeLinejoin="round" />
      <rect x="29" y="45.5" width="42" height="2.5" fill="#1d2b4f" />
      {[32, 39, 46, 53, 60, 67].map((x) => (
        <rect key={x} x={x - 1.4} y="50" width="2.8" height="15" fill="#1d2b4f" />
      ))}
      <rect x="27" y="66" width="46" height="2.5" fill="#1d2b4f" />
      <rect x="24" y="69.5" width="52" height="2.5" fill="#1d2b4f" />
    </svg>
  )
}

export const SIGNATURE_PATHS = [
  'M12 62 C28 22 46 14 50 38 S40 76 60 56 S86 18 96 44 S102 72 116 50 C126 34 132 28 140 46 S146 64 162 40 S186 22 192 48 S202 72 218 42 C228 24 244 30 238 52 S222 66 252 52 C268 45 282 38 296 26',
  'M44 74 C96 88 196 84 284 66',
]

export function Signature({ animate, width = 260 }: { animate: boolean; width?: number }) {
  return (
    <svg width={width} height={width * 0.3} viewBox="0 0 310 92" aria-label="The President's signature">
      {SIGNATURE_PATHS.map((d, i) => (
        <path
          key={i}
          d={d}
          pathLength={1}
          fill="none"
          stroke="#1c2b5e"
          strokeWidth={i ? 2 : 2.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={
            animate
              ? { strokeDasharray: 1, strokeDashoffset: 1, animation: `sign-draw ${i ? 0.6 : 1.7}s ease-in-out ${i ? 1.7 : 0}s forwards` }
              : undefined
          }
        />
      ))}
      <style>{'@keyframes sign-draw { to { stroke-dashoffset: 0 } }'}</style>
    </svg>
  )
}

function Stamp({ date }: { date: string }) {
  return (
    <svg width="118" height="118" viewBox="0 0 150 150" className="pointer-events-none absolute" style={{ right: -34, top: -96, transform: 'rotate(-14deg)', mixBlendMode: 'multiply', opacity: 0.8 }} aria-hidden>
      <defs>
        <filter id="rough">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" />
        </filter>
        <path id="ring" d="M75 75 m-52 0 a52 52 0 1 1 104 0 a52 52 0 1 1 -104 0" />
      </defs>
      <g filter="url(#rough)" fill="#b3261e" stroke="#b3261e">
        <circle cx="75" cy="75" r="66" fill="none" strokeWidth="4" />
        <circle cx="75" cy="75" r="40" fill="none" strokeWidth="2" />
        <text fontFamily="Inter, sans-serif" fontSize="11" fontWeight="700" letterSpacing="3" stroke="none">
          <textPath href="#ring">THE WHITE HOUSE · SIGNED ·</textPath>
        </text>
        <text x="75" y="72" textAnchor="middle" fontFamily="Inter, sans-serif" fontSize="15" fontWeight="800" stroke="none">SIGNED</text>
        <text x="75" y="88" textAnchor="middle" fontFamily="Inter, sans-serif" fontSize="9" fontWeight="700" stroke="none">{date.toUpperCase()}</text>
      </g>
    </svg>
  )
}

export function OrderPage({
  text,
  streaming,
  signedAt,
  justSigned,
  highlight,
  redlineFrom,
}: {
  text: string
  streaming?: boolean
  signedAt: number | null
  justSigned?: boolean
  highlight?: number | null
  redlineFrom?: string | null
}) {
  const order = parseOrder(text)
  const refs = useRef<Record<number, HTMLElement | null>>({})
  useEffect(() => {
    if (highlight != null) refs.current[highlight]?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlight])
  const date = longDate(signedAt ? signedAt * 1000 : Date.now())

  return (
    <article
      className="relative mx-auto w-full max-w-[780px] overflow-hidden rounded-[6px] px-[8%] pt-12 pb-16 text-[#1d1d1f] shadow-[0_1px_0_#e7e2d6,0_2px_6px_rgba(60,45,20,.08),0_24px_60px_-20px_rgba(60,45,20,.28)]"
      style={{ background: `${NOISE}, linear-gradient(#fdfbf6, #f8f4ea)`, fontFamily: SERIF }}
    >
      {!signedAt && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden>
          <span className="rotate-[-28deg] text-[140px] font-[700] tracking-[0.2em] text-[#8a6d3b] opacity-[0.05]">DRAFT</span>
        </div>
      )}
      <header className="flex flex-col items-center text-center">
        <Emblem />
        <div className="mt-2 text-[12px] tracking-[0.32em] text-[#1d2b4f]" style={{ fontFamily: 'Inter, sans-serif', fontWeight: 600 }}>
          THE WHITE HOUSE
        </div>
        <div className="mt-5 h-px w-full bg-[#d8cfbd]" />
        <div className="mt-4 text-[14px] italic text-[#4a4a4f]">
          Executive Order (draft) No. — of {date}
        </div>
        <h1 className="mt-3 text-[25px] leading-[1.25] font-[700] tracking-[-0.005em]">
          {order.title || (streaming ? 'Drafting…' : 'Untitled order')}
        </h1>
      </header>

      {redlineFrom ? (
        <Redline from={redlineFrom} to={text} />
      ) : (
        <div className="mt-7 text-[16.5px] leading-[1.72]" style={{ textAlign: 'justify', hyphens: 'auto' }}>
          {order.preamble && <p className="indent-8">{order.preamble}</p>}
          {order.sections.map((s) => (
            <section
              key={s.num}
              ref={(el) => {
                refs.current[s.num] = el
              }}
              className="mt-4 rounded-[3px] transition-[background-color,box-shadow] duration-700"
              style={highlight === s.num ? { background: 'rgba(255, 214, 92, .38)', boxShadow: '0 0 0 6px rgba(255, 214, 92, .38)' } : undefined}
            >
              {s.blocks.length === 0 || s.blocks[0].level > 0 ? (
                <p className="indent-8">
                  <b>{s.num === 1 ? 'Section' : 'Sec.'} {s.num}.</b> <i>{s.heading}.</i>
                </p>
              ) : null}
              {s.blocks.map((b, i) => (
                <p key={i} className={i === 0 && b.level === 0 ? 'indent-8' : 'mt-1.5'} style={{ paddingLeft: b.level ? `${b.level * 1.6}em` : 0, textIndent: b.level ? 0 : undefined }}>
                  {i === 0 && b.level === 0 && (
                    <>
                      <b>{s.num === 1 ? 'Section' : 'Sec.'} {s.num}.</b> <i>{s.heading}.</i>{' '}
                    </>
                  )}
                  {b.text}
                </p>
              ))}
            </section>
          ))}
          {streaming && <span className="ml-1 inline-block h-[1.1em] w-[2px] animate-pulse bg-[#1d1d1f] align-middle" />}
        </div>
      )}

      {!streaming && order.sections.length > 0 && (
        <footer className="relative mt-12 flex items-end justify-between gap-6">
          <div className="text-[14.5px] tracking-[0.04em]">
            <span className="font-[600]">THE WHITE HOUSE,</span>
            <br />
            <span className="italic">{date}.</span>
          </div>
          <div className="flex flex-col items-center">
            {signedAt ? (
              <Signature animate={!!justSigned} />
            ) : (
              <div className="flex h-[78px] w-[260px] items-end justify-center border-b border-dashed border-[#b9ae96] pb-1 text-[12px] text-[#9a8f78]" style={{ fontFamily: 'Inter, sans-serif' }}>
                Awaiting signature
              </div>
            )}
            <div className="mt-1 text-[11px] tracking-[0.18em] text-[#6b6355]" style={{ fontFamily: 'Inter, sans-serif' }}>
              THE PRESIDENT
            </div>
          </div>
          {signedAt && <Stamp date={date} />}
        </footer>
      )}
    </article>
  )
}

function Redline({ from, to }: { from: string; to: string }) {
  const parts = diffWords(from, to)
  return (
    <div className="mt-7 text-[16px] leading-[1.75] whitespace-pre-wrap">
      {parts.map((p, i) =>
        p.kind === 'same' ? (
          <span key={i}>{p.text.replace(/^TITLE:\s*/, '')} </span>
        ) : p.kind === 'ins' ? (
          <ins key={i} className="bg-[#e3f5e8] text-[#0f6b2e] decoration-[#16a34a] underline-offset-2">
            {p.text}{' '}
          </ins>
        ) : (
          <del key={i} className="bg-[#fdecec] text-[#b3261e] decoration-[#e5484d]">
            {p.text}{' '}
          </del>
        ),
      )}
    </div>
  )
}
