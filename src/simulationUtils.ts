// Simulation logic functions
export function generatePacketSize(base: number): number {
  const variance = base * 0.3;
  return Math.max(64, Math.round(base + (Math.random() - 0.5) * 2 * variance));
}

export function computeDuration(
  from: number,
  to: number,
  positions: { x: number; y: number }[],
  edgeWeights: Map<string, number>
): number {
  const a = positions[from];
  const b = positions[to];
  if (!a || !b) return 1;
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  // Use directed edge weight if present (from->to). Fallback to 1.
  const key = `${from}-${to}`;
  const weight = edgeWeights.get(key) ?? 1;
  return Math.max(0.45, (distance / 160) * Math.max(0.2, weight));
}

export function routeWithExperience(
  start: number,
  goal: number,
  neighbors: number[][],
  nodes: Node[],
  tables: RoutingTables
): number[] | null {
  if (start === goal) return [start];
  const idToIdx = new Map(nodes.map((n) => [n.id, n.idx]));
  const destId = nodes[goal]?.id;
  if (!destId) return null;
  const visited = new Set<number>([start]);
  const path = [start];
  let current = start;
  const limit = Math.max(10, nodes.length * nodes.length);
  for (let steps = 0; steps < limit; steps++) {
    const nodeId = nodes[current]?.id;
    if (!nodeId) return null;
    const entry = tables[nodeId]?.[destId];
    let next: number | null = null;
    if (entry) {
      const idx = idToIdx.get(entry.nextHop);
      if (idx != null && neighbors[current].includes(idx)) {
        next = idx;
      }
    }
    if (next == null) {
      const options = neighbors[current];
      if (!options.length) return null;
      const candidates = options.filter(
        (nb) => !visited.has(nb) || nb === goal
      );
      const use = candidates.length ? candidates : options;
      next = use[Math.floor(Math.random() * use.length)];
    }
    if (next == null) return null;
    path.push(next);
    if (next === goal) return path;
    if (visited.has(next)) {
      return null;
    }
    visited.add(next);
    current = next;
  }
  return null;
}

export function tableChangesFromPath(
  path: number[],
  nodes: Node[],
  tables: RoutingTables
): TableChange[] {
  if (path.length < 2) return [];
  const destIdx = path[path.length - 1];
  const destId = nodes[destIdx]?.id;
  if (!destId) return [];
  const changes: TableChange[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const nodeIdx = path[i];
    const nextIdx = path[i + 1];
    const node = nodes[nodeIdx];
    const next = nodes[nextIdx];
    if (!node || !next) continue;
    const hops = path.length - i - 1;
    const existing = tables[node.id]?.[destId];
    if (!existing || existing.hops > hops || existing.nextHop !== next.id) {
      if (!tables[node.id]) tables[node.id] = {};
      tables[node.id][destId] = { nextHop: next.id, hops };
      changes.push({
        nodeId: node.id,
        destId,
        entry: { nextHop: next.id, hops },
      });
    }
  }
  return changes;
}
// simulationUtils.ts
import { Node, Edge, Algorithm, TransferMode, RoutingTables, TableChange } from "./graph";

export interface SimEvent {
  id: string;
  packet: number;
  from: number;
  to: number;
  startTime: number;
  duration: number;
  color: string;
  type: "actual" | "clone";
  cloneId?: string;
  edgeKey: string;
}

export interface ActiveEvent extends SimEvent {
  progress: number;
}

export interface PacketLogEntry {
  packet: number;
  algorithm: Algorithm;
  method: TransferMode;
  source: string;
  destination: string;
  size: number;
  route: string[];
  status: "delivered" | "dropped";
  startTime: number;
  endTime: number;
  notes?: string;
}

export interface TableUpdateEvent {
  time: number;
  changes: TableChange[];
}

export interface SimulationPlan {
  events: SimEvent[];
  logs: PacketLogEntry[];
  tableUpdates: TableUpdateEvent[];
  totalTime: number;
  tablesAfter: RoutingTables;
}

// Utility functions for simulation logic can be added here
