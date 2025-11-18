export interface Node {
  id: string;
  idx: number;
  x?: number;
  y?: number;
  fx?: number;
  fy?: number;
}

export interface Edge {
  id: string;
  source: number;
  target: number;
  weight?: number;
}

export type Algorithm = 'random' | 'flooding' | 'experience' | 'fixed' | 'adaptive';
export type TransferMode = 'virtual' | 'datagram';

export interface RoutingTableEntry {
  nextHop: string;
  hops: number;
}

export type RoutingTables = Record<string, Record<string, RoutingTableEntry>>;

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export function shuffle<T>(arr: T[]): T[] {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function buildNeighbors(n: number, edges: Edge[]): number[][] {
  const neighbors: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges) {
    if (e.source < 0 || e.target < 0 || e.source >= n || e.target >= n) continue;
    if (!neighbors[e.source].includes(e.target)) neighbors[e.source].push(e.target);
    if (!neighbors[e.target].includes(e.source)) neighbors[e.target].push(e.source);
  }
  return neighbors.map((list) => list.slice());
}

export function randomPath(start: number, goal: number, neighbors: number[][]): number[] | null {
  if (start === goal) return [start];
  const queue: number[][] = [[start]];
  const visited = new Set<number>([start]);
  while (queue.length) {
    const path = queue.shift()!;
    const last = path[path.length - 1];
    const order = shuffle(neighbors[last]);
    for (const nb of order) {
      if (path.includes(nb)) continue;
      const nextPath = [...path, nb];
      if (nb === goal) return nextPath;
      if (!visited.has(nb)) {
        visited.add(nb);
        queue.push(nextPath);
      }
    }
  }
  return null;
}

export interface FloodEvent {
  from: number;
  to: number;
  step: number;
  cloneId: string;
}

export interface FloodResult {
  path: number[] | null;
  events: FloodEvent[];
  steps: number;
}

export function floodSearch(start: number, goal: number, neighbors: number[][], maxSteps?: number): FloodResult {
  if (start === goal) return { path: [start], events: [], steps: 0 };
  const limit = maxSteps ?? Math.max(20, neighbors.length * 4);
  let step = 0;
  let queue: { node: number; path: number[]; cloneId: string }[] = [
    { node: start, path: [start], cloneId: 'c0' }
  ];
  const events: FloodEvent[] = [];
  let found: number[] | null = null;
  while (queue.length && step < limit && !found) {
    const level = queue;
    const next: typeof queue = [];
    for (const entry of level) {
      const order = shuffle(neighbors[entry.node]);
      for (const nb of order) {
        if (entry.path.length > 1 && nb === entry.path[entry.path.length - 2]) continue;
        if (entry.path.includes(nb)) continue;
        const cloneId = `${entry.cloneId}-${nb}`;
        events.push({ from: entry.node, to: nb, step, cloneId });
        if (!found && nb === goal) {
          found = [...entry.path, nb];
        }
        next.push({ node: nb, path: [...entry.path, nb], cloneId });
      }
    }
    queue = next;
    step++;
  }
  return { path: found, events, steps: step };
}

export function shrinkSegment(x1: number, y1: number, x2: number, y2: number, r1 = 18, r2 = 18) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = dx / len;
  const ny = dy / len;
  return { x1: x1 + nx * r1, y1: y1 + ny * r1, x2: x2 - nx * r2, y2: y2 - ny * r2 };
}

export function findNearestNode(nodes: Node[], x: number, y: number, radius = 28): Node | null {
  let best: Node | null = null;
  let bestDistance = Infinity;
  for (const node of nodes) {
    const dx = (node.x ?? 0) - x;
    const dy = (node.y ?? 0) - y;
    const d = Math.hypot(dx, dy);
    if (d < radius && d < bestDistance) {
      best = node;
      bestDistance = d;
    }
  }
  return best;
}

export function distPointToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const c1 = vx * wx + vy * wy;
  const c2 = vx * vx + vy * vy;
  let t = c2 > 0 ? c1 / c2 : 0;
  t = clamp(t, 0, 1);
  const projx = x1 + t * vx;
  const projy = y1 + t * vy;
  return Math.hypot(px - projx, py - projy);
}

export function cloneTables(tables: RoutingTables): RoutingTables {
  const copy: RoutingTables = {};
  for (const [nodeId, dests] of Object.entries(tables)) {
    copy[nodeId] = {};
    for (const [destId, entry] of Object.entries(dests)) {
      copy[nodeId][destId] = { ...entry };
    }
  }
  return copy;
}

export interface TableChange {
  nodeId: string;
  destId: string;
  entry: RoutingTableEntry;
}

export function applyTableChanges(base: RoutingTables, changes: TableChange[]): RoutingTables {
  const next: RoutingTables = { ...base };
  for (const change of changes) {
    const { nodeId, destId, entry } = change;
    const table = { ...(next[nodeId] || {}) };
    table[destId] = { ...entry };
    next[nodeId] = table;
  }
  return next;
}

export function edgesToIncMatrix(
  n: number,
  edges: Pick<Edge, 'source' | 'target' | 'weight'>[]
): number[][] {
  const m = edges.length;
  const matrix = Array.from({ length: n }, () => Array(m).fill(0));
  for (let j = 0; j < m; j++) {
    const edge = edges[j];
    if (!edge) continue;
    const a = Math.min(edge.source, edge.target);
    const b = Math.max(edge.source, edge.target);
    if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
    const w = Math.max(0, Number.isFinite(edge.weight ?? 1) ? Number(edge.weight ?? 1) : 1);
    matrix[a][j] = -w;
    matrix[b][j] = w;
  }
  return matrix;
}

export function parseIncMatrix(matrix: number[][]): { edges: Edge[]; errors: string[] } {
  const n = matrix.length;
  const m = matrix[0]?.length ?? 0;
  const edges: Edge[] = [];
  const errors: string[] = [];

  for (let j = 0; j < m; j++) {
    let src = -1;
    let dst = -1;
    let neg = 0;
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const val = Number(matrix[i]?.[j]) || 0;
      if (val < 0) {
        if (src !== -1) {
          src = -2;
          break;
        }
        src = i;
        neg = -val;
      } else if (val > 0) {
        if (dst !== -1) {
          dst = -2;
          break;
        }
        dst = i;
        pos = val;
      }
    }

    if (src < 0 || dst < 0) {
      errors.push(
        `Столбец ${j + 1}: требуется ровно один отрицательный и один положительный элемент.`
      );
      continue;
    }
    if (src === -2 || dst === -2) {
      errors.push(`Столбец ${j + 1}: допускается только одно значение каждого знака.`);
      continue;
    }
    const a = Math.min(src, dst);
    const b = Math.max(src, dst);
    if (a === b) {
      errors.push(`Столбец ${j + 1}: петли не поддерживаются в данной модели.`);
      continue;
    }
    const weight = Math.max(neg, pos);
    if (weight < 0) {
      errors.push(`Столбец ${j + 1}: вес ребра не может быть отрицательным.`);
      continue;
    }
    const key = edgeKey(a, b);
    const duplicate = edges.find((edge) => edgeKey(edge.source, edge.target) === key);
    if (duplicate) {
      const prevRaw = Number(duplicate.weight);
      const prevWeight = Number.isFinite(prevRaw) ? Math.max(0, prevRaw) : null;
      const nextWeight = Math.max(0, weight);
      duplicate.weight = prevWeight == null ? nextWeight : Math.min(prevWeight, nextWeight);
      continue;
    }
    edges.push({ id: uid('e'), source: a, target: b, weight });
  }

  return { edges, errors };
}

export function dijkstraShortestPath(
  n: number,
  edges: Edge[],
  start: number,
  goal: number,
  overrides?: Map<string, number>
): { path: number[] | null; distance: number } {
  if (start < 0 || goal < 0 || start >= n || goal >= n || n === 0) {
    return { path: null, distance: Number.POSITIVE_INFINITY };
  }
  if (start === goal) {
    return { path: [start], distance: 0 };
  }

  const INF = Number.POSITIVE_INFINITY;
  const dist = Array(n).fill(INF);
  const prev = Array(n).fill(-1);
  const used = Array(n).fill(false);
  const adj: { to: number; weight: number }[][] = Array.from({ length: n }, () => []);

  for (const edge of edges) {
    if (!edge) continue;
    const a = Math.min(edge.source, edge.target);
    const b = Math.max(edge.source, edge.target);
    if (a < 0 || b < 0 || a >= n || b >= n || a === b) continue;
    const key = edgeKey(a, b);
    const baseWeight = Number.isFinite(edge.weight ?? 1) ? Number(edge.weight ?? 1) : 1;
    const weight = overrides?.get(key) ?? baseWeight;
    const safeWeight = weight >= 0 ? weight : 0;
    adj[a].push({ to: b, weight: safeWeight });
    adj[b].push({ to: a, weight: safeWeight });
  }

  dist[start] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let best = INF;
    for (let i = 0; i < n; i++) {
      if (!used[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || best === INF) break;
    used[u] = true;
    if (u === goal) break;
    for (const { to, weight } of adj[u]) {
      if (dist[u] + weight < dist[to]) {
        dist[to] = dist[u] + weight;
        prev[to] = u;
      }
    }
  }

  if (dist[goal] === INF) {
    return { path: null, distance: INF };
  }

  const path: number[] = [];
  for (let v = goal; v !== -1; v = prev[v]) {
    path.push(v);
  }
  path.reverse();
  return { path, distance: dist[goal] };
}
