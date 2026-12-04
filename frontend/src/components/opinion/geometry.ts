/**
 * The fifty states (plus DC and territories in the file) as extrudable shapes.
 *
 * Projection: d3 geoAlbersUsa (Alaska and Hawaii as insets). Each state is traced
 * through geoPath into rings (so clipping and insets are handled by d3), decimated,
 * grouped into polygons-with-holes by winding, and turned into THREE.Shapes in a
 * plane centred on the map. Built once per visit and shared by every mount.
 */
import { geoAlbersUsa, geoPath } from 'd3-geo'
import * as THREE from 'three'
import { feature } from 'topojson-client'
import type { Topology } from 'topojson-specification'
import { FIPS_TO_ABBR, STATE_NAMES } from '../../lib/api'

export type StateGeo = {
  abbr: string
  name: string
  geometry: THREE.ExtrudeGeometry
  /** centre of the largest polygon, in world x/z */
  anchor: [number, number]
}

/** Scene units per projected pixel (the projection spans ~960 × 600 px → ~17 × 10 units). */
const S = 0.018
const MIN_STEP = 0.8 // px between kept points (then RDP-simplified)
const MIN_AREA = 9 // px² — smaller islets (Aleutian slivers) are dropped

type Ring = [number, number][]

function area(r: Ring) {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1])
  return a / 2
}

function inside([x, y]: [number, number], r: Ring) {
  let c = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]
    const [xj, yj] = r[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

/** Ramer–Douglas–Peucker: smooth coastlines without losing a state's silhouette. */
function simplify(r: Ring, eps: number): Ring {
  if (r.length < 4) return r
  const keep = new Uint8Array(r.length)
  keep[0] = keep[r.length - 1] = 1
  const stack: [number, number][] = [[0, r.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const [ax, ay] = r[a]
    const [bx, by] = r[b]
    const dx = bx - ax
    const dy = by - ay
    const len = Math.hypot(dx, dy) || 1e-9
    let worst = -1
    let far = 0
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * r[i][0] - dx * r[i][1] + bx * ay - by * ax) / len
      if (d > far) {
        far = d
        worst = i
      }
    }
    if (far > eps && worst > 0) {
      keep[worst] = 1
      stack.push([a, worst], [worst, b])
    }
  }
  return r.filter((_, i) => keep[i])
}

function decimate(r: Ring): Ring {
  const out: Ring = []
  for (const p of r) {
    const last = out[out.length - 1]
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= MIN_STEP) out.push(p)
  }
  // a closing point equal to the first adds nothing
  if (out.length > 2) {
    const [a, b] = [out[0], out[out.length - 1]]
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < MIN_STEP) out.pop()
  }
  return out
}

/** Every ring geoPath draws for one feature, in projected pixels. */
function rings(f: any, projection: ReturnType<typeof geoAlbersUsa>): Ring[] {
  const out: Ring[] = []
  let cur: Ring | null = null
  const ctx = {
    moveTo(x: number, y: number) {
      cur = [[x, y]]
      out.push(cur)
    },
    lineTo(x: number, y: number) {
      cur?.push([x, y])
    },
    closePath() {
      cur = null
    },
    arc() {},
  }
  geoPath(projection, ctx as any)(f)
  return out
}

let built: Promise<StateGeo[]> | null = null

export function loadStates(): Promise<StateGeo[]> {
  built ??= fetch('/states-10m.json')
    .then((r) => r.json())
    .then((topo: Topology) => build(topo))
    .catch((err) => {
      built = null
      throw err
    })
  return built
}

function build(topo: Topology): StateGeo[] {
  const projection = geoAlbersUsa()
  const fc = feature(topo, topo.objects.states as any) as any
  const traced: { abbr: string; name: string; rings: Ring[] }[] = []
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const f of fc.features) {
    const fips = String(f.id).padStart(2, '0')
    const abbr = FIPS_TO_ABBR[fips]
    if (!abbr) continue
    let rs = rings(f, projection)
      .map((r) => simplify(decimate(r), 0.55))
      .filter((r) => r.length >= 3 && Math.abs(area(r)) >= MIN_AREA)
    if (!rs.length) continue
    // Islets under 2% of the state's main body (Aleutians, Keys) only add noise at this scale.
    const main = Math.max(...rs.map((r) => Math.abs(area(r))))
    rs = rs.filter((r) => Math.abs(area(r)) >= Math.min(0.02 * main, 60))
    for (const r of rs)
      for (const [x, y] of r) {
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
      }
    traced.push({ abbr, name: STATE_NAMES[abbr] ?? f.properties?.name ?? abbr, rings: rs })
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const toShape = (r: Ring) => r.map(([x, y]) => new THREE.Vector2((x - cx) * S, -(y - cy) * S))

  return traced.map(({ abbr, name, rings: rs }) => {
    // The biggest ring sets the winding of exteriors; the opposite winding is a hole.
    const sign = Math.sign(area(rs.reduce((a, b) => (Math.abs(area(b)) > Math.abs(area(a)) ? b : a))))
    const exteriors = rs.filter((r) => Math.sign(area(r)) === sign)
    const holes = rs.filter((r) => Math.sign(area(r)) !== sign)
    const shapes = exteriors.map((ext) => {
      const shape = new THREE.Shape(toShape(ext))
      for (const h of holes) if (inside(h[0], ext)) shape.holes.push(new THREE.Path(toShape(h)))
      return shape
    })
    const geometry = new THREE.ExtrudeGeometry(shapes, {
      depth: 1,
      steps: 1,
      curveSegments: 1,
      bevelEnabled: true,
      bevelThickness: 0.012,
      bevelSize: 0.006,
      bevelOffset: -0.006, // keep the silhouette on the true border: neighbours never overlap
      bevelSegments: 2,
    })
    // Extrude runs along +z of the shape plane; the mesh is rotated so +z becomes "up".
    geometry.computeVertexNormals()
    const big = exteriors.reduce((a, b) => (Math.abs(area(b)) > Math.abs(area(a)) ? b : a))
    let ax = 0
    let ay = 0
    for (const [x, y] of big) {
      ax += x
      ay += y
    }
    ax /= big.length
    ay /= big.length
    return { abbr, name, geometry, anchor: [(ax - cx) * S, (ay - cy) * S] as [number, number] }
  })
}
