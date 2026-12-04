/**
 * Live layers on the city twin: cars flowing on the real OSM street network (speed from
 * live sensors where they exist, a time-of-day model elsewhere) and the aircraft OpenSky
 * hears overhead, shown on a 1:9 sky scale so they fit above the model.
 */
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { Dock, Incident, Sensor, Sign, SpeedLink, Weather } from './LiveWorld'
import { groundAt, onMap, type CityModel } from './model'

export type Plane = { icao: string; callsign: string; x: number; y: number; alt_m: number; speed_ms: number; heading: number; vrate: number; on_ground: boolean }
export type Live = {
  weather: Weather | null
  traffic: {
    live: boolean
    source: string
    avg_mph?: number
    as_of?: string | null
    sensors?: Sensor[]
    incidents?: Incident[]
    signs?: Sign[]
    links?: SpeedLink[]
  }
  bikes?: { source: string; docks: Dock[]; bikes: number; ebikes: number } | null
}

/** Time-of-day congestion for a weekday: 0 free-flowing … 1 gridlock. */
export function congestion(localTime: string | null | undefined): number {
  const d = localTime ? new Date(localTime) : new Date()
  const h = d.getHours() + d.getMinutes() / 60
  const weekend = d.getDay() === 0 || d.getDay() === 6
  const peak = (c: number, w: number) => Math.exp(-(((h - c) / w) ** 2))
  const k = weekend ? 0.35 * peak(14, 4) : 0.75 * peak(8.2, 1.3) + 0.85 * peak(17.4, 1.6) + 0.3 * peak(12.5, 2)
  return Math.min(1, 0.08 + k)
}

/* ── Traffic ───────────────────────────────────────────────────────────────── */

type Path = { pts: Float32Array; cum: Float32Array; len: number; major: boolean }

function buildPaths(model: CityModel): Path[] {
  const out: Path[] = []
  for (const r of model.roads) {
    const xs: number[] = []
    for (let k = 1; k + 1 < r.length; k += 2) if (onMap(model, r[k], r[k + 1])) xs.push(r[k], r[k + 1])
    if (xs.length < 4) continue
    const cum = new Float32Array(xs.length / 2)
    for (let i = 1; i < cum.length; i++) cum[i] = cum[i - 1] + Math.hypot(xs[i * 2] - xs[i * 2 - 2], xs[i * 2 + 1] - xs[i * 2 - 1])
    const len = cum[cum.length - 1]
    if (len < 25) continue
    out.push({ pts: new Float32Array(xs), cum, len, major: r[0] === 0 })
  }
  return out
}

type Car = { p: number; s: number; dir: 1 | -1; v: number; vMax: number; lane: number }

const CAR_COLORS = ['#f2f2f2', '#1c1c1e', '#8e9196', '#b9bcc1', '#2f4a7a', '#7a1f24', '#3c5a46', '#c9b79a']

export function Traffic({ model, mph, night }: { model: CityModel; mph: number; night: boolean }) {
  const paths = useMemo(() => buildPaths(model), [model])
  const count = useMemo(() => {
    const km = paths.reduce((a, p) => a + p.len * (p.major ? 2 : 1), 0) / 1000
    return Math.min(700, Math.max(60, Math.round(km * 14)))
  }, [paths])
  const cars = useMemo<Car[]>(() => {
    if (!paths.length) return []
    const weights = paths.map((p) => p.len * (p.major ? 3 : 1))
    const total = weights.reduce((a, b) => a + b, 0)
    return Array.from({ length: count }, (_, i) => {
      let r = ((i * 2654435761) % 10007) / 10007 * total
      let p = 0
      while (r > weights[p] && p < weights.length - 1) r -= weights[p++]
      const path = paths[p]
      return { p, s: ((i * 7919) % 1000) / 1000 * path.len, dir: i % 2 ? 1 : -1, v: 0, vMax: 0, lane: path.major ? 3.2 : 2 }
    })
  }, [paths, count])
  const body = useRef<THREE.InstancedMesh>(null)
  const lights = useRef<THREE.Points>(null)
  const lightPos = useMemo(() => new Float32Array(count * 2 * 3), [count])
  const lightCol = useMemo(() => {
    const a = new Float32Array(count * 2 * 3)
    for (let i = 0; i < count; i++) a.set([1, 0.95, 0.8, 0.9, 0.08, 0.05], i * 6)
    return a
  }, [count])
  const geo = useMemo(() => new THREE.BoxGeometry(4.4, 1.5, 1.85).translate(0, 0.75, 0), [])
  const o = useMemo(() => new THREE.Object3D(), [])

  useEffect(() => {
    const m = body.current
    if (!m) return
    const c = new THREE.Color()
    for (let i = 0; i < cars.length; i++) m.setColorAt(i, c.set(CAR_COLORS[(i * 31) % CAR_COLORS.length]))
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [cars])

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.1)
    const m = body.current
    if (!m || !paths.length) return
    const base = Math.min(Math.max(3, mph), 34) * 0.447 // mph → m/s (highway sensor speeds capped for downtown streets)
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i]
      let path = paths[car.p]
      if (!car.vMax) car.vMax = base * (path.major ? 1.15 : 0.75) * (0.85 + ((i * 37) % 30) / 100)
      // ease toward the target speed; occasional slow-downs read as braking
      const slow = Math.sin(performance.now() / 1700 + i) > 0.93 ? 0.35 : 1
      car.v += (car.vMax * slow - car.v) * Math.min(1, dt * 1.5)
      car.s += car.v * dt * car.dir
      if (car.s > path.len || car.s < 0) {
        car.p = (car.p * 131 + i + 7) % paths.length
        path = paths[car.p]
        car.s = car.dir > 0 ? 0 : path.len
        car.vMax = 0
        car.lane = path.major ? 3.2 : 2
      }
      // position along the polyline
      const { pts, cum } = path
      let k = 1
      while (k < cum.length - 1 && cum[k] < car.s) k++
      const seg = cum[k] - cum[k - 1] || 1
      const f = (car.s - cum[k - 1]) / seg
      const x0 = pts[(k - 1) * 2], y0 = pts[(k - 1) * 2 + 1], x1 = pts[k * 2], y1 = pts[k * 2 + 1]
      const dx = (x1 - x0) / seg, dy = (y1 - y0) / seg
      // drive on the right: offset to the right of the direction of travel
      const nx = dy * car.dir, ny = -dx * car.dir
      const x = x0 + (x1 - x0) * f + nx * car.lane
      const y = y0 + (y1 - y0) * f + ny * car.lane
      const g = groundAt(model.terrain, x, y) + 0.35
      const ang = Math.atan2(-dy * car.dir, dx * car.dir)
      o.position.set(x, g, -y)
      o.rotation.set(0, ang, 0)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      const fx = dx * car.dir * 2.3, fy = dy * car.dir * 2.3
      lightPos.set([x + fx, g + 0.8, -(y + fy), x - fx, g + 0.8, -(y - fy)], i * 6)
    }
    m.instanceMatrix.needsUpdate = true
    if (lights.current) (lights.current.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true
  })

  if (!cars.length) return null
  return (
    <group>
      <instancedMesh ref={body} args={[geo, undefined, cars.length]} castShadow>
        <meshStandardMaterial roughness={0.35} metalness={0.55} />
      </instancedMesh>
      <points ref={lights} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[lightPos, 3]} />
          <bufferAttribute attach="attributes-color" args={[lightCol, 3]} />
        </bufferGeometry>
        <pointsMaterial vertexColors size={night ? 7 : 2.5} sizeAttenuation transparent opacity={night ? 1 : 0.7} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </points>
    </group>
  )
}

/* ── Aircraft (1:9 sky scale) ──────────────────────────────────────────────── */

export const SKY_SCALE = 1 / 9

function planeGeometry() {
  const fus = new THREE.CylinderGeometry(1.6, 1.2, 36, 8).rotateZ(Math.PI / 2)
  const wing = new THREE.BoxGeometry(9, 0.5, 34).translate(1, 0, 0)
  const tail = new THREE.BoxGeometry(5, 0.4, 12).translate(-15, 0.5, 0)
  const fin = new THREE.BoxGeometry(5, 7, 0.4).translate(-15, 3.5, 0)
  const parts = [fus, wing, tail, fin].map((g) => (g.index ? g.toNonIndexed() : g))
  const merged = new THREE.BufferGeometry()
  const pos: number[] = []
  parts.forEach((p) => pos.push(...(p.attributes.position.array as Float32Array)))
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  merged.computeVertexNormals()
  parts.forEach((p) => p.dispose())
  return merged
}

export function Aircraft({ planes, fetchedAt, onHover }: { planes: Plane[]; fetchedAt: number; onHover?: (p: Plane | null, x?: number, y?: number) => void }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const geo = useMemo(planeGeometry, [])
  const strobes = useRef<THREE.Points>(null)
  const sPos = useMemo(() => new Float32Array(Math.max(1, planes.length) * 3), [planes.length])
  const o = useMemo(() => new THREE.Object3D(), [])
  useEffect(() => () => geo.dispose(), [geo])
  useFrame(({ clock }) => {
    const m = ref.current
    if (!m) return
    const dt = (performance.now() - fetchedAt) / 1000
    planes.forEach((p, i) => {
      const h = (p.heading * Math.PI) / 180
      const x = (p.x + Math.sin(h) * p.speed_ms * dt) * SKY_SCALE
      const y = (p.y + Math.cos(h) * p.speed_ms * dt) * SKY_SCALE
      const alt = Math.max(30, (p.alt_m + p.vrate * dt) * SKY_SCALE + 40)
      o.position.set(x, alt, -y)
      o.rotation.set(0, Math.PI / 2 - h, 0)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      sPos.set([x, alt + 2, -y], i * 3)
    })
    m.instanceMatrix.needsUpdate = true
    if (strobes.current) {
      ;(strobes.current.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true
      ;(strobes.current.material as THREE.PointsMaterial).opacity = Math.sin(clock.elapsedTime * 6) > 0.6 ? 1 : 0.15
    }
  })
  if (!planes.length) return null
  return (
    <group>
      <instancedMesh
        key={planes.length}
        ref={ref}
        args={[geo, undefined, planes.length]}
        onPointerMove={(e) => {
          e.stopPropagation()
          if (e.instanceId != null) onHover?.(planes[e.instanceId], e.nativeEvent.offsetX, e.nativeEvent.offsetY)
        }}
        onPointerOut={() => onHover?.(null)}
      >
        <meshStandardMaterial color="#f4f6f8" roughness={0.3} metalness={0.4} />
      </instancedMesh>
      <points ref={strobes} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[sPos, 3]} />
        </bufferGeometry>
        <pointsMaterial color="#ff4d4d" size={14} sizeAttenuation transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </points>
    </group>
  )
}
