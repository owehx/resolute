/**
 * The city twin in 3D. Every building is extruded from its real OpenStreetMap footprint
 * and merged into ONE mesh (thousands of buildings, one draw call); simulations recolor
 * it through a per-vertex color buffer. At night, a small shader patch turns the vertex
 * color into lit windows, so a blackout visibly goes dark block by block.
 *
 * World axes: x = east (m), z = −north (m), y = elevation (m), true scale.
 */
import { OrbitControls, Sky, Stars } from '@react-three/drei'
import { Canvas, useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  FACILITY,
  HAZARD,
  KIND_LABEL,
  groundAt,
  onMap,
  type BlackoutResult,
  type CityModel,
  type FloodResult,
  type HazardKind,
  type HazardResult,
} from './model'
import { Aircraft, Traffic, type Plane } from './LiveLayers'
import {
  BikeDocks,
  Incidents,
  Precipitation,
  SensorPosts,
  Signs,
  SpeedLinks,
  Streetlights,
  clampToHorizon,
  speedColor,
  sunPosition,
  sunVector,
  type Dock,
  type Incident,
  type Sensor,
  type Sign,
  type SpeedLink,
  type Weather,
} from './LiveWorld'

export type Mode = 'flood' | 'blackout' | 'hazard'

export type SceneProps = {
  model: CityModel
  mode: Mode
  waterLevel: number
  flood: FloodResult | null
  blackout: BlackoutResult | null
  blackoutStarted: number // performance.now() when the current blackout began
  hazard: HazardResult | null
  hazardKind: HazardKind
  onPick?: (x: number, y: number) => void
  onSubstation?: (i: number) => void
  /** Live layers: traffic speed (mph), aircraft, and whether it is night in the city. */
  live?: {
    mph: number
    traffic: boolean
    planes: Plane[]
    planesAt: number
    air: boolean
    night: boolean
    /** 0 free-flowing … 1 gridlock, for the city's own streets. */
    congestion?: number
    weatherOn?: boolean
    weather?: Weather | null
    sensors?: Sensor[]
    incidents?: Incident[]
    signs?: Sign[]
    links?: SpeedLink[]
    docks?: Dock[]
  }
}

const BASE: Record<string, string> = {
  residential: '#ebe3d5',
  commercial: '#dfe1e6',
  civic: '#e9dfcc',
  industrial: '#d8d4cc',
  structure: '#cfc9bf',
  mixed: '#e4e0d8',
}

const c = (hex: string) => new THREE.Color(hex)
const FLOOD_LO = c('#8ec0ec')
const FLOOD_HI = c('#1e4fd6')
const LIT = c('#ffcf87')
const LIT_COOL = c('#dfe8ff')
const NIGHT_DARK = c('#252b3a')

type Tip = { bi: number; x: number; y: number } | null

/* Labels are plain DOM in one overlay, moved every frame by a projector inside the
   canvas: no React root per label, and hovering never re-renders the scene. */
type Anchor = { id: string; kind: 'facility' | 'substation' | 'hazard' | 'incident'; idx: number; x: number; y: number; z: number; text?: string; color?: string }
type Info = { lines: string[]; x: number; y: number } | null
const INCIDENT_PILL: Record<string, string> = { incident: '#ef4444', disabled: '#d97706', closure: '#ea580c', roadwork: '#d97706', event: '#2563eb' }

export function CityScene(props: SceneProps) {
  const tipSetter = useRef<(t: Tip) => void>(() => {})
  const planeSetter = useRef<(t: { p: Plane; x: number; y: number } | null) => void>(() => {})
  const infoSetter = useRef<(t: Info) => void>(() => {})
  const els = useRef(new Map<string, HTMLElement>())
  const { model, mode, blackout, hazard } = props
  const half = model.half
  const night = mode === 'blackout' || !!props.live?.night
  // Frame the whole box, and the tallest tower in it.
  const span = Math.max(half, model.stats.tallest * 1.4)
  const dem = model.terrain.source.includes('USGS') ? 'USGS 3DEP elevation' : 'Copernicus DEM'

  const anchors = useMemo<Anchor[]>(() => {
    const out: Anchor[] = []
    model.facilities.forEach((f, i) => {
      if (onMap(model, f[2], f[3]) && Math.abs(f[2]) < half * 1.15 && Math.abs(f[3]) < half * 1.15)
        out.push({ id: `f${i}`, kind: 'facility', idx: i, x: f[2], y: f[4] + 32, z: -f[3] })
    })
    if (mode === 'blackout')
      model.substations.forEach((sb, i) => {
        if (onMap(model, sb[1], sb[2]))
          out.push({ id: `s${i}`, kind: 'substation', idx: i, x: sb[1], y: groundAt(model.terrain, sb[1], sb[2]) + 44, z: -sb[2] })
      })
    if (mode === 'hazard' && hazard)
      out.push({ id: 'hz', kind: 'hazard', idx: 0, x: hazard.at[0], y: groundAt(model.terrain, hazard.at[0], hazard.at[1]) + 60, z: -hazard.at[1] })
    if (props.live?.traffic)
      (props.live.incidents ?? []).slice(0, 6).forEach((it, i) => {
        const [x, y] = clampToHorizon(it.x, it.y)
        const road = it.where.split(/ AT | PAST | PRIOR | BETWEEN | @ /i)[0].trim()
        out.push({
          id: `i${i}`,
          kind: 'incident',
          idx: i,
          x,
          y: 215,
          z: -y,
          text: `${it.label} · ${road.slice(0, 26)} · ${(it.d / 1609).toFixed(1)} mi${it.lanes_closed ? ` · ${it.lanes_closed} lane${it.lanes_closed > 1 ? 's' : ''} shut` : ''}`,
          color: INCIDENT_PILL[it.kind] ?? '#ef4444',
        })
      })
    return out
  }, [model, mode, hazard, half, props.live?.traffic, props.live?.incidents])

  return (
    <div className="relative h-full w-full overflow-hidden rounded-[20px] ring-1 ring-line" style={{ background: night ? '#070a14' : '#dfe7ef' }}>
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [-span * 1.1, span * 1.0, span * 1.5], fov: 38, near: 4, far: 30000 }}
        gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <World
          {...props}
          onTip={(t) => tipSetter.current(t)}
          onPlane={(p, x, y) => planeSetter.current(p ? { p, x: x ?? 0, y: y ?? 0 } : null)}
          onInfo={(lines, x, y) => infoSetter.current(lines ? { lines, x: x ?? 0, y: y ?? 0 } : null)}
        />
        <Projector anchors={anchors} els={els} />
      </Canvas>
      <Labels anchors={anchors} els={els} props={props} blackout={blackout} />
      <Tooltip model={model} props={props} register={(f) => (tipSetter.current = f)} />
      <PlaneTip register={(f) => (planeSetter.current = f)} />
      <InfoTip register={(f) => (infoSetter.current = f)} />
      <div className="pointer-events-none absolute bottom-2 left-3 text-[10.5px]" style={{ color: night ? '#8b93a7' : '#6b7280' }}>
        © OpenStreetMap contributors · {dem} · drag to orbit, scroll to zoom
      </div>
    </div>
  )
}

/* ── Scene contents ───────────────────────────────────────────────────────── */

function World(
  props: SceneProps & {
    onTip: (t: Tip) => void
    onPlane: (p: Plane | null, x?: number, y?: number) => void
    onInfo: (lines: string[] | null, x?: number, y?: number) => void
  },
) {
  const { model, mode, live } = props
  const night = mode === 'blackout' || !!live?.night
  const half = model.half
  const th = model.terrain.half
  const wx = live?.weatherOn === false ? null : (live?.weather ?? null)
  const cloud = wx?.cloud ?? 0.12
  // The real sun for this city, now. "Night · off" after dark shows a mid-afternoon sun.
  const real = sunPosition(model.center[0], model.center[1])
  const sun = !night && real.el < 0.12 ? { el: 0.62, az: (205 * Math.PI) / 180 } : real
  const dir = sunVector(sun.el, sun.az)
  const low = THREE.MathUtils.clamp(sun.el / 0.45, 0, 1)
  const sunColor = new THREE.Color('#ffae70').lerp(new THREE.Color('#fff3e2'), low)
  const sunI = (0.7 + 1.8 * low) * (1 - 0.6 * cloud)
  const wet = wx?.precip ? 0.62 : 1
  const fogCol = new THREE.Color('#e3e9ef').lerp(new THREE.Color('#bcc4cd'), cloud).lerp(new THREE.Color('#f2c9a3'), (1 - low) * 0.25 * (1 - cloud))
  const nightFog = new THREE.Color('#070a14').lerp(new THREE.Color('#141a26'), cloud)
  const focus = useMemo(() => new THREE.Vector3(), [])
  return (
    <>
      {night ? (
        <>
          <color attach="background" args={[nightFog]} />
          <fog attach="fog" args={[nightFog, th * 1.4, th * 5 * wet]} />
          {cloud < 0.75 && <Stars radius={6000} depth={800} count={2500} factor={60} fade speed={0.4} />}
          <hemisphereLight args={['#4a5a80', '#141822', 0.6 + 0.25 * cloud]} />
          <directionalLight position={[-800, 1400, 600]} intensity={0.45} color="#9fb4ff" />
          <Streetlights model={model} />
        </>
      ) : (
        <>
          <color attach="background" args={[fogCol]} />
          <fog attach="fog" args={[fogCol, th * 1.7, th * 6 * (1 - 0.4 * cloud) * wet]} />
          <Sky
            distance={20000}
            sunPosition={[dir.x * 1000, dir.y * 1000, dir.z * 1000]}
            turbidity={3 + 9 * cloud}
            rayleigh={0.6 + 1.6 * (1 - low) * (1 - cloud)}
            mieCoefficient={0.004 + 0.012 * cloud}
            mieDirectionalG={0.84}
          />
          <hemisphereLight args={['#f4f7ff', '#c9c2b4', 0.62 + 0.55 * cloud]} />
          <directionalLight
            position={[dir.x * 1800, Math.max(dir.y, 0.05) * 1800, dir.z * 1800]}
            intensity={sunI}
            color={sunColor}
            castShadow
            shadow-mapSize={[2048, 2048]}
            shadow-camera-left={-half * 1.3}
            shadow-camera-right={half * 1.3}
            shadow-camera-top={half * 1.3}
            shadow-camera-bottom={-half * 1.3}
            shadow-camera-near={10}
            shadow-camera-far={6000}
            shadow-bias={-0.0004}
          />
        </>
      )}
      <Terrain model={model} night={night} onPick={props.onPick} mode={mode} />
      <Roads model={model} night={night} congestion={live?.congestion ?? 0.3} flow={!!live?.traffic} />
      <Water model={model} level={mode === 'flood' ? props.waterLevel : 0} night={night} />
      <Buildings {...props} />
      <Facilities model={model} night={night} />
      {live?.traffic && <Traffic model={model} mph={live.mph} night={night} />}
      {live?.traffic && live.sensors && (
        <SensorPosts
          model={model}
          sensors={live.sensors}
          onHover={(s, x, y) => props.onInfo(s ? [s.name, `${Math.round(s.mph)} mph now · ${(s.d / 1609).toFixed(1)} mi away`, 'MD CHART sensor'] : null, x, y)}
        />
      )}
      {live?.traffic && live.incidents && <Incidents model={model} incidents={live.incidents} />}
      {live?.traffic && live.signs && <Signs model={model} signs={live.signs} />}
      {live?.traffic && live.links && <SpeedLinks model={model} links={live.links} />}
      {live?.docks && (
        <BikeDocks
          model={model}
          docks={live.docks}
          onHover={(d, x, y) =>
            props.onInfo(d ? [d.name, `${d.bikes} bikes · ${d.ebikes} e-bikes`, `${d.docks} open docks`] : null, x, y)
          }
        />
      )}
      {wx?.precip && <Precipitation model={model} kind={wx.precip} intensity={Math.min(1, (wx.precip_mm ?? 0) / 4)} windMph={wx.wind_mph} windDir={wx.wind_dir} focus={focus} />}
      {live?.air && <Aircraft planes={live.planes} fetchedAt={live.planesAt} onHover={props.onPlane} />}
      {mode === 'blackout' && <Substations model={model} blackout={props.blackout} onSubstation={props.onSubstation} />}
      {mode === 'hazard' && props.hazard && <HazardZone model={model} hazard={props.hazard} kind={props.hazardKind} />}
      <OrbitControls
        makeDefault
        target={[0, 15, 0]}
        enableDamping
        dampingFactor={0.08}
        minDistance={60}
        maxDistance={th * 6}
        maxPolarAngle={Math.PI / 2 - 0.06}
      />
    </>
  )
}

/* ── Buildings: one merged mesh, recolored per simulation ─────────────────── */

function buildGeometry(model: CityModel) {
  const parts: THREE.BufferGeometry[] = []
  const owners: number[] = []
  for (const [bi, minH, h, ring] of model.shapes) {
    const pts: THREE.Vector2[] = []
    for (let k = 0; k < ring.length; k += 2) pts.push(new THREE.Vector2(ring[k], ring[k + 1]))
    if (pts.length < 3) continue
    // Ground-floor shapes are sunk 1.5 m so a sloping street never shows a gap under them.
    const sink = minH === 0 ? 1.5 : 0
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: Math.max(h - minH, 0.6) + sink, bevelEnabled: false, curveSegments: 1 })
    g.deleteAttribute('uv')
    g.rotateX(-Math.PI / 2)
    g.translate(0, model.buildings[bi][9] + minH - sink, 0)
    parts.push(g.index ? g.toNonIndexed() : g)
    owners.push(bi)
  }
  const merged = mergeGeometries(parts, false)!
  const vb = new Int32Array(merged.attributes.position.count)
  let at = 0
  parts.forEach((p, i) => {
    const n = p.attributes.position.count
    vb.fill(owners[i], at, at + n)
    at += n
    p.dispose()
  })
  merged.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vb.length * 3), 3))
  // How much of a curtain-wall tower each building is: tall offices read as glass.
  const glass = new Float32Array(vb.length)
  const per = model.buildings.map((b) => {
    const officeish = b[0] === 'commercial' || b[0] === 'mixed' || b[0] === 'civic'
    return THREE.MathUtils.clamp((b[1] - (officeish ? 32 : 70)) / 45, 0, 1)
  })
  for (let v = 0; v < vb.length; v++) glass[v] = per[vb[v]]
  merged.setAttribute('glass', new THREE.BufferAttribute(glass, 1))
  merged.computeBoundingSphere()
  return { geometry: merged, vb }
}

function makeMaterial() {
  const glow = { value: 0 }
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.06 })
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.glow = glow
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glass;\nvarying float vGlass;\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvGlass = glass;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWNormal = normalize(mat3(modelMatrix) * objectNormal);',
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float glow;\nvarying float vGlass;\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // Daytime facades: floor lines, punched windows, and curtain-wall glass that
          // reflects a sky gradient. Fades out as the night glow comes on.
          float day = 1.0 - glow;
          vec3 nrm = normalize(vWNormal);
          float wallF = 1.0 - step(0.55, abs(nrm.y));
          if (day > 0.01 && wallF > 0.5) {
            float fl = fract(vWPos.y / 3.4);
            float along = abs(nrm.x) > abs(nrm.z) ? vWPos.z : vWPos.x;
            float bay = fract(along / 3.1);
            vec3 V = normalize(cameraPosition - vWPos);
            vec3 R = reflect(-V, nrm);
            vec3 sky = mix(vec3(0.62, 0.68, 0.74), vec3(0.42, 0.56, 0.74), clamp(R.y * 1.6, 0.0, 1.0));
            float fres = pow(1.0 - max(dot(V, nrm), 0.0), 3.0);
            vec3 glassCol = mix(vec3(0.17, 0.22, 0.28), sky, 0.38 + 0.45 * fres);
            float win = step(0.2, bay) * step(bay, 0.8) * step(0.28, fl) * step(fl, 0.86);
            vec3 punched = mix(diffuseColor.rgb, glassCol * 0.9, win * 0.7);
            float mull = step(0.07, fract(along / 1.55)) * step(0.05, fl);
            vec3 tower = mix(diffuseColor.rgb * 0.55, glassCol, mull);
            vec3 facade = mix(punched, tower, vGlass);
            facade *= 1.0 - 0.12 * (1.0 - step(0.04, fl));
            diffuseColor.rgb = mix(diffuseColor.rgb, facade, day);
          }
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        if (glow > 0.0) {
          float wall = 1.0 - step(0.55, abs(vWNormal.y));
          float floorBand = step(0.42, fract(vWPos.y / 3.4));
          float along = abs(vWNormal.x) > abs(vWNormal.z) ? vWPos.z : vWPos.x;
          float bay = step(0.38, fract(along / 3.1));
          float noise = fract(sin(dot(floor(vec2(along / 3.1, vWPos.y / 3.4)), vec2(12.9898, 78.233))) * 43758.5453);
          float lit = wall * floorBand * bay * step(0.28, noise);
          totalEmissiveRadiance += vColor.rgb * glow * (0.06 + 1.25 * lit);
        }`,
      )
  }
  return { mat, glow }
}

function Buildings(props: SceneProps & { onTip: (t: Tip) => void }) {
  const { model, mode, flood, blackout, blackoutStarted, hazard, hazardKind, waterLevel } = props
  const lit = mode === 'blackout' || !!props.live?.night
  const { geometry, vb } = useMemo(() => buildGeometry(model), [model])
  const { mat, glow } = useMemo(makeMaterial, [])
  const perBuilding = useMemo(() => new Float32Array(model.buildings.length * 3), [model])
  const anim = useRef({ active: true })

  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => mat.dispose(), [mat])

  // Any change to the inputs restarts the painter for a while (animations need frames).
  useEffect(() => {
    anim.current.active = true
  }, [mode, flood, blackout, hazard, waterLevel, model, lit])

  const paint = (now: number) => {
    const col = new THREE.Color()
    const tmp = new THREE.Color()
    let animating = false
    const t = (now - blackoutStarted) / 1000
    const hz = hazard ? c(HAZARD[hazardKind].color) : null
    model.buildings.forEach((b, i) => {
      if (lit) {
        col.copy(i % 7 === 0 ? LIT_COOL : LIT).multiplyScalar(0.8 + ((i * 2654435761) % 1000) / 2500)
        if (mode === 'flood' && waterLevel - b[9] > 0.05) col.copy(FLOOD_HI)
        if (mode === 'hazard' && hazard?.inside[i] && hz) col.copy(hz)
        if (mode === 'blackout' && blackout?.dark[i]) {
          const k = Math.min(Math.max((t - blackout.delay[i]) / 0.35, 0), 1)
          if (k < 1) animating = true
          // a brief flicker before it dies
          const flick = k > 0 && k < 1 ? (Math.sin(t * 60 + i) > 0 ? 1 : 0.3) : 1
          col.lerp(NIGHT_DARK, k).multiplyScalar(flick)
        }
      } else {
        col.set(BASE[b[0]] ?? BASE.mixed).multiplyScalar(0.92 + (((i * 2246822519) >>> 0) % 1000) / 7000)
        if (mode === 'flood') {
          const d = waterLevel - b[9]
          if (d > 0.05) col.copy(FLOOD_LO).lerp(FLOOD_HI, Math.min(d / 3, 1))
        } else if (mode === 'hazard' && hazard?.inside[i] && hz) {
          const r = Math.hypot(b[6] - hazard.at[0], b[7] - hazard.at[1]) / hazard.radius
          col.copy(hz).lerp(tmp.set('#7f1d1d'), Math.max(0, 0.6 - r * 0.6))
        }
      }
      perBuilding[i * 3] = col.r
      perBuilding[i * 3 + 1] = col.g
      perBuilding[i * 3 + 2] = col.b
    })
    const attr = geometry.attributes.color as THREE.BufferAttribute
    const arr = attr.array as Float32Array
    for (let v = 0; v < vb.length; v++) {
      const b = vb[v] * 3
      arr[v * 3] = perBuilding[b]
      arr[v * 3 + 1] = perBuilding[b + 1]
      arr[v * 3 + 2] = perBuilding[b + 2]
    }
    attr.needsUpdate = true
    return animating
  }

  useFrame(() => {
    glow.value = THREE.MathUtils.lerp(glow.value, lit ? 1 : 0, 0.15)
    if (!anim.current.active) return
    const still = paint(performance.now())
    if (!still && Math.abs(glow.value - (lit ? 1 : 0)) < 0.01) anim.current.active = false
  })

  // Keep painting while the flood level slides.
  useEffect(() => {
    anim.current.active = true
  }, [waterLevel])

  const handleMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    if (e.faceIndex == null) return
    const bi = vb[e.faceIndex * 3]
    props.onTip({ bi, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY })
  }

  return (
    <mesh
      geometry={geometry}
      material={mat}
      castShadow={!lit}
      receiveShadow
      onPointerMove={handleMove}
      onPointerOut={() => props.onTip(null)}
      onClick={(e) => {
        if (e.delta > 4 || !props.onPick) return
        e.stopPropagation()
        props.onPick(e.point.x, -e.point.z)
      }}
    />
  )
}

/* ── Ground, streets, water ───────────────────────────────────────────────── */

function Terrain({ model, night, onPick, mode }: { model: CityModel; night: boolean; onPick?: (x: number, y: number) => void; mode: Mode }) {
  const geometry = useMemo(() => {
    const { n, half, z } = model.terrain
    const g = new THREE.PlaneGeometry(half * 2, half * 2, n - 1, n - 1)
    g.rotateX(-Math.PI / 2)
    const pos = g.attributes.position as THREE.BufferAttribute
    const colors = new Float32Array(pos.count * 3)
    const lo = c('#d9d3c3')
    const hi = c('#c9cfbf')
    const tmp = new THREE.Color()
    const zmin = Math.min(...z)
    const zmax = Math.max(...z, zmin + 1)
    for (let iy = 0; iy < n; iy++)
      for (let ix = 0; ix < n; ix++) {
        const v = iy * n + ix
        const h = z[(n - 1 - iy) * n + ix]
        pos.setY(v, h)
        tmp.copy(lo).lerp(hi, (h - zmin) / (zmax - zmin))
        colors.set([tmp.r, tmp.g, tmp.b], v * 3)
      }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.computeVertexNormals()
    return g
  }, [model])
  useEffect(() => () => geometry.dispose(), [geometry])
  const th = model.terrain.half
  return (
    <group>
      <mesh
        geometry={geometry}
        receiveShadow
        onClick={(e) => {
          if (e.delta > 4 || !onPick || mode !== 'hazard') return
          onPick(e.point.x, -e.point.z)
        }}
      >
        <meshStandardMaterial vertexColors roughness={1} color={night ? '#4a5266' : '#ffffff'} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
      </mesh>
      {/* the world beyond the model, so the edge doesn't float in space */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, Math.min(...model.terrain.z) - 3, 0]} receiveShadow>
        <planeGeometry args={[th * 14, th * 14]} />
        <meshStandardMaterial color={night ? '#0e121b' : '#d3d6cf'} roughness={1} />
      </mesh>
    </group>
  )
}

const CONGESTION_STOPS: [number, THREE.Color][] = [
  [0, c('#22c55e')],
  [0.45, c('#eab308')],
  [0.7, c('#ef4444')],
  [1, c('#7f1d1d')],
]

export function congestionColor(k: number, out = new THREE.Color()): THREE.Color {
  for (let i = 1; i < CONGESTION_STOPS.length; i++) {
    const [b, cb] = CONGESTION_STOPS[i]
    const [a, ca] = CONGESTION_STOPS[i - 1]
    if (k <= b) return out.copy(ca).lerp(cb, (k - a) / (b - a))
  }
  return out.copy(CONGESTION_STOPS[CONGESTION_STOPS.length - 1][1])
}

function ribbon(out: number[], cols: number[], col: THREE.Color, model: CityModel, x0: number, y0: number, x1: number, y1: number, w: number, lift: number) {
  const len = Math.hypot(x1 - x0, y1 - y0)
  if (len < 0.5) return
  const nx = ((y1 - y0) / len) * (w / 2)
  const ny = (-(x1 - x0) / len) * (w / 2)
  const g0 = groundAt(model.terrain, x0, y0) + lift
  const g1 = groundAt(model.terrain, x1, y1) + lift
  const a = [x0 + nx, g0, -(y0 + ny)]
  const b = [x0 - nx, g0, -(y0 - ny)]
  const cc = [x1 + nx, g1, -(y1 + ny)]
  const d = [x1 - nx, g1, -(y1 - ny)]
  out.push(...a, ...b, ...cc, ...b, ...d, ...cc)
  for (let k = 0; k < 6; k++) cols.push(col.r, col.g, col.b)
}

/** Streets as real asphalt ribbons; with traffic on, a congestion stripe on the arteries. */
function Roads({ model, night, congestion, flow }: { model: CityModel; night: boolean; congestion: number; flow: boolean }) {
  const { asphalt, stripes } = useMemo(() => {
    const A: number[] = []
    const AC: number[] = []
    const F: number[] = []
    const FC: number[] = []
    const major = c(night ? '#1b1f28' : '#5d626b')
    const minor = c(night ? '#171a22' : '#767a82')
    const tmp = new THREE.Color()
    model.roads.forEach((r, ri) => {
      const isMajor = r[0] === 0
      const w = isMajor ? 11 : 6.5
      const hash = (((ri * 2654435761) >>> 0) % 1000) / 1000
      const k = THREE.MathUtils.clamp(congestion + (hash - 0.5) * 0.5 + (isMajor ? 0.08 : -0.12), 0, 1)
      congestionColor(k, tmp)
      for (let q = 1; q + 3 < r.length; q += 2) {
        const [x0, y0, x1, y1] = [r[q], r[q + 1], r[q + 2], r[q + 3]]
        if (!onMap(model, x0, y0) || !onMap(model, x1, y1)) continue
        ribbon(A, AC, isMajor ? major : minor, model, x0, y0, x1, y1, w, 0.55)
        if (isMajor) ribbon(F, FC, tmp, model, x0, y0, x1, y1, 1.8, 0.75)
      }
    })
    const mk = (p: number[], col: number[]) => {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
      g.computeVertexNormals()
      return g
    }
    return { asphalt: mk(A, AC), stripes: mk(F, FC) }
  }, [model, night, congestion])
  useEffect(() => () => (asphalt.dispose(), stripes.dispose()), [asphalt, stripes])
  return (
    <group>
      <mesh geometry={asphalt} receiveShadow>
        <meshStandardMaterial vertexColors roughness={0.92} metalness={0} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-2} />
      </mesh>
      {flow && (
        <mesh geometry={stripes}>
          <meshBasicMaterial vertexColors toneMapped={false} transparent opacity={night ? 0.9 : 0.85} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-4} />
        </mesh>
      )}
    </group>
  )
}

function Water({ model, level, night }: { model: CityModel; level: number; night: boolean }) {
  const ref = useRef<THREE.Mesh>(null)
  const shown = useRef(level)
  const { mat, time } = useMemo(() => {
    const time = { value: 0 }
    const mat = new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.06, metalness: 0.15 })
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos2;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos2 = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vWPos2;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            vec2 p = vWPos2.xz * 0.045;
            float t = uTime;
            vec3 wn = normalize(vec3(
              0.10 * sin(p.x * 3.1 + t * 1.2) + 0.07 * sin(p.y * 5.3 - t * 1.6) + 0.04 * sin((p.x + p.y) * 9.0 + t * 2.3),
              1.0,
              0.10 * cos(p.y * 2.7 + t * 1.0) + 0.07 * cos(p.x * 4.9 + t * 1.4) + 0.04 * cos((p.x - p.y) * 8.0 - t * 2.1)));
            normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            vec3 V = normalize(cameraPosition - vWPos2);
            float fres = pow(1.0 - max(V.y, 0.0), 4.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.70, 0.79, 0.88), fres * 0.55);
          }`,
        )
    }
    return { mat, time }
  }, [])
  useEffect(() => () => mat.dispose(), [mat])
  useEffect(() => {
    mat.color.set(night ? '#0c1d38' : '#24679f')
    mat.opacity = night ? 0.88 : 0.82
  }, [mat, night])
  useFrame(({ clock }) => {
    time.value = clock.elapsedTime
    if (!ref.current) return
    shown.current = THREE.MathUtils.lerp(shown.current, level, 0.12)
    ref.current.position.y = shown.current + 0.15 + Math.sin(clock.elapsedTime * 1.3) * 0.05
  })
  const th = model.terrain.half
  return (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} position={[0, level + 0.15, 0]} receiveShadow material={mat}>
      <planeGeometry args={[th * 2, th * 2]} />
    </mesh>
  )
}

/* ── Facilities and substations ───────────────────────────────────────────── */

function Facilities({ model, night }: { model: CityModel; night: boolean }) {
  const list = useMemo(
    () => model.facilities.filter((f) => onMap(model, f[2], f[3]) && Math.abs(f[2]) < model.half * 1.15 && Math.abs(f[3]) < model.half * 1.15),
    [model],
  )
  return (
    <group>
      {list.map((f, i) => (
        <mesh key={i} position={[f[2], f[4] + 13, -f[3]]}>
          <cylinderGeometry args={[0.8, 0.8, 26, 6]} />
          <meshBasicMaterial color={FACILITY[f[0]].color} transparent opacity={night ? 0.55 : 0.8} />
        </mesh>
      ))}
    </group>
  )
}

function Substations({
  model,
  blackout,
  onSubstation,
}: {
  model: CityModel
  blackout: BlackoutResult | null
  onSubstation?: (i: number) => void
}) {
  const failed = new Set(blackout?.failed ?? [])
  const cascaded = new Set(blackout?.cascaded ?? [])
  return (
    <group>
      {model.substations.map((s, i) => {
        if (!onMap(model, s[1], s[2])) return null
        const g = groundAt(model.terrain, s[1], s[2])
        const down = failed.has(i)
        const color = cascaded.has(i) ? '#f97316' : down ? '#ef4444' : '#22c55e'
        return (
          <group key={i} position={[s[1], g, -s[2]]}>
            <Pulse color={color} active={down} />
            <mesh position={[0, 18, 0]} onClick={(e) => (e.stopPropagation(), onSubstation?.(i))}>
              <octahedronGeometry args={[9, 0]} />
              <meshBasicMaterial color={color} />
            </mesh>
          </group>
        )
      })}
    </group>
  )
}

function Pulse({ color, active }: { color: string; active: boolean }) {
  const ref = useRef<THREE.Mesh>(null)
  useFrame(({ clock }) => {
    if (!ref.current) return
    const k = (clock.elapsedTime * (active ? 0.9 : 0.35)) % 1
    ref.current.scale.setScalar(10 + k * (active ? 140 : 40))
    ;(ref.current.material as THREE.MeshBasicMaterial).opacity = (1 - k) * (active ? 0.55 : 0.25)
  })
  return (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} position={[0, 1.5, 0]}>
      <ringGeometry args={[0.85, 1, 48]} />
      <meshBasicMaterial color={color} transparent depthWrite={false} side={THREE.DoubleSide} />
    </mesh>
  )
}

function HazardZone({ model, hazard, kind }: { model: CityModel; hazard: HazardResult; kind: HazardKind }) {
  const dome = useRef<THREE.Mesh>(null)
  const ring = useRef<THREE.Mesh>(null)
  const color = HAZARD[kind].color
  const g = groundAt(model.terrain, hazard.at[0], hazard.at[1])
  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    if (dome.current) {
      const s = 1 + Math.sin(t * 1.6) * 0.03
      dome.current.scale.set(hazard.radius * s, hazard.radius * (kind === 'chemical' ? 0.32 : 0.5) * s, hazard.radius * s)
    }
    if (ring.current) {
      const k = (t * 0.6) % 1
      ring.current.scale.setScalar(hazard.radius * (0.15 + k * 0.85))
      ;(ring.current.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.6
    }
  })
  return (
    <group position={[hazard.at[0], g, -hazard.at[1]]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 1.2, 0]}>
        <circleGeometry args={[hazard.radius, 96]} />
        <meshBasicMaterial color={color} transparent opacity={0.16} depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 1.4, 0]}>
        <ringGeometry args={[hazard.radius - 5, hazard.radius, 128]} />
        <meshBasicMaterial color={color} transparent opacity={0.9} depthWrite={false} />
      </mesh>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 1.6, 0]}>
        <ringGeometry args={[0.96, 1, 96]} />
        <meshBasicMaterial color={color} transparent depthWrite={false} />
      </mesh>
      <mesh ref={dome}>
        <sphereGeometry args={[1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2]} />
        <meshStandardMaterial color={color} transparent opacity={0.13} depthWrite={false} side={THREE.DoubleSide} roughness={1} />
      </mesh>
      <mesh position={[0, 30, 0]}>
        <coneGeometry args={[9, 22, 4]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  )
}

/* ── Labels: projected every frame, drawn as DOM ──────────────────────────── */

function Projector({ anchors, els }: { anchors: Anchor[]; els: MutableRefObject<Map<string, HTMLElement>> }) {
  const v = useMemo(() => new THREE.Vector3(), [])
  useFrame(({ camera, size }) => {
    for (const a of anchors) {
      const el = els.current.get(a.id)
      if (!el) continue
      v.set(a.x, a.y, a.z).project(camera)
      const off = v.z > 1 || v.x < -0.98 || v.x > 0.98 || v.y < -0.96 || v.y > 1
      el.style.display = off ? 'none' : ''
      if (!off) el.style.transform = `translate(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px) translate(-50%, -100%)`
    }
  })
  return null
}

function Labels({
  anchors,
  els,
  props,
  blackout,
}: {
  anchors: Anchor[]
  els: MutableRefObject<Map<string, HTMLElement>>
  props: SceneProps
  blackout: BlackoutResult | null
}) {
  const [open, setOpen] = useState<string | null>(null)
  const { model, hazard, hazardKind, onSubstation } = props
  const failed = new Set(blackout?.failed ?? [])
  const cascaded = new Set(blackout?.cascaded ?? [])
  const reg = (id: string) => (el: HTMLElement | null) => {
    if (el) els.current.set(id, el)
    else els.current.delete(id)
  }
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {anchors.map((a) => {
        const common = { ref: reg(a.id), className: 'absolute top-0 left-0 will-change-transform', style: { display: 'none' } as React.CSSProperties }
        if (a.kind === 'facility') {
          const f = model.facilities[a.idx]
          const meta = FACILITY[f[0]]
          const isOpen = open === a.id
          return (
            <div key={a.id} {...common}>
              <button
                onClick={() => setOpen(isOpen ? null : a.id)}
                className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/70 py-[1px] pr-1.5 pl-[3px] text-[10.5px] font-[560] whitespace-nowrap text-white shadow-[0_2px_8px_rgba(0,0,0,.25)]"
                style={{ background: meta.color }}
                title={`${meta.label}: ${f[1]}`}
              >
                <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white/25 text-[9.5px] leading-none">{meta.glyph}</span>
                {isOpen ? f[1] : null}
              </button>
            </div>
          )
        }
        if (a.kind === 'substation') {
          const sb = model.substations[a.idx]
          const down = failed.has(a.idx)
          const color = cascaded.has(a.idx) ? '#f97316' : down ? '#ef4444' : '#22c55e'
          return (
            <div key={a.id} {...common}>
              <button
                onClick={() => onSubstation?.(a.idx)}
                className="pointer-events-auto rounded-full px-2 py-[1px] text-[10.5px] font-[560] whitespace-nowrap text-white shadow-[0_2px_8px_rgba(0,0,0,.4)]"
                style={{ background: color }}
              >
                ⚡ {sb[0] || `Substation ${a.idx + 1}`}
                {cascaded.has(a.idx) ? ' · overloaded' : down ? ' · down' : ''}
              </button>
            </div>
          )
        }
        if (a.kind === 'incident')
          return (
            <div key={a.id} {...common}>
              <div
                className="rounded-full px-2.5 py-[2px] text-[10.5px] font-[600] whitespace-nowrap text-white shadow-[0_2px_10px_rgba(0,0,0,.35)]"
                style={{ background: a.color }}
              >
                ⚠ {a.text}
              </div>
            </div>
          )
        return hazard ? (
          <div key={a.id} {...common}>
            <div
              className="rounded-full px-2 py-[1px] text-[10.5px] font-[600] whitespace-nowrap text-white shadow-[0_2px_8px_rgba(0,0,0,.3)]"
              style={{ background: HAZARD[hazardKind].color }}
            >
              {HAZARD[hazardKind].label} · {Math.round(hazard.radius)} m zone
            </div>
          </div>
        ) : null
      })}
    </div>
  )
}

/* ── Hover card (outside the canvas, so hovering never re-renders the scene) ─ */

function Tooltip({ model, props, register }: { model: CityModel; props: SceneProps; register: (f: (t: Tip) => void) => void }) {
  const [tip, setTip] = useState<Tip>(null)
  useEffect(() => register(setTip), [register])
  if (!tip) return null
  const b = model.buildings[tip.bi]
  if (!b) return null
  const depth = props.mode === 'flood' ? props.waterLevel - b[9] : 0
  const sub = model.substations[b[10]]
  const dark = props.mode === 'blackout' && props.blackout?.dark[tip.bi]
  const inZone = props.mode === 'hazard' && props.hazard?.inside[tip.bi]
  return (
    <div
      className="pointer-events-none absolute z-30 w-[220px] rounded-xl bg-panel/95 px-3 py-2 text-[12px] shadow-[0_8px_30px_rgba(0,0,0,.18)] ring-1 ring-line backdrop-blur"
      style={{ left: Math.min(tip.x + 14, 9999), top: tip.y + 14 }}
    >
      <div className="truncate text-[12.5px] font-[560]">{b[3] || KIND_LABEL[b[0]] || 'Building'}</div>
      <div className="text-ink-3">
        {KIND_LABEL[b[0]] ?? 'Building'} · {b[1].toFixed(0)} m{b[8] ? '' : ' (est.)'} · {b[4]} floors
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-2 text-ink-2">
        <span>~{b[2].toLocaleString()} people</span>
        <span>Ground {b[9].toFixed(1)} m</span>
        <span>{b[5].toLocaleString()} m² footprint</span>
        {sub && <span className="truncate">⚡ {sub[0] || `Sub ${b[10] + 1}`}</span>}
      </div>
      {depth > 0.05 && <div className="mt-1 font-[560] text-[#1e4fd6]">Underwater: {depth.toFixed(1)} m at the door</div>}
      {dark && <div className="mt-1 font-[560] text-bad">No power</div>}
      {inZone && <div className="mt-1 font-[560] text-bad">Inside the evacuation zone</div>}
    </div>
  )
}

/* ── Aircraft hover card ──────────────────────────────────────────────────── */

function PlaneTip({ register }: { register: (f: (t: { p: Plane; x: number; y: number } | null) => void) => void }) {
  const [t, setT] = useState<{ p: Plane; x: number; y: number } | null>(null)
  useEffect(() => register(setT), [register])
  if (!t) return null
  return (
    <div className="pointer-events-none absolute z-30 rounded-xl bg-panel/95 px-3 py-2 text-[12px] shadow-[0_8px_30px_rgba(0,0,0,.18)] ring-1 ring-line" style={{ left: t.x + 14, top: t.y + 14 }}>
      <div className="font-[600]">✈ {t.p.callsign}</div>
      <div className="text-ink-2 tnum">
        {Math.round(t.p.alt_m * 3.281).toLocaleString()} ft · {Math.round(t.p.speed_ms * 1.944)} kt · {Math.round(t.p.heading)}°
      </div>
    </div>
  )
}

/* ── Generic live hover card (sensors, bike docks) ────────────────────────── */

function InfoTip({ register }: { register: (f: (t: Info) => void) => void }) {
  const [t, setT] = useState<Info>(null)
  useEffect(() => register(setT), [register])
  if (!t) return null
  return (
    <div className="pointer-events-none absolute z-30 max-w-[260px] rounded-xl bg-panel/95 px-3 py-2 text-[12px] shadow-[0_8px_30px_rgba(0,0,0,.18)] ring-1 ring-line" style={{ left: t.x + 14, top: t.y + 14 }}>
      <div className="truncate font-[600]">{t.lines[0]}</div>
      {t.lines.slice(1).map((l) => (
        <div key={l} className="text-ink-2 tnum">
          {l}
        </div>
      ))}
    </div>
  )
}

export { speedColor }
