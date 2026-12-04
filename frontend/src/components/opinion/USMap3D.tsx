/**
 * The United States in 3D: every state an extruded block, raised by its value and
 * coloured by its data, under soft studio light. States without data sit as low
 * neutral plates. Heights and colours ease to new data; the map sways gently until
 * the President hovers or drags; hover lifts a state and shows its numbers.
 */
import { ContactShadows, OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { loadStates, type StateGeo } from './geometry'

export type StateDatum = { abbr: string; value: number /* 0..1 height */; color: string; label: string; detail?: string }

const PLATE = 0.06 // height of a state with no data
const PLATE_COLOR = '#e3e3e8'
const LIFT = 0.07 // extra height on hover
const sideOf = (c: THREE.Color) => c.clone().multiplyScalar(0.7)

export function USMap3D({
  data,
  height = 460,
  active,
  onPick,
}: {
  data: StateDatum[]
  height?: number
  active: boolean
  onPick?: (abbr: string) => void
}) {
  const [states, setStates] = useState<StateGeo[] | null>(null)
  const [error, setError] = useState(false)
  const [hover, setHover] = useState<string | null>(null)
  const tip = useRef<HTMLDivElement>(null)
  const byAbbr = useMemo(() => new Map(data.map((d) => [d.abbr, d])), [data])

  useEffect(() => {
    let live = true
    loadStates()
      .then((s) => live && setStates(s))
      .catch(() => live && setError(true))
    return () => {
      live = false
    }
  }, [])

  // Leaving the page (or unmounting) clears the hover state and the pointer cursor.
  useEffect(() => {
    if (!active) setHover(null)
  }, [active])
  useEffect(() => () => void (document.body.style.cursor = ''), [])

  const hovered = hover ? byAbbr.get(hover) : undefined
  const hoveredName = hover ? states?.find((s) => s.abbr === hover)?.name : undefined

  return (
    <div className="relative w-full select-none" style={{ height }}>
      {active && states && (
        <Canvas
          flat
          dpr={[1, 2]}
          shadows="percentage"
          gl={{ antialias: true, alpha: true }}
          camera={{ position: [-0.3, 12.9, 10.9], fov: 34, near: 0.1, far: 200 }}
          onPointerMissed={() => setHover(null)}
        >
          <Scene states={states} data={byAbbr} hover={hover} onHover={setHover} onPick={onPick} tip={tip} />
        </Canvas>
      )}
      {!states && !error && (
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="h-[60%] w-[70%] animate-pulse rounded-[40%] bg-soft" />
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center text-[12.5px] text-ink-3">Map unavailable</div>
      )}
      <div
        ref={tip}
        className="pointer-events-none absolute top-0 left-0 z-10 min-w-[120px] rounded-xl bg-panel/95 px-3 py-2 shadow-[0_10px_30px_-10px_rgba(0,0,0,.35)] ring-1 ring-line backdrop-blur transition-opacity duration-150"
        style={{ opacity: hover ? 1 : 0, transform: 'translate(-9999px,-9999px)' }}
      >
        {hover && (
          <>
            <div className="flex items-center gap-1.5 text-[12.5px] font-[600] text-ink">
              {hovered && <span className="h-2 w-2 rounded-full" style={{ background: hovered.color }} />}
              {hovered?.label ?? hoveredName}
            </div>
            <div className="mt-0.5 text-[11.5px] text-ink-2">{hovered ? (hovered.detail ?? '') : 'No data'}</div>
          </>
        )}
      </div>
    </div>
  )
}

type Anim = { h: number; color: THREE.Color; side: THREE.Color; glow: number }

function Scene({
  states,
  data,
  hover,
  onHover,
  onPick,
  tip,
}: {
  states: StateGeo[]
  data: Map<string, StateDatum>
  hover: string | null
  onHover: (abbr: string | null) => void
  onPick?: (abbr: string) => void
  tip: React.RefObject<HTMLDivElement | null>
}) {
  const group = useRef<THREE.Group>(null)
  const meshes = useRef(new Map<string, THREE.Mesh>())
  const dragging = useRef(false)
  const sway = useRef(0)
  const { camera, size, gl } = useThree()

  // Two materials per state: a glossy top (cap) and a darker, matte side.
  const mats = useMemo(
    () =>
      new Map(
        states.map((s) => [
          s.abbr,
          [
            new THREE.MeshPhysicalMaterial({ color: PLATE_COLOR, roughness: 0.42, metalness: 0, clearcoat: 0.55, clearcoatRoughness: 0.35 }),
            new THREE.MeshStandardMaterial({ color: sideOf(new THREE.Color(PLATE_COLOR)), roughness: 0.9, metalness: 0 }),
          ] as [THREE.MeshPhysicalMaterial, THREE.MeshStandardMaterial],
        ]),
      ),
    [states],
  )
  useEffect(() => () => mats.forEach(([a, b]) => (a.dispose(), b.dispose())), [mats])

  // Animation state per state, starting flat so the map rises on mount.
  const anim = useRef(new Map<string, Anim>())
  if (anim.current.size === 0)
    for (const s of states)
      anim.current.set(s.abbr, { h: 0.01, color: new THREE.Color(PLATE_COLOR), side: sideOf(new THREE.Color(PLATE_COLOR)), glow: 0 })

  const targetColor = useMemo(() => {
    const m = new Map<string, THREE.Color>()
    for (const s of states) m.set(s.abbr, new THREE.Color(data.get(s.abbr)?.color ?? PLATE_COLOR))
    return m
  }, [states, data])

  const tmp = useMemo(() => new THREE.Vector3(), [])

  useFrame((_, dt) => {
    const k = 1 - Math.exp(-Math.min(dt, 0.05) * 5.5)
    for (const s of states) {
      const a = anim.current.get(s.abbr)!
      const d = data.get(s.abbr)
      const target = (d ? 0.15 + Math.max(0, Math.min(1, d.value)) * 1.0 : PLATE) + (hover === s.abbr ? LIFT : 0)
      a.h += (target - a.h) * k
      const tc = targetColor.get(s.abbr)!
      a.color.lerp(tc, k)
      a.side.lerp(sideOf(tc), k)
      a.glow += ((hover === s.abbr ? 1 : 0) - a.glow) * k
      const mesh = meshes.current.get(s.abbr)
      if (mesh) mesh.scale.z = Math.max(0.005, a.h)
      const [top, side] = mats.get(s.abbr)!
      top.color.copy(a.color)
      // Sides take most of their tone from emissive, so faceted coastlines don't streak under the key light.
      side.color.copy(a.side).multiplyScalar(0.22)
      top.emissive.copy(a.color).multiplyScalar(0.28 * a.glow)
      side.emissive.copy(a.side).multiplyScalar(0.68 + 0.18 * a.glow)
    }
    // A gentle sway (±12°) that holds still while the President is hovering or dragging.
    if (!hover && !dragging.current) sway.current += Math.min(dt, 0.05)
    if (group.current) group.current.rotation.y = Math.sin(sway.current * 0.22) * 0.21

    // Pin the tooltip above the hovered state's top.
    const el = tip.current
    if (el && hover && group.current) {
      const s = states.find((x) => x.abbr === hover)
      const a = anim.current.get(hover)
      if (s && a) {
        tmp.set(s.anchor[0], a.h + 0.05, s.anchor[1])
        group.current.localToWorld(tmp)
        tmp.project(camera)
        const x = ((tmp.x + 1) / 2) * size.width
        const y = ((1 - tmp.y) / 2) * size.height
        const w = el.offsetWidth
        const left = Math.max(6, Math.min(size.width - w - 6, x - w / 2))
        el.style.transform = `translate(${left}px, ${Math.max(6, y - el.offsetHeight - 14)}px)`
      }
    }
  })

  const over = (abbr: string) => (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    if (dragging.current) return
    onHover(abbr)
    gl.domElement.style.cursor = data.has(abbr) && onPick ? 'pointer' : 'default'
  }
  const out = (abbr: string) => () => {
    if (hover === abbr) onHover(null)
    gl.domElement.style.cursor = ''
  }

  return (
    <>
      <hemisphereLight args={['#ffffff', '#d9dbe3', 1.05]} />
      <directionalLight
        position={[-8, 16, 10]}
        intensity={1.9}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0008}
        shadow-normalBias={0.06}
        shadow-camera-left={-12}
        shadow-camera-right={12}
        shadow-camera-top={9}
        shadow-camera-bottom={-9}
        shadow-camera-near={1}
        shadow-camera-far={40}
      />
      <directionalLight position={[11, 7, -7]} intensity={0.45} color="#e9ecff" />

      <group ref={group} position={[0, 0, 0.3]}>
        {states.map((s) => (
          <mesh
            key={s.abbr}
            ref={(m) => {
              if (m) meshes.current.set(s.abbr, m)
              else meshes.current.delete(s.abbr)
            }}
            geometry={s.geometry}
            material={mats.get(s.abbr)}
            rotation={[-Math.PI / 2, 0, 0]}
            scale={[1, 1, 0.01]}
            castShadow
            receiveShadow
            dispose={null}
            onPointerOver={over(s.abbr)}
            onPointerMove={over(s.abbr)}
            onPointerOut={out(s.abbr)}
            onClick={(e) => {
              e.stopPropagation()
              if (e.delta > 4) return // that was a drag, not a click
              if (data.has(s.abbr)) onPick?.(s.abbr)
            }}
          />
        ))}
        {/* The ground: catches the key light's shadow, nothing else. */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.002, 0]} receiveShadow>
          <planeGeometry args={[60, 60]} />
          <shadowMaterial transparent opacity={0.1} />
        </mesh>
      </group>
      <ContactShadows position={[0, 0.001, 0.3]} scale={26} blur={2.4} far={2.4} opacity={0.36} resolution={1024} color="#1b2033" />
      <OrbitControls
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        minDistance={8}
        maxDistance={24}
        minPolarAngle={0.25}
        maxPolarAngle={1.2}
        target={[-0.3, 0.2, 1.25]}
        onStart={() => {
          dragging.current = true
          onHover(null)
        }}
        onEnd={() => {
          dragging.current = false
        }}
      />
    </>
  )
}
