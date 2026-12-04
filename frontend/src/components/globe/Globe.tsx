/**
 * The Earth, live. A WebGL globe skinned with real NASA imagery (Blue Marble surface,
 * the latest daily satellite mosaic as today's clouds, Black Marble city lights), lit by
 * the real sun (the terminator moves with the clock), with every live feed placed where it is
 * happening: earthquakes as spikes, NASA events as glowing points, headlines as beams
 * with arcs from Washington, and the International Space Station flying its real orbit.
 */
import { Html, Line, OrbitControls, Stars } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { geoEquirectangular, geoGraticule10, geoPath } from 'd3-geo'
import { useEffect, useMemo, useRef, useState } from 'react'
import { DEMO } from '../../lib/demo'
import * as THREE from 'three'
import type { Topology } from 'topojson-specification'
import { feature, mesh } from 'topojson-client'
import { loadTopo } from '../../lib/world'

const DEG = Math.PI / 180
export const DC: [number, number] = [38.9, -77.04]

export function toXYZ(lat: number, lon: number, r = 1): THREE.Vector3 {
  const phi = (90 - lat) * DEG
  const theta = (lon + 180) * DEG
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta))
}

/** Where the sun is overhead right now (declination, and the longitude at solar noon). */
export function subsolar(d = new Date()): [number, number] {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0)
  const day = (d.getTime() - start) / 86_400_000
  const decl = -23.44 * Math.cos(((2 * Math.PI) / 365) * (day + 10))
  const hours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600
  let lon = -15 * (hours - 12)
  if (lon < -180) lon += 360
  return [decl, lon]
}

/* ── Types the globe draws ─────────────────────────────────────────────────── */

export type Marker =
  | { kind: 'quake'; id: string; lat: number; lon: number; mag: number; label: string; data: any }
  | { kind: 'event'; id: string; lat: number; lon: number; sub: string; label: string; data: any }
  | { kind: 'hotspot'; id: string; lat: number; lon: number; count: number; label: string; data: any }
  | { kind: 'storm'; id: string; lat: number; lon: number; label: string; data: any }
  | { kind: 'iss'; id: string; lat: number; lon: number; label: string; data: any }

export type Layers = { quakes: boolean; events: boolean; hotspots: boolean; iss: boolean; night: boolean }

export const EVENT_COLOR: Record<string, string> = {
  wildfire: '#ff7a1a',
  volcano: '#ff3b30',
  storm: '#38bdf8',
  flood: '#3b82f6',
  ice: '#dbeafe',
  dust: '#d6b47a',
  drought: '#eab308',
  heat: '#f43f5e',
  landslide: '#a16207',
  snow: '#f8fafc',
  other: '#a78bfa',
}

export function quakeColor(mag: number) {
  return mag >= 6 ? '#ef4444' : mag >= 5 ? '#f97316' : '#fbbf24'
}

/* ── The Earth's skin: a canvas texture from the Natural Earth borders ─────── */

function useEarthTexture(topo: Topology | null) {
  return useMemo(() => {
    if (!topo) return null
    const W = 4096
    const H = 2048
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')!
    const projection = geoEquirectangular()
      .scale(W / (2 * Math.PI))
      .translate([W / 2, H / 2])
    const path = geoPath(projection, ctx)
    // Ocean: deep navy with a soft band of light toward the equator.
    const ocean = ctx.createLinearGradient(0, 0, 0, H)
    ocean.addColorStop(0, '#0a1222')
    ocean.addColorStop(0.5, '#0f1c33')
    ocean.addColorStop(1, '#0a1222')
    ctx.fillStyle = ocean
    ctx.fillRect(0, 0, W, H)
    ctx.beginPath()
    path(geoGraticule10())
    ctx.strokeStyle = 'rgba(120,150,210,0.10)'
    ctx.lineWidth = 1.2
    ctx.stroke()
    const countries = feature(topo, topo.objects.countries as any) as any
    ctx.beginPath()
    path(countries)
    ctx.fillStyle = '#22314f'
    ctx.fill()
    // The United States, a shade warmer: this is its President's globe.
    const us = countries.features.find((f: any) => f.properties.name === 'United States of America')
    if (us) {
      ctx.beginPath()
      path(us)
      ctx.fillStyle = '#2b3d63'
      ctx.fill()
    }
    ctx.beginPath()
    path(mesh(topo, topo.objects.countries as any, (a: any, b: any) => a !== b) as any)
    ctx.strokeStyle = 'rgba(150,175,230,0.55)'
    ctx.lineWidth = 1.6
    ctx.stroke()
    ctx.beginPath()
    path(mesh(topo, topo.objects.countries as any, (a: any, b: any) => a === b) as any)
    ctx.strokeStyle = 'rgba(140,170,235,0.75)'
    ctx.lineWidth = 2
    ctx.stroke()
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.NoColorSpace
    tex.anisotropy = 8
    return tex
  }, [topo])
}

const EARTH_VS = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - wp.xyz);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`
/** The drawn map (country fills and borders): shown until the NASA imagery arrives. */
const EARTH_FS = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 sunDir;
  uniform float night;
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  void main() {
    vec3 base = texture2D(map, vUv).rgb;
    float d = dot(normalize(vWorldNormal), normalize(sunDir));
    float day = mix(1.0, smoothstep(-0.18, 0.22, d), night);
    vec3 col = base * mix(0.42, 1.35, day);
    col += vec3(1.0, 0.55, 0.25) * 0.10 * night * (1.0 - abs(smoothstep(-0.18, 0.22, d) * 2.0 - 1.0));
    float rim = pow(1.0 - max(dot(vWorldNormal, vViewDir), 0.0), 3.0);
    col += vec3(0.30, 0.50, 1.0) * rim * 0.55;
    gl_FragColor = vec4(col, 1.0);
  }
`
/**
 * The real Earth: NASA Blue Marble surface, the latest daily VIIRS/MODIS mosaic laid over
 * it as today's clouds, VIIRS Black Marble city lights on the night side, sunglint on the
 * oceans, and a warm band of scattered light along the terminator — all lit by the real sun.
 */
const PHOTO_FS = /* glsl */ `
  uniform sampler2D baseMap;
  uniform sampler2D nightMap;
  uniform sampler2D dayMap;
  uniform float hasDay;
  uniform vec3 sunDir;
  uniform float night;
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 l = normalize(sunDir);
    vec3 v = normalize(vViewDir);
    vec3 surface = texture2D(baseMap, vUv).rgb;
    // Today's clouds: bright, colourless pixels of the daily mosaic (black = no data).
    vec3 today = texture2D(dayMap, vUv).rgb;
    float lo = min(min(today.r, today.g), today.b);
    float hi = max(max(today.r, today.g), today.b);
    float cloud = hasDay * smoothstep(0.42, 0.82, lo) * (1.0 - smoothstep(0.10, 0.28, hi - lo));
    // Water: the Blue Marble ocean is dark and blue-leaning.
    float lum = dot(surface, vec3(0.299, 0.587, 0.114));
    float water = smoothstep(0.02, 0.06, surface.b - surface.g) * (1.0 - smoothstep(0.10, 0.22, lum));

    float d = dot(n, l);
    float lit = mix(1.0, smoothstep(-0.12, 0.25, d), night);
    vec3 dayCol = mix(surface * 1.18, vec3(0.97, 0.98, 1.0), cloud * 0.92);
    // Sunglint on open water.
    vec3 h = normalize(l + v);
    float glint = pow(max(dot(n, h), 0.0), 90.0) * water * (1.0 - cloud) * smoothstep(0.0, 0.2, d);
    dayCol += vec3(1.0, 0.95, 0.85) * glint * 1.4;
    dayCol *= mix(0.06, 1.0, lit);
    // City lights, only where the sun has set and the sky is clear.
    vec3 lights = texture2D(nightMap, vUv).rgb;
    float city = smoothstep(0.22, 0.75, dot(lights, vec3(0.45, 0.45, 0.10)));
    vec3 nightCol = vec3(1.0, 0.78, 0.45) * city * 1.6 * (1.0 - cloud * 0.8) + lights * 0.08;
    vec3 col = dayCol + nightCol * (1.0 - lit) * night;
    // Warm scattering along the terminator, cool atmosphere at the limb.
    float band = 1.0 - abs(smoothstep(-0.2, 0.25, d) * 2.0 - 1.0);
    col += vec3(1.0, 0.45, 0.18) * 0.16 * band * night;
    float rim = pow(1.0 - max(dot(n, v), 0.0), 2.6);
    col += vec3(0.32, 0.55, 1.0) * rim * mix(0.12, 0.75, smoothstep(-0.3, 0.4, d));
    gl_FragColor = vec4(col, 1.0);
  }
`
const ATMO_VS = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const ATMO_FS = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    float i = pow(0.68 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.2);
    gl_FragColor = vec4(0.32, 0.55, 1.0, 1.0) * i;
  }
`

/** NASA imagery, loaded once per visit (served and cached by /api/space/texture/*). */
type Imagery = { base: THREE.Texture; night: THREE.Texture; day: THREE.Texture | null }
let imageryPromise: Promise<Imagery> | null = null
function loadImagery(): Promise<Imagery> {
  if (imageryPromise) return imageryPromise
  const loader = new THREE.TextureLoader()
  const one = (name: string) =>
    loader.loadAsync(DEMO ? `/demo/texture/${name}.jpg` : `/api/space/texture/${name}`).then((t) => {
      t.colorSpace = THREE.NoColorSpace
      t.anisotropy = 8
      t.generateMipmaps = true
      t.minFilter = THREE.LinearMipmapLinearFilter
      return t
    })
  imageryPromise = Promise.all([one('base'), one('night'), one('day').catch(() => null)])
    .then(([base, night, day]) => ({ base, night, day }))
    .catch((err) => {
      imageryPromise = null // try again next mount
      throw err
    })
  return imageryPromise
}

function Earth({ topo, night }: { topo: Topology | null; night: boolean }) {
  const tex = useEarthTexture(topo)
  const [imagery, setImagery] = useState<Imagery | null>(null)
  useEffect(() => {
    let live = true
    loadImagery()
      .then((i) => live && setImagery(i))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  // Built with the textures in them, so a material never samples an empty map.
  const uniforms = useMemo(
    () => ({ map: { value: tex }, sunDir: { value: new THREE.Vector3(1, 0, 0) }, night: { value: 1 } }),
    [tex],
  )
  const photo = useMemo(
    () =>
      imagery
        ? {
            baseMap: { value: imagery.base },
            nightMap: { value: imagery.night },
            dayMap: { value: imagery.day ?? imagery.base },
            hasDay: { value: imagery.day ? 1 : 0 },
            sunDir: { value: new THREE.Vector3(1, 0, 0) },
            night: { value: 1 },
          }
        : null,
    [imagery],
  )
  useFrame(() => {
    const [lat, lon] = subsolar()
    const sun = toXYZ(lat, lon)
    const target = night ? 1 : 0
    for (const u of [uniforms, photo]) {
      if (!u) continue
      u.sunDir.value.copy(sun)
      u.night.value += (target - u.night.value) * 0.08
    }
  })
  return (
    <group>
      <mesh>
        <sphereGeometry args={[1, 160, 160]} />
        {photo ? (
          <shaderMaterial key="photo" vertexShader={EARTH_VS} fragmentShader={PHOTO_FS} uniforms={photo} />
        ) : tex ? (
          <shaderMaterial key={tex.uuid} vertexShader={EARTH_VS} fragmentShader={EARTH_FS} uniforms={uniforms} />
        ) : (
          <meshBasicMaterial color="#13203a" />
        )}
      </mesh>
      <mesh scale={1.16}>
        <sphereGeometry args={[1, 64, 64]} />
        <shaderMaterial
          vertexShader={ATMO_VS}
          fragmentShader={ATMO_FS}
          side={THREE.BackSide}
          blending={THREE.AdditiveBlending}
          transparent
          depthWrite={false}
        />
      </mesh>
    </group>
  )
}

/* ── Glowing points (NASA events, quake tips): one draw call ─────────────────── */

let glowTex: THREE.Texture | null = null
function glow() {
  if (glowTex) return glowTex
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.85)')
  grad.addColorStop(0.55, 'rgba(255,255,255,0.22)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  glowTex = new THREE.CanvasTexture(c)
  return glowTex
}

function GlowPoints({
  items,
  size,
  radius,
  onHover,
  onPick,
}: {
  items: { lat: number; lon: number; color: string; m: Marker }[]
  size: number
  radius: (m: Marker) => number
  onHover: (m: Marker | null, p?: THREE.Vector3) => void
  onPick: (m: Marker) => void
}) {
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(items.length * 3)
    const col = new Float32Array(items.length * 3)
    const c = new THREE.Color()
    items.forEach((it, i) => {
      const v = toXYZ(it.lat, it.lon, radius(it.m))
      pos.set([v.x, v.y, v.z], i * 3)
      c.set(it.color)
      col.set([c.r, c.g, c.b], i * 3)
    })
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    return g
  }, [items, radius])
  const mat = useRef<THREE.PointsMaterial>(null)
  useFrame(({ clock }) => {
    if (mat.current) mat.current.size = size * (1 + 0.12 * Math.sin(clock.elapsedTime * 2.4))
  })
  if (!items.length) return null
  return (
    <points
      geometry={geo}
      onPointerMove={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation()
        const it = e.index != null ? items[e.index] : undefined
        onHover(it?.m ?? null, it ? toXYZ(it.lat, it.lon, radius(it.m)) : undefined)
      }}
      onPointerOut={() => onHover(null)}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        const it = e.index != null ? items[e.index] : undefined
        if (it) onPick(it.m)
      }}
    >
      <pointsMaterial
        ref={mat}
        map={glow()}
        vertexColors
        size={size}
        sizeAttenuation
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
      />
    </points>
  )
}

/* ── Earthquakes: spikes that stand off the surface, longer for bigger quakes ── */

const spikeLength = (mag: number) => 0.025 + Math.max(0, mag - 2.5) * 0.03

function Quakes({
  quakes,
  onHover,
  onPick,
}: {
  quakes: Extract<Marker, { kind: 'quake' }>[]
  onHover: (m: Marker | null, p?: THREE.Vector3) => void
  onPick: (m: Marker) => void
}) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const geo = useMemo(() => new THREE.CylinderGeometry(0.0032, 0.0012, 1, 6).translate(0, 0.5, 0), [])
  useEffect(() => {
    const m = ref.current
    if (!m) return
    const o = new THREE.Object3D()
    const up = new THREE.Vector3(0, 1, 0)
    const c = new THREE.Color()
    quakes.forEach((q, i) => {
      const n = toXYZ(q.lat, q.lon).normalize()
      o.position.copy(n)
      o.quaternion.setFromUnitVectors(up, n)
      o.scale.set(1, spikeLength(q.mag), 1)
      o.updateMatrix()
      m.setMatrixAt(i, o.matrix)
      m.setColorAt(i, c.set(quakeColor(q.mag)))
    })
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [quakes])
  const strong = quakes.filter((q) => q.mag >= 5.5)
  return (
    <group>
      {quakes.length > 0 && (
        <instancedMesh
          key={quakes.length}
          ref={ref}
          args={[geo, undefined, quakes.length]}
          onPointerMove={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation()
            const q = e.instanceId != null ? quakes[e.instanceId] : undefined
            onHover(q ?? null, q ? toXYZ(q.lat, q.lon, 1 + spikeLength(q.mag)) : undefined)
          }}
          onPointerOut={() => onHover(null)}
          onClick={(e: ThreeEvent<MouseEvent>) => {
            e.stopPropagation()
            const q = e.instanceId != null ? quakes[e.instanceId] : undefined
            if (q) onPick(q)
          }}
        >
          <meshBasicMaterial toneMapped={false} />
        </instancedMesh>
      )}
      <GlowPoints
        items={quakes.map((q) => ({ lat: q.lat, lon: q.lon, color: quakeColor(q.mag), m: q }))}
        size={0.035}
        radius={(m) => 1 + spikeLength((m as any).mag)}
        onHover={onHover}
        onPick={onPick}
      />
      {strong.map((q) => (
        <Ripple key={q.id} lat={q.lat} lon={q.lon} color={quakeColor(q.mag)} />
      ))}
    </group>
  )
}

/** Expanding rings on the surface, for the quakes that matter. */
function Ripple({ lat, lon, color, speed = 0.6 }: { lat: number; lon: number; color: string; speed?: number }) {
  const ref = useRef<THREE.Group>(null)
  const p = useMemo(() => toXYZ(lat, lon, 1.002), [lat, lon])
  const q = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), p.clone().normalize()), [p])
  const offset = useMemo(() => Math.random(), [])
  useFrame(({ clock }) => {
    ref.current?.children.forEach((child, i) => {
      const t = (clock.elapsedTime * speed + offset + i / 2) % 1
      child.scale.setScalar(0.01 + t * 0.07)
      ;((child as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.8
    })
  })
  return (
    <group ref={ref} position={p} quaternion={q}>
      {[0, 1].map((i) => (
        <mesh key={i}>
          <ringGeometry args={[0.9, 1, 48]} />
          <meshBasicMaterial color={color} transparent depthWrite={false} side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
      ))}
    </group>
  )
}

/* ── Headlines: light beams over the countries in the news, arcs from Washington ── */

function arcPoints(a: THREE.Vector3, b: THREE.Vector3) {
  const angle = a.angleTo(b)
  const lift = 1 + 0.08 + angle * 0.22
  const mid1 = a.clone().lerp(b, 0.25).normalize().multiplyScalar(lift)
  const mid2 = a.clone().lerp(b, 0.75).normalize().multiplyScalar(lift)
  return new THREE.CubicBezierCurve3(a, mid1, mid2, b).getPoints(64)
}

function Hotspots({
  spots,
  onHover,
  onPick,
}: {
  spots: Extract<Marker, { kind: 'hotspot' }>[]
  onHover: (m: Marker | null, p?: THREE.Vector3) => void
  onPick: (m: Marker) => void
}) {
  const max = Math.max(1, ...spots.map((s) => s.count))
  const origin = useMemo(() => toXYZ(DC[0], DC[1], 1.002), [])
  const lines = useRef<any[]>([])
  useFrame((_, dt) => {
    lines.current.forEach((l) => {
      if (l?.material) l.material.dashOffset -= dt * 0.6
    })
  })
  return (
    <group>
      {spots.map((s, i) => {
        const end = toXYZ(s.lat, s.lon, 1.002)
        const h = 0.06 + (s.count / max) * 0.32
        const n = end.clone().normalize()
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n)
        return (
          <group key={s.id}>
            <Line
              ref={(r: any) => {
                lines.current[i] = r
              }}
              points={arcPoints(origin, end)}
              color="#a5b4fc"
              lineWidth={1.4}
              transparent
              opacity={0.55}
              dashed
              dashSize={0.04}
              gapSize={0.025}
            />
            <mesh
              position={n.clone().multiplyScalar(1 + h / 2)}
              quaternion={q}
              onPointerMove={(e) => {
                e.stopPropagation()
                onHover(s, n.clone().multiplyScalar(1 + h))
              }}
              onPointerOut={() => onHover(null)}
              onClick={(e) => {
                e.stopPropagation()
                onPick(s)
              }}
            >
              <cylinderGeometry args={[0.007, 0.014, h, 12, 1, true]} />
              <meshBasicMaterial color="#818cf8" transparent opacity={0.75} toneMapped={false} side={THREE.DoubleSide} />
            </mesh>
            <Ripple lat={s.lat} lon={s.lon} color="#818cf8" speed={0.35} />
          </group>
        )
      })}
      <mesh position={origin}>
        <sphereGeometry args={[0.012, 16, 16]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </mesh>
    </group>
  )
}

/* ── The International Space Station: a small model on its real orbit ─────── */

const ISS_R = 1.075

function slerpTrack(track: number[][], now: number): [number, number] | null {
  if (track.length < 2) return null
  for (let i = 0; i < track.length - 1; i++) {
    const [lo1, la1, t1] = track[i]
    const [lo2, la2, t2] = track[i + 1]
    if (now >= t1 && now <= t2) {
      const a = toXYZ(la1, lo1).normalize()
      const b = toXYZ(la2, lo2).normalize()
      const f = (now - t1) / (t2 - t1)
      const v = new THREE.Vector3().copy(a).lerp(b, f).normalize()
      const lat = 90 - Math.acos(v.y) / DEG
      const lon = Math.atan2(v.z, -v.x) / DEG - 180
      return [lat, lon < -180 ? lon + 360 : lon]
    }
  }
  return null
}

function StationModel() {
  const gold = '#d4a94a'
  const panel = '#1e3a8a'
  return (
    <group scale={0.55}>
      <mesh>
        <boxGeometry args={[0.07, 0.004, 0.004]} />
        <meshStandardMaterial color="#cbd5e1" metalness={0.6} roughness={0.3} />
      </mesh>
      {[-0.03, -0.018, 0.018, 0.03].map((x) =>
        [-1, 1].map((side) => (
          <mesh key={`${x}${side}`} position={[x, 0, side * 0.016]}>
            <boxGeometry args={[0.009, 0.0006, 0.026]} />
            <meshStandardMaterial color={panel} emissive={gold} emissiveIntensity={0.25} metalness={0.4} roughness={0.4} />
          </mesh>
        )),
      )}
      <mesh rotation={[0, 0, Math.PI / 2]} position={[0, 0.004, 0]}>
        <cylinderGeometry args={[0.0035, 0.0035, 0.03, 12]} />
        <meshStandardMaterial color="#f1f5f9" metalness={0.3} roughness={0.5} />
      </mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
        <cylinderGeometry args={[0.003, 0.003, 0.018, 12]} />
        <meshStandardMaterial color="#e2e8f0" metalness={0.3} roughness={0.5} />
      </mesh>
    </group>
  )
}

function Station({
  track,
  marker,
  onHover,
  onPick,
}: {
  track: number[][]
  marker: Extract<Marker, { kind: 'iss' }>
  onHover: (m: Marker | null, p?: THREE.Vector3) => void
  onPick: (m: Marker) => void
}) {
  const ref = useRef<THREE.Group>(null)
  const [past, future] = useMemo(() => {
    const now = Date.now() / 1000
    const pts = (rows: number[][]) => {
      const out: THREE.Vector3[] = []
      for (let i = 0; i < rows.length - 1; i++) {
        const a = toXYZ(rows[i][1], rows[i][0]).normalize()
        const b = toXYZ(rows[i + 1][1], rows[i + 1][0]).normalize()
        for (let k = 0; k < 6; k++) out.push(a.clone().lerp(b, k / 6).normalize().multiplyScalar(ISS_R))
      }
      const last = rows[rows.length - 1]
      if (last) out.push(toXYZ(last[1], last[0], ISS_R))
      return out
    }
    const split = track.findIndex((r) => r[2] > now)
    const cut = split < 0 ? track.length : split
    return [pts(track.slice(0, Math.max(cut, 1) + 0)), pts(track.slice(Math.max(cut - 1, 0)))]
  }, [track])
  useFrame(() => {
    const at = slerpTrack(track, Date.now() / 1000) ?? [marker.lat, marker.lon]
    const p = toXYZ(at[0], at[1], ISS_R)
    if (ref.current) {
      ref.current.position.copy(p)
      ref.current.lookAt(0, 0, 0)
    }
  })
  return (
    <group>
      {past.length > 1 && <Line points={past} color="#fde68a" lineWidth={1.2} transparent opacity={0.35} />}
      {future.length > 1 && (
        <Line points={future} color="#fde68a" lineWidth={1.2} transparent opacity={0.7} dashed dashSize={0.02} gapSize={0.015} />
      )}
      <group
        ref={ref}
        onPointerMove={(e) => {
          e.stopPropagation()
          onHover(marker, ref.current?.position.clone())
        }}
        onPointerOut={() => onHover(null)}
        onClick={(e) => {
          e.stopPropagation()
          onPick(marker)
        }}
      >
        <StationModel />
        <sprite scale={0.06}>
          <spriteMaterial map={glow()} color="#fde68a" transparent depthWrite={false} blending={THREE.AdditiveBlending} />
        </sprite>
      </group>
    </group>
  )
}

/* ── Camera: fly to whatever the President picks ───────────────────────────── */

function Rig({ focus, autoRotate }: { focus: [number, number] | null; autoRotate: boolean }) {
  const { camera } = useThree()
  const target = useRef<THREE.Vector3 | null>(null)
  const controls = useThree((s) => s.controls) as any
  useEffect(() => {
    if (!focus) return
    const dist = Math.min(Math.max(camera.position.length(), 2.4), 3.4)
    target.current = toXYZ(focus[0], focus[1], dist)
  }, [focus, camera])
  useFrame(() => {
    if (controls) controls.autoRotate = autoRotate && !target.current
    if (!target.current) return
    // Swing around the globe (not through it) by moving along the sphere of the current distance.
    const r = camera.position.length()
    const next = camera.position.clone().normalize().lerp(target.current.clone().normalize(), 0.07).normalize()
    const rr = r + (target.current.length() - r) * 0.07
    camera.position.copy(next.multiplyScalar(rr))
    camera.lookAt(0, 0, 0)
    if (camera.position.distanceTo(target.current) < 0.01) target.current = null
  })
  return null
}

/* ── The scene ────────────────────────────────────────────────────────────── */

export function Globe({
  markers,
  track,
  layers,
  selected,
  focus,
  onSelect,
  className,
}: {
  markers: Marker[]
  track: number[][]
  layers: Layers
  selected: Marker | null
  focus: [number, number] | null
  onSelect: (m: Marker | null) => void
  className?: string
}) {
  const [topo, setTopo] = useState<Topology | null>(null)
  const [hover, setHover] = useState<{ m: Marker; p: THREE.Vector3 } | null>(null)
  const [idle, setIdle] = useState(true)

  useEffect(() => {
    loadTopo()
      .then(setTopo)
      .catch(() => {})
  }, [])

  const quakes = markers.filter((m): m is Extract<Marker, { kind: 'quake' }> => m.kind === 'quake')
  const events = markers.filter((m): m is Extract<Marker, { kind: 'event' }> => m.kind === 'event')
  const spots = markers.filter((m): m is Extract<Marker, { kind: 'hotspot' }> => m.kind === 'hotspot')
  const storms = markers.filter((m): m is Extract<Marker, { kind: 'storm' }> => m.kind === 'storm')
  const iss = markers.find((m): m is Extract<Marker, { kind: 'iss' }> => m.kind === 'iss')
  const eventItems = useMemo(
    () => events.map((e) => ({ lat: e.lat, lon: e.lon, color: EVENT_COLOR[e.sub] ?? EVENT_COLOR.other, m: e as Marker })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events.length, events[0]?.id],
  )
  const eventRadius = useMemo(() => () => 1.006, [])
  const onHover = (m: Marker | null, p?: THREE.Vector3) => {
    setHover(m && p ? { m, p } : null)
    document.body.style.cursor = m ? 'pointer' : ''
  }

  const start = useMemo(() => toXYZ(DC[0] - 6, DC[1] + 8, 3.7), [])

  return (
    <div className={className} onPointerDown={() => setIdle(false)}>
      <Canvas
        camera={{ position: [start.x, start.y, start.z], fov: 40, near: 0.01, far: 100 }}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        raycaster={{ params: { Points: { threshold: 0.018 } } as any }}
        onPointerMissed={() => onSelect(null)}
      >
        <ambientLight intensity={0.6} />
        <directionalLight position={[5, 3, 5]} intensity={1.6} />
        <Stars radius={60} depth={30} count={2500} factor={2.6} saturation={0} fade speed={0.4} />
        <Earth topo={topo} night={layers.night} />
        {layers.quakes && <Quakes quakes={quakes} onHover={onHover} onPick={onSelect} />}
        {layers.events && (
          <GlowPoints items={eventItems} size={0.04} radius={eventRadius} onHover={onHover} onPick={onSelect} />
        )}
        {layers.events &&
          storms.map((s) => <Ripple key={s.id} lat={s.lat} lon={s.lon} color="#38bdf8" speed={0.9} />)}
        {layers.hotspots && <Hotspots spots={spots} onHover={onHover} onPick={onSelect} />}
        {layers.iss && iss && <Station track={track} marker={iss} onHover={onHover} onPick={onSelect} />}
        {selected && (
          <Ripple key={`sel-${selected.id}`} lat={selected.lat} lon={selected.lon} color="#ffffff" speed={0.8} />
        )}
        {hover && (
          <Html position={hover.p} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
            <div className="-translate-y-6 rounded-lg bg-black/75 px-2 py-1 text-[11.5px] whitespace-nowrap text-white shadow-lg backdrop-blur">
              {hover.m.label}
            </div>
          </Html>
        )}
        <OrbitControls
          makeDefault
          enablePan={false}
          minDistance={1.25}
          maxDistance={5}
          rotateSpeed={0.5}
          zoomSpeed={0.6}
          autoRotateSpeed={0.35}
          enableDamping
        />
        <Rig focus={focus} autoRotate={idle && !selected} />
      </Canvas>
    </div>
  )
}
