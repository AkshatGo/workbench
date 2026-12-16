import type { BuildMap, MapBox } from "../shared/api.ts";

/** Lays the Build Map out as lanes, left to right, like a system drawing. */

export const BOX_W = 200;
export const BOX_H = 56;
const COL_GAP = 72;
const ROW_GAP = 16;
const TOP = 64;
const LEFT = 40;

const ORDER = ["pages", "api", "data", "ai", "services", "deploy", "modules"] as const;
const TITLES: Record<string, string> = { pages: "Pages", api: "API", data: "Data", ai: "AI", services: "Services", deploy: "Deploy", modules: "Modules" };

export interface PlacedBox {
  box: MapBox;
  x: number;
  y: number;
}
export interface PlacedEdge {
  from: string;
  to: string;
  via: string;
  d: string;
  /** End point, for the arrow head. */
  end: { x: number; y: number; dir: 1 | -1 };
}
export interface Layout {
  width: number;
  height: number;
  lanes: { id: string; title: string; x: number }[];
  boxes: PlacedBox[];
  edges: PlacedEdge[];
}

export function layoutMap(map: BuildMap): Layout {
  const lanes = ORDER.filter((l) => map.boxes.some((b) => b.lane === l)).map((id, i) => ({ id, title: TITLES[id]!, x: LEFT + i * (BOX_W + COL_GAP) }));
  const laneX = new Map(lanes.map((l) => [l.id, l.x]));
  const placed: PlacedBox[] = [];
  const at = new Map<string, PlacedBox>();
  // Order each lane by the average row of its neighbours in earlier lanes (barycentre), so edges cross less.
  const row = new Map<string, number>();
  for (const lane of lanes) {
    const boxes = map.boxes.filter((b) => b.lane === lane.id);
    const score = (id: string, i: number) => {
      const ns = map.edges.flatMap((e) => (e.to === id ? [e.from] : e.from === id ? [e.to] : [])).filter((n) => row.has(n));
      return ns.length ? ns.reduce((a, n) => a + row.get(n)!, 0) / ns.length : 1000 + i;
    };
    const ranked = boxes.map((b, i) => ({ b, s: score(b.id, i), i })).sort((x, y) => x.s - y.s || x.i - y.i).map((x) => x.b);
    boxes.splice(0, boxes.length, ...ranked);
    boxes.forEach((b, i) => row.set(b.id, i));
    boxes.forEach((box, i) => {
      const p = { box, x: laneX.get(lane.id)!, y: TOP + i * (BOX_H + ROW_GAP) };
      placed.push(p);
      at.set(box.id, p);
    });
  }
  const edges: PlacedEdge[] = [];
  for (const e of map.edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) continue;
    const ay = a.y + BOX_H / 2;
    const by = b.y + BOX_H / 2;
    if (b.x > a.x) {
      const x1 = a.x + BOX_W;
      const x2 = b.x - 6;
      const k = (x2 - x1) / 2;
      edges.push({ ...e, d: `M${x1},${ay} C${x1 + k},${ay} ${x2 - k},${by} ${x2},${by}`, end: { x: x2, y: by, dir: 1 } });
    } else if (b.x < a.x) {
      const x1 = a.x;
      const x2 = b.x + BOX_W + 6;
      const k = (x1 - x2) / 2;
      edges.push({ ...e, d: `M${x1},${ay} C${x1 - k},${ay} ${x2 + k},${by} ${x2},${by}`, end: { x: x2, y: by, dir: -1 } });
    } else {
      // Same lane: loop out to the right.
      const x = a.x + BOX_W;
      const out = 36 + Math.abs(by - ay) * 0.15;
      edges.push({ ...e, d: `M${x},${ay} C${x + out},${ay} ${x + out},${by} ${x + 6},${by}`, end: { x: x + 6, y: by, dir: -1 } });
    }
  }
  const rows = Math.max(0, ...lanes.map((l) => map.boxes.filter((b) => b.lane === l.id).length));
  return {
    width: LEFT * 2 + Math.max(1, lanes.length) * (BOX_W + COL_GAP) - COL_GAP + 60,
    height: TOP + rows * (BOX_H + ROW_GAP) + 40,
    lanes,
    boxes: placed,
    edges,
  };
}

/** Boxes whose code a step touches. */
export function touchedBoxes(map: BuildMap, files: string[]): Set<string> {
  const out = new Set<string>();
  for (const b of map.boxes) if (b.file && files.includes(b.file)) out.add(b.id);
  return out;
}

/** Truncate a label to fit a box. */
export function fit(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
