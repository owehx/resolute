/**
 * The live world around the twin: the real sun, the region's sensors, incidents and
 * overhead message signs at their true positions (clamped to the horizon ring when
 * they are farther out), NYC DOT link speeds, Capital Bikeshare docks, rain or snow,
 * and streetlights. Everything here is driven by the /api/city/live feed.
 *
 * World axes (as CityScene): x = east (m), z = −north (m), y = up (m).
 */
import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { groundAt, onMap, type CityModel } from './model'

/* ── Live feed types ──────────────────────────────────────────────────────── */

export type Sensor = { name: string; mph: number; x: number; y: number; d: number }
export type Incident = { kind: string; label: string; type: string | null; where: string; text: string; x: number; y: number; d: number; lanes_closed: number }
export type Sign = { where: string; text: string; lines: string[]; x: number; y: number; d: number }
export type SpeedLink = { name: string; mph: number; d: number; pts: number[] }
export type Dock = { name: string; x: number; y: number; bikes: number; ebikes: number; docks: number; capacity: number; renting: boolean }
export type Weather = {
  temp_f: number | null
  conditions: string
  cloud: number
  precip: 'rain' | 'snow' | null
  precip_mm: number
  wind_mph: number
  wind_dir: number
  is_day: boolean
  local_time: string | null
  visibility_m: number | null
  source: string
}

/* ── The sun, from the clock and the city's coordinates ──────────────────── */

/** Solar elevation and azimuth (radians; azimuth from north, clockwise) right now. */
export function sunPosition(lat: number, lon: number, date = new Date()): { el: number; az: number } {
  const rad = Math.PI / 180
  const d = date.getTime() / 86_400_000 - 10957.5 // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * rad
  const q = 280.459 + 0.98564736 * d
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad
  const e = (23.439 - 0.00000036 * d) * rad
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L))
  const dec = Math.asin(Math.sin(e) * Math.sin(L))
  const gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24
  const ha = (gmst * 15 + lon) * rad - ra
  const phi = lat * rad
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha))
  let az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(ha))
  if (az < 0) az += Math.PI * 2
  return { el, az }
}

/** Unit vector toward the sun in world space. */
export function sunVector(el: number, az: number): THREE.Vector3 {
  return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el))
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

export const HORIZON = 6000 // farther things sit on this ring, at their true bearing

export function clampToHorizon(x: number, y: number): [number, number, boolean] {
  const d = Math.hypot(x, y)
  if (d <= HORIZON) return [x, y, false]
  return [(x / d) * HORIZON, (y / d) * HORIZON, true]
}

const ground = (m: CityModel, x: number, y: number) => (onMap(m, x, y) ? groundAt(m.terrain, x, y) : Math.min(...m.terrain.z) - 3)

export function speedColor(mph: number): string {
  return mph >= 45 ? '#22c55e' : mph >= 30 ? '#a3e635' : mph >= 18 ? '#f59e0b' : mph >= 8 ? '#ef4444' : '#991b1b'
}

/* ── Regional speed sensors: glowing posts colored by measured speed ──────── */

export function SensorPosts({ model, sensors, onHover }: { model: CityModel; sensors: Sensor[]; onHover: (s: Sensor | null, x?: number, y?: number) => void }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const geo = useMemo(() => new THREE.CylinderGeometry(7, 7, 1, 10).translate(0, 0.5, 0), [])
  const list = useMemo(() => sensors.filter((s) => s.d <= HORIZON * 1.6), [sensors])
  useEffect(() => {
    const m = ref.current
    if (!m) return
    const o = new THREE.Object3D()
    const c = new THREE.Color()
    list.forEach((s, i) => {
      const [x, y] = clampToHorizon(s.x, s.y)
      const h = 90 + Math.min(s.mph, 70) * 2.2
      o.position.set(x, ground(model, x, y), -y)
      o.scale.set(1, h, 1)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      m.setColorAt(i, c.set(speedColor(s.mph)))
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [list, model])
  useEffect(() => () => geo.dispose(), [geo])
  if (!list.length) return null
  return (
    <instancedMesh
      key={list.length}
      ref={ref}
      args={[geo, undefined, list.length]}
      onPointerMove={(e) => {
        e.stopPropagation()
        if (e.instanceId != null) onHover(list[e.instanceId], e.nativeEvent.offsetX, e.nativeEvent.offsetY)
      }}
      onPointerOut={() => onHover(null)}
    >
      <meshBasicMaterial toneMapped={false} fog={false} transparent opacity={0.85} />
    </instancedMesh>
  )
}

/* ── Incidents: pulsing rings and a beacon where the real event is ────────── */

const INCIDENT_COLOR: Record<string, string> = { incident: '#ef4444', disabled: '#f59e0b', closure: '#f97316', roadwork: '#f59e0b', event: '#60a5fa' }

export function Incidents({ model, incidents }: { model: CityModel; incidents: Incident[] }) {
  return (
    <group>
      {incidents.slice(0, 8).map((it, i) => {
        const [x, y] = clampToHorizon(it.x, it.y)
        const color = INCIDENT_COLOR[it.kind] ?? '#ef4444'
        return (
          <group key={`${it.text}${i}`} position={[x, ground(model, x, y), -y]}>
            <Beacon color={color} seed={i} />
            <mesh position={[0, 160, 0]}>
              <coneGeometry args={[22, 60, 4]} />
              <meshBasicMaterial color={color} toneMapped={false} fog={false} />
            </mesh>
            <mesh position={[0, 65, 0]}>
              <cylinderGeometry args={[2.5, 2.5, 130, 6]} />
              <meshBasicMaterial color={color} toneMapped={false} fog={false} transparent opacity={0.7} />
            </mesh>
          </group>
        )
      })}
    </group>
  )
}

function Beacon({ color, seed }: { color: string; seed: number }) {
  const ref = useRef<THREE.Mesh>(null)
  useFrame(({ clock }) => {
    if (!ref.current) return
    const k = (clock.elapsedTime * 0.55 + seed * 0.37) % 1
    ref.current.scale.setScalar(30 + k * 420)
    ;(ref.current.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.7
  })
  return (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} position={[0, 4, 0]}>
      <ringGeometry args={[0.9, 1, 64]} />
      <meshBasicMaterial color={color} transparent depthWrite={false} toneMapped={false} fog={false} side={THREE.DoubleSide} />
    </mesh>
  )
}

/* ── Overhead message signs: the live amber text, on a board at the sign ──── */

function signTexture(s: Sign): THREE.CanvasTexture {
  const W = 512
  const H = 220
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const g = cv.getContext('2d')!
  // housing
  g.fillStyle = '#2a2d33'
  g.beginPath()
  g.roundRect(0, 0, W, H, 18)
  g.fill()
  g.fillStyle = '#050505'
  g.beginPath()
  g.roundRect(14, 14, W - 28, H - 58, 8)
  g.fill()
  // LED matrix dots behind the text
  g.fillStyle = 'rgba(255,170,0,0.06)'
  for (let y = 22; y < H - 50; y += 7) for (let x = 22; x < W - 22; x += 7) g.fillRect(x, y, 3, 3)
  // the message
  const lines = (s.lines.length ? s.lines : [s.text]).slice(0, 3)
  const size = lines.length > 2 ? 34 : 42
  g.font = `700 ${size}px "SF Mono", ui-monospace, Menlo, monospace`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.shadowColor = 'rgba(255,170,0,0.9)'
  g.shadowBlur = 14
  g.fillStyle = '#ffb21a'
  const top = 14 + (H - 58) / 2 - ((lines.length - 1) * (size + 6)) / 2
  lines.forEach((ln, i) => g.fillText(ln.slice(0, 22), W / 2, top + i * (size + 6), W - 40))
  // caption: where it is
  g.shadowBlur = 0
  g.font = '600 20px Inter, system-ui, sans-serif'
  g.fillStyle = 'rgba(255,255,255,0.75)'
  g.fillText(`${s.where.split(',')[0].slice(0, 34)} · ${(s.d / 1609).toFixed(1)} mi`, W / 2, H - 22, W - 30)
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

export function Signs({ model, signs }: { model: CityModel; signs: Sign[] }) {
  const list = useMemo(() => signs.slice(0, 4), [signs])
  const textures = useMemo(() => list.map(signTexture), [list])
  useEffect(() => () => textures.forEach((t) => t.dispose()), [textures])
  return (
    <group>
      {list.map((s, i) => {
        const [x, y] = clampToHorizon(s.x, s.y)
        const g = ground(model, x, y)
        return (
          <group key={`${s.where}${i}`} position={[x, g, -y]}>
            <mesh position={[0, 55, 0]}>
              <cylinderGeometry args={[2, 2, 110, 6]} />
              <meshBasicMaterial color="#6b7280" fog={false} />
            </mesh>
            <sprite position={[0, 125, 0]} scale={[0.19, 0.082, 1]}>
              <spriteMaterial map={textures[i]} sizeAttenuation={false} depthWrite={false} toneMapped={false} fog={false} />
            </sprite>
          </group>
        )
      })}
    </group>
  )
}

/* ── NYC DOT: the real road links, colored by the speed measured on them ──── */

export function SpeedLinks({ model, links }: { model: CityModel; links: SpeedLink[] }) {
  const lines = useMemo(
    () =>
      links.map((l) => {
        const pts: [number, number, number][] = []
        for (let k = 0; k + 1 < l.pts.length; k += 2) {
          const [x, y] = [l.pts[k], l.pts[k + 1]]
          if (Math.hypot(x, y) > HORIZON * 1.2) continue
          pts.push([x, ground(model, x, y) + 6, -y])
        }
        return { pts, color: speedColor(l.mph), name: l.name }
      }).filter((l) => l.pts.length > 1),
    [links, model],
  )
  return (
    <group>
      {lines.map((l, i) => (
        <Line key={i} points={l.pts} color={l.color} lineWidth={4} transparent opacity={0.95} toneMapped={false} fog={false} />
      ))}
    </group>
  )
}

/* ── Capital Bikeshare docks: a pillar per dock, height = bikes there now ─── */

export function BikeDocks({ model, docks, onHover }: { model: CityModel; docks: Dock[]; onHover: (d: Dock | null, x?: number, y?: number) => void }) {
  const list = useMemo(() => docks.filter((d) => onMap(model, d.x, d.y)), [docks, model])
  const ref = useRef<THREE.InstancedMesh>(null)
  const geo = useMemo(() => new THREE.CylinderGeometry(3.2, 3.2, 1, 12).translate(0, 0.5, 0), [])
  useEffect(() => {
    const m = ref.current
    if (!m) return
    const o = new THREE.Object3D()
    const c = new THREE.Color()
    list.forEach((d, i) => {
      o.position.set(d.x, groundAt(model.terrain, d.x, d.y), -d.y)
      o.scale.set(1, 4 + (d.bikes + d.ebikes) * 2.6, 1)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      m.setColorAt(i, c.set(!d.renting ? '#6b7280' : d.bikes + d.ebikes === 0 ? '#ef4444' : d.ebikes > d.bikes / 2 ? '#38bdf8' : '#2563eb'))
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [list, model])
  useEffect(() => () => geo.dispose(), [geo])
  if (!list.length) return null
  return (
    <instancedMesh
      key={list.length}
      ref={ref}
      args={[geo, undefined, list.length]}
      castShadow
      onPointerMove={(e) => {
        e.stopPropagation()
        if (e.instanceId != null) onHover(list[e.instanceId], e.nativeEvent.offsetX, e.nativeEvent.offsetY)
      }}
      onPointerOut={() => onHover(null)}
    >
      <meshStandardMaterial roughness={0.4} metalness={0.1} emissive="#1d4ed8" emissiveIntensity={0.25} />
    </instancedMesh>
  )
}

/* ── Rain / snow, blowing with the real wind ──────────────────────────────── */

export function Precipitation({ model, kind, intensity, windMph, windDir, focus }: { model: CityModel; kind: 'rain' | 'snow'; intensity: number; windMph: number; windDir: number; focus: THREE.Vector3 }) {
  const N = Math.round(Math.min(1, 0.35 + intensity) * (kind === 'rain' ? 6000 : 4000))
  const R = model.half * 1.4
  const TOP = 520
  const state = useMemo(() => {
    const p = new Float32Array(N * 3)
    for (let i = 0; i < N; i++) p.set([(Math.random() * 2 - 1) * R, Math.random() * TOP, (Math.random() * 2 - 1) * R], i * 3)
    return p
  }, [N, R])
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * (kind === 'rain' ? 6 : 3)), 3))
    return g
  }, [N, kind])
  useEffect(() => () => geo.dispose(), [geo])
  // wind blows FROM windDir: drift toward windDir + 180°
  const to = ((windDir + 180) * Math.PI) / 180
  const w = windMph * 0.447 * (kind === 'rain' ? 0.6 : 1.2)
  const vx = Math.sin(to) * w
  const vz = -Math.cos(to) * w
  const fall = kind === 'rain' ? 26 : 2.4
  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.1)
    const pos = geo.attributes.position as THREE.BufferAttribute
    const a = pos.array as Float32Array
    for (let i = 0; i < N; i++) {
      let x = state[i * 3] + vx * dt
      let y = state[i * 3 + 1] - fall * dt
      let z = state[i * 3 + 2] + vz * dt
      if (kind === 'snow') {
        x += Math.sin(y * 0.05 + i) * 0.05
      }
      if (y < 0) {
        y = TOP
        x = (Math.random() * 2 - 1) * R
        z = (Math.random() * 2 - 1) * R
      }
      if (x > R) x -= 2 * R
      if (x < -R) x += 2 * R
      if (z > R) z -= 2 * R
      if (z < -R) z += 2 * R
      state[i * 3] = x
      state[i * 3 + 1] = y
      state[i * 3 + 2] = z
      const X = x + focus.x
      const Z = z + focus.z
      if (kind === 'rain') {
        a.set([X, y, Z, X - vx * 0.05, y + 4.5, Z - vz * 0.05], i * 6)
      } else a.set([X, y, Z], i * 3)
    }
    pos.needsUpdate = true
  })
  if (kind === 'rain')
    return (
      <lineSegments geometry={geo} frustumCulled={false}>
        <lineBasicMaterial color="#c7d6ea" transparent opacity={0.35} depthWrite={false} />
      </lineSegments>
    )
  return (
    <points geometry={geo} frustumCulled={false}>
      <pointsMaterial color="#ffffff" size={2.2} sizeAttenuation transparent opacity={0.9} depthWrite={false} />
    </points>
  )
}

/* ── Streetlights: sodium pools along every street, at night ──────────────── */

export function Streetlights({ model }: { model: CityModel }) {
  const { lamps, pools } = useMemo(() => {
    const lamp: number[] = []
    for (const r of model.roads) {
      const step = r[0] === 0 ? 30 : 42
      const off = r[0] === 0 ? 7.5 : 4.8
      let carry = 0
      for (let k = 1; k + 3 < r.length; k += 2) {
        const [x0, y0, x1, y1] = [r[k], r[k + 1], r[k + 2], r[k + 3]]
        if (!onMap(model, x0, y0) || !onMap(model, x1, y1)) continue
        const len = Math.hypot(x1 - x0, y1 - y0)
        if (len < 1) continue
        const dx = (x1 - x0) / len
        const dy = (y1 - y0) / len
        for (let s = carry; s < len; s += step) {
          const side = Math.floor(s / step) % 2 ? 1 : -1
          const x = x0 + dx * s + dy * off * side
          const y = y0 + dy * s - dx * off * side
          lamp.push(x, groundAt(model.terrain, x, y), -y)
        }
        carry = (carry + step - (len % step)) % step
      }
    }
    const lamps = new Float32Array(lamp.length)
    const pools = new Float32Array(lamp.length)
    for (let i = 0; i < lamp.length; i += 3) {
      lamps.set([lamp[i], lamp[i + 1] + 8, lamp[i + 2]], i)
      pools.set([lamp[i], lamp[i + 1] + 1.2, lamp[i + 2]], i)
    }
    return { lamps, pools }
  }, [model])
  return (
    <group>
      <points frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[pools, 3]} />
        </bufferGeometry>
        <pointsMaterial color="#ff9a3c" size={26} sizeAttenuation transparent opacity={0.13} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </points>
      <points frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[lamps, 3]} />
        </bufferGeometry>
        <pointsMaterial color="#ffd6a0" size={3.4} sizeAttenuation transparent opacity={0.95} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </points>
    </group>
  )
}
