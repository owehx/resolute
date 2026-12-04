import type { Topology } from 'topojson-specification'

let topo: Promise<Topology> | null = null

/** Natural Earth 1:110m countries, fetched once per visit. */
export function loadTopo(): Promise<Topology> {
  topo ??= fetch('/countries-110m.json').then((r) => r.json())
  return topo
}
