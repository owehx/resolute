/**
 * The Exchange Floor. Every live outcome on the board is a lit tower on a dark glass
 * floor: four districts (war and peace, the economy, the administration, elections),
 * height = probability, a thin ghost frame where the price stood seven days ago.
 * Hover a tower for its numbers; click it to open the market.
 */
import { Grid, MeshReflectorMaterial, OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

export type Tower = { key: string; p: number; d7: number; label: string; eventId: string; eventTitle: string }
export type District = { id: string; title: string; color: string; events: { id: string; title: string; towers: Tower[] }[] }

/** Dark-surface steps of the validated categorical palette (slots 1–4). */
export const DISTRICT_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500']

const H = 2.6 // height of a 100% tower
const BASE = 0.06
const SPACING = 0.46
const LOT = 0.78
const CENTERS: [number, number][] = [
  [-2.7, -2.05],
  [2.7, -2.05],
  [-2.7, 2.05],
  [2.7, 2.05],
]
const height = (p: number) => BASE + Math.max(0, Math.min(1, p)) * H
const pctText = (p: number) => (p >= 0.995 ? '>99%' : p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`)

type Placed = Tower & { x: number; z: number; d: number; color: THREE.Color }

function layout(districts: District[]) {
  const towers: Placed[] = []
  const lots: { x: number; z: number; w: number; d: number }[] = []
  const anchors: THREE.Vector3[] = []
  districts.forEach((dist, d) => {
    const [cx, cz] = CENTERS[d % 4]
    const rows = dist.events.length
    let maxW = 0
    dist.events.forEach((ev, r) => {
      const z = cz + (r - (rows - 1) / 2) * LOT
      const n = ev.towers.length
      const w = Math.max(1, n) * SPACING
      maxW = Math.max(maxW, w)
      lots.push({ x: cx, z, w: w + 0.12, d: LOT - 0.16 })
      ev.towers.forEach((t, i) => {
        towers.push({ ...t, x: cx + (i - (n - 1) / 2) * SPACING, z, d, color: new THREE.Color(dist.color) })
      })
    })
    anchors.push(new THREE.Vector3(cx - maxW / 2 - 0.05, 0.02, cz + (rows / 2) * LOT + 0.05))
  })
  return { towers, lots, anchors }
}

let glowTex: THREE.Texture | null = null
function glow() {
  if (glowTex) return glowTex
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.3, 'rgba(255,255,255,0.55)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  glowTex = new THREE.CanvasTexture(c)
  return glowTex
}

export function ExchangeFloor({
  districts,
  active,
  focusEvent,
  onPick,
  height: h = 540,
}: {
  districts: District[]
  active: boolean
  focusEvent: string | null
  onPick: (eventId: string) => void
  height?: number
}) {
  const { towers, lots, anchors } = useMemo(() => layout(districts), [districts])
  const [hover, setHover] = useState<number | null>(null)
  const labelRefs = useRef<(HTMLDivElement | null)[]>([])
  const tipRef = useRef<HTMLDivElement>(null)
  const hovered = hover != null ? towers[hover] : null

  useEffect(() => {
    if (!active) setHover(null)
  }, [active])
  useEffect(() => () => void (document.body.style.cursor = ''), [])

  return (
    <div className="relative w-full overflow-hidden" style={{ height: h }}>
      {active && towers.length > 0 && (
        <Canvas
          dpr={[1, 2]}
          gl={{ antialias: true }}
          camera={{ position: [0.4, 6.4, 9.6], fov: 38, near: 0.1, far: 80 }}
          onPointerMissed={() => setHover(null)}
        >
          <color attach="background" args={['#05080f']} />
          <fog attach="fog" args={['#05080f', 11, 24]} />
          <Scene
            towers={towers}
            lots={lots}
            anchors={anchors}
            hover={hover}
            focusEvent={focusEvent}
            onHover={setHover}
            onPick={onPick}
            labelRefs={labelRefs}
            tipRef={tipRef}
          />
        </Canvas>
      )}
      {/* District labels, projected from the floor each frame. */}
      {districts.map((d, i) => (
        <div
          key={d.id}
          ref={(el) => {
            labelRefs.current[i] = el
          }}
          className="pointer-events-none absolute top-0 left-0 flex items-center gap-1.5 font-mono text-[10.5px] font-[600] tracking-[0.12em] whitespace-nowrap text-white/80 uppercase"
          style={{ transform: 'translate(-9999px,-9999px)' }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: d.color, boxShadow: `0 0 8px ${d.color}` }} />
          {d.title}
          <span className="text-white/35">{d.events.reduce((n, e) => n + e.towers.length, 0)}</span>
        </div>
      ))}
      <div
        ref={tipRef}
        className="pointer-events-none absolute top-0 left-0 z-10 w-[230px] rounded-xl bg-[#0b1120]/92 px-3 py-2.5 text-white shadow-[0_12px_32px_-12px_rgba(0,0,0,.8)] ring-1 ring-white/12 backdrop-blur transition-opacity duration-150"
        style={{ opacity: hovered ? 1 : 0, transform: 'translate(-9999px,-9999px)' }}
      >
        {hovered && (
          <>
            <div className="line-clamp-2 text-[11.5px] leading-snug text-white/60">{hovered.eventTitle}</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="truncate text-[12.5px] font-[560]">{hovered.label}</span>
              <span className="font-mono text-[18px] font-[600] tabular-nums">{pctText(hovered.p)}</span>
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-white/50 tabular-nums">
              {Math.round(hovered.d7 * 100) === 0
                ? 'flat over 7d'
                : `${hovered.d7 > 0 ? '▲' : '▼'} ${Math.abs(Math.round(hovered.d7 * 100))} pts · 7d · was ${pctText(hovered.p - hovered.d7)}`}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Scene({
  towers,
  lots,
  anchors,
  hover,
  focusEvent,
  onHover,
  onPick,
  labelRefs,
  tipRef,
}: {
  towers: Placed[]
  lots: { x: number; z: number; w: number; d: number }[]
  anchors: THREE.Vector3[]
  hover: number | null
  focusEvent: string | null
  onHover: (i: number | null) => void
  onPick: (eventId: string) => void
  labelRefs: React.RefObject<(HTMLDivElement | null)[]>
  tipRef: React.RefObject<HTMLDivElement | null>
}) {
  const body = useRef<THREE.InstancedMesh>(null)
  const ghost = useRef<THREE.InstancedMesh>(null)
  const plates = useRef<THREE.InstancedMesh>(null)
  const caps = useRef<THREE.Points>(null)
  const cur = useRef<number[]>([])
  const { camera, size } = useThree()
  const controls = useThree((s) => s.controls) as any
  const o = useMemo(() => new THREE.Object3D(), [])
  const v = useMemo(() => new THREE.Vector3(), [])

  const bodyGeo = useMemo(() => new THREE.BoxGeometry(0.26, 1, 0.26).translate(0, 0.5, 0), [])
  const ghostGeo = useMemo(() => new THREE.BoxGeometry(0.38, 0.014, 0.38), [])
  const plateGeo = useMemo(() => new THREE.BoxGeometry(1, 0.03, 1), [])
  const capGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(towers.length * 3), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(towers.length * 3), 3))
    return g
  }, [towers.length])
  useEffect(
    () => () => {
      bodyGeo.dispose()
      ghostGeo.dispose()
      plateGeo.dispose()
      capGeo.dispose()
    },
    [bodyGeo, ghostGeo, plateGeo, capGeo],
  )

  // Towers start flat and rise to their price.
  if (cur.current.length !== towers.length) cur.current = towers.map(() => 0.02)

  // Lots: one dark plate under each market.
  useEffect(() => {
    const m = plates.current
    if (!m) return
    lots.forEach((l, i) => {
      o.position.set(l.x, 0.015, l.z)
      o.scale.set(l.w, 1, l.d)
      o.rotation.set(0, 0, 0)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
    })
    m.instanceMatrix.needsUpdate = true
  }, [lots, o])

  // Ghosts: where each price stood a week ago (hidden when it hasn't moved).
  useEffect(() => {
    const m = ghost.current
    if (!m) return
    towers.forEach((t, i) => {
      const moved = Math.abs(t.d7) >= 0.01
      o.position.set(t.x, height(t.p - t.d7), t.z)
      o.scale.setScalar(moved ? 1 : 0.0001)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
    })
    m.instanceMatrix.needsUpdate = true
  }, [towers, o])

  // Colours: brighten the hovered market, dim the rest when one is in focus.
  useEffect(() => {
    const m = body.current
    const capCol = capGeo.getAttribute('color') as THREE.BufferAttribute
    if (!m) return
    const hoverEvent = hover != null ? towers[hover]?.eventId : null
    const lit = hoverEvent ?? focusEvent
    const c = new THREE.Color()
    towers.forEach((t, i) => {
      c.copy(t.color)
      if (lit && t.eventId === lit) c.lerp(new THREE.Color('#ffffff'), i === hover ? 0.45 : 0.22)
      else if (lit) c.multiplyScalar(0.32)
      m.setColorAt(i, c)
      capCol.setXYZ(i, c.r, c.g, c.b)
    })
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    capCol.needsUpdate = true
  }, [towers, hover, focusEvent, capGeo])

  useFrame((state, dt) => {
    const m = body.current
    const capPos = capGeo.getAttribute('position') as THREE.BufferAttribute
    if (m) {
      const k = Math.min(1, dt * 2.6)
      towers.forEach((t, i) => {
        const target = height(t.p)
        cur.current[i] += (target - cur.current[i]) * k
        o.position.set(t.x, 0, t.z)
        o.scale.set(1, cur.current[i], 1)
        o.updateMatrix()
        m.setMatrixAt(i, o.matrix)
        capPos.setXYZ(i, t.x, cur.current[i] + 0.02, t.z)
      })
      m.instanceMatrix.needsUpdate = true
      capPos.needsUpdate = true
    }
    if (caps.current) {
      const mat = caps.current.material as THREE.PointsMaterial
      mat.size = 0.55 + Math.sin(state.clock.elapsedTime * 1.6) * 0.05
    }
    if (controls) controls.autoRotate = hover == null

    // Project labels and the tooltip into the DOM overlay.
    const project = (p: THREE.Vector3, el: HTMLElement | null, dx = 0, dy = 0) => {
      if (!el) return
      v.copy(p).project(camera)
      if (v.z > 1) {
        el.style.transform = 'translate(-9999px,-9999px)'
        return
      }
      const x = (v.x * 0.5 + 0.5) * size.width + dx
      const y = (-v.y * 0.5 + 0.5) * size.height + dy
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
    }
    anchors.forEach((a, i) => project(a, labelRefs.current?.[i] ?? null, 0, 6))
    if (hover != null && towers[hover] && tipRef.current) {
      const t = towers[hover]
      const top = new THREE.Vector3(t.x, cur.current[hover] + 0.1, t.z)
      const el = tipRef.current
      v.copy(top).project(camera)
      const x = (v.x * 0.5 + 0.5) * size.width
      const y = (-v.y * 0.5 + 0.5) * size.height
      const left = Math.min(Math.max(8, x - 115), size.width - 238)
      const topPx = Math.max(8, y - 104)
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(topPx)}px)`
    }
  })

  const move = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    if (e.instanceId != null && e.instanceId !== hover) onHover(e.instanceId)
    document.body.style.cursor = 'pointer'
  }

  return (
    <group>
      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 9, 6]} intensity={1.1} />
      {CENTERS.map(([x, z], i) => (
        <pointLight key={i} position={[x, 2.4, z]} intensity={6} distance={6} color={DISTRICT_COLORS[i]} />
      ))}

      {/* Glass floor with a faint trading-floor grid. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <planeGeometry args={[60, 60]} />
        <MeshReflectorMaterial
          blur={[280, 90]}
          resolution={512}
          mixBlur={1}
          mixStrength={26}
          roughness={0.95}
          depthScale={1}
          minDepthThreshold={0.4}
          maxDepthThreshold={1.4}
          color="#060b16"
          metalness={0.55}
          mirror={0.55}
        />
      </mesh>
      <Grid
        position={[0, 0.004, 0]}
        args={[40, 40]}
        cellSize={0.46}
        cellThickness={0.5}
        cellColor="#14213a"
        sectionSize={2.3}
        sectionThickness={0.9}
        sectionColor="#1f3358"
        fadeDistance={22}
        fadeStrength={1.6}
        infiniteGrid
      />

      <instancedMesh ref={plates} args={[plateGeo, undefined, lots.length]}>
        <meshStandardMaterial color="#0c1426" roughness={0.6} metalness={0.4} />
      </instancedMesh>

      <instancedMesh
        key={towers.length}
        ref={body}
        args={[bodyGeo, undefined, towers.length]}
        onPointerMove={move}
        onPointerOut={() => {
          onHover(null)
          document.body.style.cursor = ''
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (e.instanceId != null && towers[e.instanceId]) onPick(towers[e.instanceId].eventId)
        }}
      >
        <meshStandardMaterial roughness={0.28} metalness={0.25} emissive="#ffffff" emissiveIntensity={0.06} toneMapped={false} />
      </instancedMesh>

      <instancedMesh ref={ghost} args={[ghostGeo, undefined, towers.length]}>
        <meshBasicMaterial color="#ffffff" transparent opacity={0.42} depthWrite={false} />
      </instancedMesh>

      <points ref={caps} geometry={capGeo}>
        <pointsMaterial
          map={glow()}
          vertexColors
          size={0.55}
          sizeAttenuation
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </points>

      <OrbitControls
        makeDefault
        enablePan={false}
        minDistance={6}
        maxDistance={15}
        minPolarAngle={0.55}
        maxPolarAngle={1.2}
        autoRotate
        autoRotateSpeed={0.22}
        enableDamping
        target={[0, 0.7, 0]}
      />
    </group>
  )
}
