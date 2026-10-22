/**
 * The Council Chamber — a live 3D room where the council actually sits.
 *
 * Clay-style figures are built from primitives (no model files to load), seated
 * around an oval table with the President at its head and the Chief of Staff at
 * its foot. Figures react to the session as it streams: a speaker leans in and
 * nods with a ring of their colour under the chair, finished advisors show their
 * stance over their head, and during the debate round an arc is drawn from each
 * advisor to the colleague they are answering.
 */
import { Html, OrbitControls, QuadraticBezierLine } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'

export type SeatState = 'empty' | 'idle' | 'waiting' | 'speaking' | 'done' | 'error'

export type ChamberSeat = {
  id: string
  short: string
  name: string
  color: string
  state: SeatState
  stance?: string | null
  confidence?: number | null
}

export type Arc = { from: string; to: string; color: string; live?: boolean }

const TABLE_A = 3.1
const TABLE_B = 1.55
const SEAT_K = 1.32

const SKIN = ['#f1c7a5', '#d9a07a', '#b97c55', '#8d5a3b', '#e9b894', '#6e4630', '#f6d4b8']
const HAIR = ['#2b2118', '#4a3426', '#151515', '#7a5a3a', '#bfb6aa', '#3a2a20', '#1f1a17']
const SUIT = ['#23262f', '#2d3443', '#3a3f4b', '#1f2a3d', '#33302e']

const STANCE_HEX: Record<string, string> = { SUPPORT: '#16a34a', OPPOSE: '#e5484d', CONDITIONAL: '#d97706' }

function hash(s: string) {
  let h = 0
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h
}

export type Pose = { pos: [number, number, number]; rot: number }

function seatPose(angle: number, k = SEAT_K): Pose {
  const x = Math.cos(angle) * TABLE_A * k
  const z = Math.sin(angle) * TABLE_B * k
  return { pos: [x, 0, z], rot: Math.atan2(-x, -z) }
}

/** Advisors fill both long sides; the ends belong to the President and the Chief. */
function advisorAngles(n: number): number[] {
  const left = Math.ceil(n / 2)
  const right = n - left
  const span = (count: number, from: number, to: number) =>
    Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 1)) / (count + 1))
  return [...span(left, Math.PI * 0.13, Math.PI * 0.87), ...span(right, Math.PI * 1.13, Math.PI * 1.87)]
}

export function Chamber({
  seats,
  chief,
  president = 'idle',
  arcs = [],
  onSelect,
  className,
  active = true,
}: {
  active?: boolean
  seats: ChamberSeat[]
  chief: SeatState
  president?: SeatState
  arcs?: Arc[]
  onSelect?: (id: string) => void
  className?: string
}) {
  const poses = useMemo(() => {
    const angles = advisorAngles(seats.length)
    const map: Record<string, Pose> = {}
    seats.forEach((s, i) => (map[s.id] = seatPose(angles[i])))
    map.president = seatPose(Math.PI, 1.24)
    map.cos = seatPose(0, 1.24)
    return map
  }, [seats.length, seats])

  const anyActive = seats.some((s) => s.state === 'speaking') || chief === 'speaking'

  return (
    <div className={className}>
      <Canvas
        shadows
        dpr={[1, 2]}
        frameloop={active ? 'always' : 'never'}
        camera={{ position: [0, 6.6, 9.6], fov: 30 }}
        gl={{ antialias: true }}
      >
        <color attach="background" args={['#f1f0ee']} />
        <fog attach="fog" args={['#f1f0ee', 13, 24]} />
        <hemisphereLight args={['#ffffff', '#d9d4cc', 1.25]} />
        <directionalLight
          position={[4, 9, 6]}
          intensity={1.6}
          castShadow
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-8}
          shadow-camera-right={8}
          shadow-camera-top={8}
          shadow-camera-bottom={-8}
          shadow-radius={6}
        />
        <directionalLight position={[-6, 4, -3]} intensity={0.45} />

        <Room />
        <Table />
        <Flags position={[-TABLE_A * 1.24 - 1.15, 0, 0]} />

        {seats.map((s) => (
          <Figure
            key={s.id}
            pose={poses[s.id]}
            seed={s.id}
            tie={s.color}
            state={s.state}
            label={s.short}
            title={s.name}
            stance={s.stance}
            confidence={s.confidence}
            onClick={() => onSelect?.(s.id)}
          />
        ))}
        <Figure
          pose={poses.president}
          seed="potus"
          tie="#c8102e"
          suit="#1b2236"
          skinIndex={0}
          hairIndex={4}
          state={president}
          label="POTUS"
          title="The President"
          scale={1.08}
          pin
        />
        <Figure
          pose={poses.cos}
          seed="cos"
          tie="#1b1b1b"
          state={chief}
          label="CoS"
          title="Chief of Staff"
        />

        {arcs.map((a, i) =>
          poses[a.from] && poses[a.to] ? (
            <ArcLine key={`${a.from}-${a.to}-${i}`} from={poses[a.from].pos} to={poses[a.to].pos} color={a.color} live={a.live} />
          ) : null,
        )}

        <OrbitControls
          enablePan={false}
          minDistance={6.5}
          maxDistance={13}
          minPolarAngle={0.55}
          maxPolarAngle={1.25}
          autoRotate={!anyActive}
          autoRotateSpeed={0.35}
          enableDamping
          target={[0, 0.9, 0]}
        />
      </Canvas>
    </div>
  )
}

/* ── Set ──────────────────────────────────────────────────────────────────── */

function Room() {
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <circleGeometry args={[30, 96]} />
        <meshStandardMaterial color="#ebe9e5" roughness={1} />
      </mesh>
      {/* The rug and its seal ring */}
      <mesh rotation-x={-Math.PI / 2} position-y={0.005} receiveShadow scale={[1.65, 1.1, 1]}>
        <circleGeometry args={[3.6, 96]} />
        <meshStandardMaterial color="#dcd5c8" roughness={1} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={0.01} scale={[1.65, 1.1, 1]}>
        <ringGeometry args={[3.35, 3.45, 128]} />
        <meshStandardMaterial color="#c9a85a" roughness={0.6} metalness={0.2} />
      </mesh>
    </group>
  )
}

function Table() {
  return (
    <group>
      <mesh position-y={0.8} scale={[TABLE_A, 1, TABLE_B]} castShadow receiveShadow>
        <cylinderGeometry args={[1, 1, 0.09, 96]} />
        <meshStandardMaterial color="#6f4a33" roughness={0.45} />
      </mesh>
      <mesh position-y={0.76} scale={[TABLE_A * 0.995, 1, TABLE_B * 0.99]}>
        <cylinderGeometry args={[1, 1, 0.02, 96]} />
        <meshStandardMaterial color="#4e3323" roughness={0.6} />
      </mesh>
      {[-1.6, 1.6].map((x) => (
        <mesh key={x} position={[x, 0.38, 0]} castShadow>
          <cylinderGeometry args={[0.16, 0.26, 0.76, 24]} />
          <meshStandardMaterial color="#4e3323" roughness={0.6} />
        </mesh>
      ))}
      {/* Folders on the table */}
      {[-1.9, -0.6, 0.7, 2.0].map((x, i) => (
        <mesh key={x} position={[x, 0.855, i % 2 ? 0.55 : -0.55]} rotation-y={i * 0.3 - 0.4} castShadow>
          <boxGeometry args={[0.34, 0.02, 0.46]} />
          <meshStandardMaterial color={i % 2 ? '#e9e3d6' : '#3d4a63'} roughness={0.9} />
        </mesh>
      ))}
    </group>
  )
}

export function flagTexture() {
  const c = document.createElement('canvas')
  c.width = 380
  c.height = 200
  const g = c.getContext('2d')!
  for (let i = 0; i < 13; i++) {
    g.fillStyle = i % 2 ? '#ffffff' : '#b22234'
    g.fillRect(0, (i * 200) / 13, 380, 200 / 13 + 1)
  }
  g.fillStyle = '#3c3b6e'
  g.fillRect(0, 0, 152, (200 * 7) / 13)
  g.fillStyle = '#ffffff'
  for (let r = 0; r < 9; r++)
    for (let k = 0; k < (r % 2 ? 5 : 6); k++) {
      g.beginPath()
      g.arc(13 + k * 25 + (r % 2 ? 12 : 0), 9 + r * 11.6, 2.6, 0, Math.PI * 2)
      g.fill()
    }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

export function Flags({ position }: { position: [number, number, number] }) {
  const tex = useMemo(flagTexture, [])
  const cloth = useRef<THREE.Mesh>(null)
  useFrame(({ clock }) => {
    if (cloth.current) cloth.current.rotation.y = Math.PI / 2 + Math.sin(clock.elapsedTime * 1.3) * 0.06
  })
  return (
    <group position={position}>
      <mesh position-y={1.35} castShadow>
        <cylinderGeometry args={[0.025, 0.025, 2.7, 12]} />
        <meshStandardMaterial color="#b89a52" metalness={0.5} roughness={0.35} />
      </mesh>
      <mesh position-y={2.75}>
        <sphereGeometry args={[0.06, 16, 16]} />
        <meshStandardMaterial color="#c9a85a" metalness={0.6} roughness={0.3} />
      </mesh>
      <mesh ref={cloth} position={[0, 2.15, 0.48]} rotation-y={Math.PI / 2} castShadow>
        <planeGeometry args={[0.95, 0.5, 12, 6]} />
        <meshStandardMaterial map={tex} side={THREE.DoubleSide} roughness={0.85} />
      </mesh>
      <mesh position-y={0.05}>
        <cylinderGeometry args={[0.22, 0.26, 0.1, 24]} />
        <meshStandardMaterial color="#b89a52" metalness={0.4} roughness={0.4} />
      </mesh>
    </group>
  )
}

/* ── People ───────────────────────────────────────────────────────────────── */

export function Figure({
  pose,
  seed,
  tie,
  suit,
  skinIndex,
  hairIndex,
  state,
  label,
  title,
  stance,
  confidence,
  scale = 1,
  pin,
  hideLabel,
  onClick,
}: {
  pose: Pose
  seed: string
  tie: string
  suit?: string
  skinIndex?: number
  hairIndex?: number
  state: SeatState
  label: string
  title: string
  stance?: string | null
  confidence?: number | null
  scale?: number
  pin?: boolean
  hideLabel?: boolean
  onClick?: () => void
}) {
  const h = hash(seed)
  const skin = SKIN[skinIndex ?? h % SKIN.length]
  const hair = HAIR[hairIndex ?? (h >> 3) % HAIR.length]
  const suitColor = suit ?? SUIT[(h >> 5) % SUIT.length]
  const longHair = (h >> 7) % 3 === 0
  const body = useRef<THREE.Group>(null)
  const head = useRef<THREE.Group>(null)
  const ring = useRef<THREE.Mesh>(null)
  const empty = state === 'empty'
  const speaking = state === 'speaking'

  useFrame(({ clock }) => {
    const t = clock.elapsedTime + (h % 100) / 10
    if (body.current) {
      const lean = speaking ? 0.12 : 0
      body.current.rotation.x += (lean - body.current.rotation.x) * 0.08
      body.current.position.y = speaking ? Math.abs(Math.sin(t * 5)) * 0.025 : Math.sin(t * 1.4) * 0.006
    }
    if (head.current) {
      head.current.rotation.x = speaking ? Math.sin(t * 7) * 0.09 : Math.sin(t * 0.7) * 0.03
      head.current.rotation.y = speaking ? Math.sin(t * 2.3) * 0.18 : Math.sin(t * 0.4) * 0.12
    }
    if (ring.current) {
      const m = ring.current.material as THREE.MeshBasicMaterial
      const target = speaking ? 0.55 + Math.sin(t * 6) * 0.2 : state === 'done' ? 0.22 : 0
      m.opacity += (target - m.opacity) * 0.1
    }
  })

  const tagColor = stance ? STANCE_HEX[stance] : tie

  return (
    <group position={pose.pos} rotation-y={pose.rot} scale={scale}>
      {/* Glow under the chair */}
      <mesh ref={ring} rotation-x={-Math.PI / 2} position-y={0.015}>
        <circleGeometry args={[0.55, 48]} />
        <meshBasicMaterial color={tie} transparent opacity={0} />
      </mesh>

      <Chair />

      {!empty && (
        <group
          ref={body}
          onClick={(e) => {
            e.stopPropagation()
            onClick?.()
          }}
          onPointerOver={() => (document.body.style.cursor = onClick ? 'pointer' : 'default')}
          onPointerOut={() => (document.body.style.cursor = 'default')}
        >
          {/* Torso */}
          <mesh position={[0, 1.0, 0]} castShadow>
            <capsuleGeometry args={[0.23, 0.36, 8, 20]} />
            <meshStandardMaterial color={suitColor} roughness={0.75} />
          </mesh>
          {/* Shirt and tie */}
          <mesh position={[0, 1.17, 0.19]} rotation-x={-0.2}>
            <boxGeometry args={[0.13, 0.2, 0.03]} />
            <meshStandardMaterial color="#f7f7f5" roughness={0.9} />
          </mesh>
          <mesh position={[0, 1.07, 0.225]} rotation-x={-0.12} castShadow>
            <boxGeometry args={[0.055, 0.3, 0.02]} />
            <meshStandardMaterial color={tie} roughness={0.55} />
          </mesh>
          {pin && (
            <mesh position={[0.13, 1.2, 0.2]}>
              <boxGeometry args={[0.05, 0.03, 0.01]} />
              <meshStandardMaterial color="#c8102e" />
            </mesh>
          )}
          {/* Arms resting toward the table */}
          {[-1, 1].map((side) => (
            <group key={side}>
              <mesh position={[side * 0.27, 1.02, 0.12]} rotation={[-1.05, 0, side * 0.12]} castShadow>
                <capsuleGeometry args={[0.07, 0.32, 6, 12]} />
                <meshStandardMaterial color={suitColor} roughness={0.75} />
              </mesh>
              <mesh position={[side * 0.24, 0.9, 0.36]}>
                <sphereGeometry args={[0.06, 16, 16]} />
                <meshStandardMaterial color={skin} roughness={0.7} />
              </mesh>
            </group>
          ))}
          {/* Head */}
          <group ref={head} position={[0, 1.44, 0]}>
            <mesh castShadow>
              <sphereGeometry args={[0.19, 32, 32]} />
              <meshStandardMaterial color={skin} roughness={0.7} />
            </mesh>
            <mesh position={[0, 0.06, -0.02]} scale={[1.06, longHair ? 0.95 : 0.62, 1.06]}>
              <sphereGeometry args={[0.195, 32, 32, 0, Math.PI * 2, 0, Math.PI / (longHair ? 1.45 : 2)]} />
              <meshStandardMaterial color={hair} roughness={0.85} />
            </mesh>
            {[-1, 1].map((side) => (
              <mesh key={side} position={[side * 0.065, 0.015, 0.172]}>
                <sphereGeometry args={[0.02, 12, 12]} />
                <meshStandardMaterial color="#1b1b1b" roughness={0.4} />
              </mesh>
            ))}
            <mesh position={[0, -0.07, 0.17]} rotation-x={0.2}>
              <boxGeometry args={[0.07, speaking ? 0.025 : 0.012, 0.01]} />
              <meshStandardMaterial color="#7a3b2e" />
            </mesh>
          </group>
        </group>
      )}

      {!empty && !hideLabel && (
        <Html position={[0, 1.95, 0]} center distanceFactor={5.2} zIndexRange={[20, 0]}>
          <div
            onClick={onClick}
            className="pointer-events-auto flex cursor-pointer items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 whitespace-nowrap select-none"
            style={{ opacity: state === 'idle' || state === 'waiting' ? 0.75 : 1 }}
            title={title}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: tagColor }} />
            <span className="text-[11px] font-[560] text-[#1b1b1b]">{label}</span>
            {speaking && <span className="text-[10px] text-[#8b8b8f]">speaking</span>}
            {stance && !speaking && (
              <span className="text-[10px] font-[540]" style={{ color: tagColor }}>
                {stance.charAt(0) + stance.slice(1).toLowerCase()}
                {confidence != null ? ` ${confidence}%` : ''}
              </span>
            )}
          </div>
        </Html>
      )}
    </group>
  )
}

export function Chair() {
  return (
    <group>
      <mesh position={[0, 0.48, -0.02]} castShadow receiveShadow>
        <boxGeometry args={[0.6, 0.1, 0.56]} />
        <meshStandardMaterial color="#2f241d" roughness={0.6} />
      </mesh>
      <mesh position={[0, 0.84, -0.3]} castShadow>
        <boxGeometry args={[0.58, 0.66, 0.08]} />
        <meshStandardMaterial color="#3a2c23" roughness={0.55} />
      </mesh>
      <mesh position={[0, 0.22, -0.02]}>
        <cylinderGeometry args={[0.04, 0.04, 0.44, 10]} />
        <meshStandardMaterial color="#2a2a2a" metalness={0.4} roughness={0.4} />
      </mesh>
    </group>
  )
}

function ArcLine({
  from,
  to,
  color,
  live,
}: {
  from: [number, number, number]
  to: [number, number, number]
  color: string
  live?: boolean
}) {
  const ref = useRef<any>(null)
  useFrame((_, dt) => {
    if (ref.current?.material) ref.current.material.dashOffset -= dt * (live ? 1.6 : 0.4)
  })
  const start: [number, number, number] = [from[0], 1.75, from[2]]
  const end: [number, number, number] = [to[0], 1.75, to[2]]
  const mid: [number, number, number] = [(from[0] + to[0]) / 2, 3.1, (from[2] + to[2]) / 2]
  return (
    <QuadraticBezierLine
      ref={ref}
      start={start}
      end={end}
      mid={mid}
      color={color}
      lineWidth={live ? 2.6 : 1.6}
      dashed
      dashScale={6}
      dashSize={0.6}
      gapSize={0.35}
      transparent
      opacity={live ? 0.95 : 0.55}
    />
  )
}
