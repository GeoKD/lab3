import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  forceSimulation,
  forceManyBody,
  forceCenter,
  forceLink,
  forceCollide,
} from "d3-force";
import {
  Node,
  Edge,
  uid,
  clamp,
  shrinkSegment,
  buildNeighbors,
  randomPath,
  floodSearch,
  Algorithm,
  TransferMode,
  RoutingTables,
  TableChange,
  cloneTables,
  applyTableChanges,
  findNearestNode,
  distPointToSeg,
  edgeKey,
  edgesToIncMatrix,
  parseIncMatrix,
  dijkstraShortestPath,
} from "./graph";
import MenuItem from "./components/MenuItem";

const PACKET_COLORS = [
  "#22d3ee",
  "#f97316",
  "#a855f7",
  "#34d399",
  "#facc15",
  "#ef4444",
];
const SIM_SPEED = 160;
const CLONE_STEP_DURATION = 0.9;
const DATAGRAM_SPACING = 1.2;
const VIRTUAL_SPACING = 0.4;

const DEFAULT_NODE_COUNT = 5;
const DEFAULT_CONNECTIONS: {
  source: number;
  target: number;
  weight: number;
}[] = [
  { source: 0, target: 1, weight: 1 },
  { source: 1, target: 2, weight: 1 },
  { source: 2, target: 3, weight: 1 },
  { source: 3, target: 4, weight: 1 },
  { source: 0, target: 4, weight: 1 },
];

interface SimEvent {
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

interface ActiveEvent extends SimEvent {
  progress: number;
}

interface PacketLogEntry {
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

interface TableUpdateEvent {
  time: number;
  changes: TableChange[];
}

interface SimulationPlan {
  events: SimEvent[];
  logs: PacketLogEntry[];
  tableUpdates: TableUpdateEvent[];
  totalTime: number;
  tablesAfter: RoutingTables;
}

type SidebarTab =
  | "matrix"
  | "adjacency"
  | "graph"
  | "simulation"
  | "logs"
  | "tables";

const SIDEBAR_TAB_LABELS: Record<SidebarTab, string> = {
  matrix: "Матрица",
  adjacency: "Смежность",
  graph: "Граф",
  simulation: "Маршрутизация",
  logs: "Пакеты",
  tables: "Таблицы",
};

function generatePacketSize(base: number): number {
  const variance = base * 0.3;
  return Math.max(64, Math.round(base + (Math.random() - 0.5) * 2 * variance));
}

function computeDuration(
  from: number,
  to: number,
  positions: { x: number; y: number }[],
  edgeWeights: Map<string, number>
): number {
  const a = positions[from];
  const b = positions[to];
  if (!a || !b) return 1;
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  const weight = edgeWeights.get(edgeKey(from, to)) ?? 1;
  return Math.max(0.45, (distance / SIM_SPEED) * Math.max(0.2, weight));
}

function routeWithExperience(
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

function tableChangesFromPath(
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

export default function RoutingLab() {
  const [nodes, setNodes] = useState<Node[]>(() =>
    Array.from({ length: DEFAULT_NODE_COUNT }, (_, i) => ({
      id: String(i + 1),
      idx: i,
      x: Math.cos((i / Math.max(1, DEFAULT_NODE_COUNT)) * Math.PI * 2) * 200,
      y: Math.sin((i / Math.max(1, DEFAULT_NODE_COUNT)) * Math.PI * 2) * 200,
    }))
  );
  const [edges, setEdges] = useState<Edge[]>(() =>
    DEFAULT_CONNECTIONS.map((conn) => ({
      id: uid("e"),
      source: conn.source,
      target: conn.target,
      weight: conn.weight,
    }))
  );
  const [matrix, setMatrix] = useState<number[][]>(() =>
    edgesToIncMatrix(DEFAULT_NODE_COUNT, DEFAULT_CONNECTIONS)
  );
  const [matrixDirty, setMatrixDirty] = useState<boolean>(false);
  const [matrixErrors, setMatrixErrors] = useState<string[]>([]);

  const [startNode, setStartNode] = useState<number>(0);
  const [goalNode, setGoalNode] = useState<number>(1);
  const [algorithm, setAlgorithm] = useState<Algorithm>("random");
  const [mode, setMode] = useState<TransferMode>("virtual");
  const [packetCount, setPacketCount] = useState<number>(4);
  const [packetSize, setPacketSize] = useState<number>(512);
  const [logs, setLogs] = useState<PacketLogEntry[]>([]);
  const [routingTables, setRoutingTables] = useState<RoutingTables>({});
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("matrix");

  const sidebarTabs = useMemo<SidebarTab[]>(() => {
    const base: SidebarTab[] = [
      "matrix",
      "adjacency",
      "graph",
      "simulation",
      "logs",
    ];
    return algorithm === "experience" ? [...base, "tables"] : base;
  }, [algorithm]);

  useEffect(() => {
    if (!sidebarTabs.includes(sidebarTab)) {
      setSidebarTab(sidebarTabs[0] ?? "matrix");
    }
  }, [sidebarTab, sidebarTabs]);

  const [edgeSource, setEdgeSource] = useState<number>(0);
  const [edgeTarget, setEdgeTarget] = useState<number>(1);
  const [nodeToDelete, setNodeToDelete] = useState<number>(0);
  const [edgeToDelete, setEdgeToDelete] = useState<string>("");

  const [simulation, setSimulation] = useState<SimulationPlan | null>(null);
  const [simRunning, setSimRunning] = useState<boolean>(false);
  const [simTime, setSimTime] = useState<number>(0);
  const [tableTimeline, setTableTimeline] = useState<TableUpdateEvent[]>([]);

  const tableIndexRef = useRef<number>(0);
  const startRef = useRef<number | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const simRef = useRef<any>(null);
  const [tick, setTick] = useState<number>(0);
  const [size, setSize] = useState<{ w: number; h: number }>({
    w: 900,
    h: 600,
  });
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    type: "empty" | "node" | "edge";
    nodeIdx?: number;
    edgeIdx?: number;
    gx?: number;
    gy?: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const matrixFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMatrix((prev) => {
      const rows = nodes.length;
      if (prev.length === rows) return prev;
      const cols = prev[0]?.length ?? 0;
      const next = Array.from({ length: rows }, (_, i) =>
        Array.from({ length: cols }, (_, j) => prev[i]?.[j] ?? 0)
      );
      return next;
    });
  }, [nodes.length]);

  useEffect(() => {
    if (matrixDirty) return;
    setMatrix(edgesToIncMatrix(nodes.length, edges));
    setMatrixErrors([]);
  }, [nodes.length, edges, matrixDirty]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (nodes.length === 0) {
      setStartNode(-1);
      setGoalNode(-1);
      setEdgeSource(0);
      setEdgeTarget(0);
      setNodeToDelete(0);
      return;
    }
    if (startNode < 0 || startNode >= nodes.length) {
      setStartNode(0);
    }
    if (goalNode < 0 || goalNode >= nodes.length || goalNode === startNode) {
      const fallback = nodes.length > 1 ? (startNode === 0 ? 1 : 0) : startNode;
      setGoalNode(fallback);
    }
    setEdgeSource((prev) => (prev >= 0 && prev < nodes.length ? prev : 0));
    setEdgeTarget((prev) => {
      if (prev >= 0 && prev < nodes.length) return prev;
      return nodes.length > 1 ? 1 : 0;
    });
    setNodeToDelete((prev) => (prev >= 0 && prev < nodes.length ? prev : 0));
  }, [nodes.length, startNode, goalNode]);

  useEffect(() => {
    setEdgeToDelete((prev) =>
      prev && edges.some((e) => edgeKey(e.source, e.target) === prev)
        ? prev
        : ""
    );
  }, [edges]);

  useEffect(() => {
    const maxIdx = nodes.length - 1;
    const safeEdges = edges.filter(
      (e) => e.source <= maxIdx && e.target <= maxIdx
    );
    if (safeEdges.length !== edges.length) {
      setEdges(safeEdges);
      return;
    }
    const simNodes = nodes.map((n, i) => ({
      ...n,
      x: n.x ?? Math.cos((i / Math.max(1, nodes.length)) * Math.PI * 2) * 200,
      y: n.y ?? Math.sin((i / Math.max(1, nodes.length)) * Math.PI * 2) * 200,
    }));
    const simLinks = safeEdges.map((e) => ({
      source: String(e.source + 1),
      target: String(e.target + 1),
      weight: e.weight ?? 1,
    }));
    const sim = forceSimulation(simNodes)
      .force("charge", forceManyBody().strength(-240))
      .force("center", forceCenter(0, 0))
      .force("collision", forceCollide().radius(32))
      .force(
        "link",
        (forceLink as any)(simLinks)
          .id((d: any) => d.id)
          .distance(150)
          .strength(0.7)
      );

    sim.on("tick", () => setTick((t) => t + 1));
    simRef.current = { sim, simNodes, simLinks };
    return () => {
      sim.stop();
      simRef.current = null;
    };
  }, [
    JSON.stringify(nodes.map(({ id, idx }) => ({ id, idx }))),
    JSON.stringify(
      edges.map(({ source, target, weight }) => ({ source, target, weight }))
    ),
  ]);

  const dragState = useRef<{ dragging: boolean; nodeId: string | null }>({
    dragging: false,
    nodeId: null,
  });
  const [edgeAddMode, setEdgeAddMode] = useState<{
    sourceIdx: number | null;
  } | null>(null);

  function onNodePointerDown(
    e: React.PointerEvent<SVGCircleElement>,
    id: string
  ) {
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    dragState.current = { dragging: true, nodeId: id };
    if (simRef.current?.sim) simRef.current.sim.alphaTarget(0.3).restart();
  }

  function clientToSvgPoint(
    e: React.PointerEvent<SVGSVGElement> | React.MouseEvent<SVGSVGElement>
  ) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * size.w - size.w / 2;
    const y = ((e.clientY - rect.top) / rect.height) * size.h - size.h / 2;
    return { x, y };
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragState.current.dragging || !simRef.current) return;
    const { simNodes } = simRef.current;
    const pt = clientToSvgPoint(e);
    const node = simNodes.find((n: any) => n.id === dragState.current.nodeId);
    if (node) {
      node.fx = pt.x;
      node.fy = pt.y;
      node.x = pt.x;
      node.y = pt.y;
      setTick((t) => t + 1);
    }
  }

  function clearDrag() {
    if (!simRef.current) return;
    const node = simRef.current.simNodes.find(
      (n: any) => n.id === dragState.current.nodeId
    );
    if (node) {
      node.fx = null;
      node.fy = null;
    }
    dragState.current = { dragging: false, nodeId: null };
    if (simRef.current?.sim) simRef.current.sim.alphaTarget(0);
  }

  function onPointerUp() {
    clearDrag();
  }

  function onNodeClick(idx: number) {
    if (edgeAddMode) {
      if (edgeAddMode.sourceIdx == null) {
        setEdgeAddMode({ sourceIdx: idx });
        return;
      }
      if (edgeAddMode.sourceIdx === idx) {
        setEdgeAddMode(null);
        return;
      }
      const weight = Number(window.prompt("Вес ребра (>= 0):", "1"));
      if (!Number.isFinite(weight) || weight < 0) return;
      handleAddEdge(edgeAddMode.sourceIdx, idx, weight);
      setEdgeAddMode(null);
      return;
    }
  }

  useEffect(() => {
    function onGlobalMouseDown(e: MouseEvent) {
      if (e.button !== 0) return;
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as HTMLElement)
      ) {
        setMenu(null);
      }
    }
    if (menu) window.addEventListener("mousedown", onGlobalMouseDown);
    return () => window.removeEventListener("mousedown", onGlobalMouseDown);
  }, [menu]);

  function onSvgContextMenu(e: React.MouseEvent<SVGSVGElement>) {
    e.preventDefault();
    if (!containerRef.current) return;
    const pt = clientToSvgPoint(e);
    const rect = containerRef.current.getBoundingClientRect();
    const menuWidth = 232;
    const menuHeight = 188;
    let left = e.clientX - rect.left;
    let top = e.clientY - rect.top;
    left = clamp(left, 0, Math.max(0, rect.width - menuWidth));
    top = clamp(top, 0, Math.max(0, rect.height - menuHeight));

    const hitNode = findNearestNode(vis.nodes, pt.x, pt.y, 34);
    if (hitNode) {
      setMenu({ x: left, y: top, type: "node", nodeIdx: hitNode.idx });
      return;
    }

    let bestEdge = { idx: -1, dist: Infinity };
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const a = vis.nodes[edge.source];
      const b = vis.nodes[edge.target];
      if (!a || !b) continue;
      const { x1, y1, x2, y2 } = shrinkSegment(a.x, a.y, b.x, b.y, 28, 28);
      const d = distPointToSeg(pt.x, pt.y, x1, y1, x2, y2);
      if (d < bestEdge.dist) bestEdge = { idx: i, dist: d };
    }
    if (bestEdge.idx !== -1 && bestEdge.dist < 16) {
      setMenu({ x: left, y: top, type: "edge", edgeIdx: bestEdge.idx });
      return;
    }

    setMenu({ x: left, y: top, type: "empty", gx: pt.x, gy: pt.y });
  }

  const vis = useMemo(() => {
    if (!simRef.current) {
      return {
        nodes: nodes.map((n) => ({
          id: n.id,
          idx: n.idx,
          x: n.x ?? 0,
          y: n.y ?? 0,
        })),
        edges: edges.map((e) => ({ ...e })),
      };
    }
    const { simNodes } = simRef.current;
    const map = new Map<string, any>(simNodes.map((n: any) => [n.id, n]));
    const vnodes = nodes.map((n) => ({
      id: n.id,
      idx: n.idx,
      x: map.get(n.id)?.x ?? 0,
      y: map.get(n.id)?.y ?? 0,
    }));
    const vedges = edges.map((e) => ({ ...e }));
    return { nodes: vnodes, edges: vedges };
  }, [tick, nodes, edges]);

  const neighbors = useMemo(
    () => buildNeighbors(nodes.length, edges),
    [nodes.length, edges]
  );

  useEffect(() => {
    if (!simRunning || !simulation) return;
    startRef.current = null;
    const rafHandle = { id: 0 };
    const tickFrame = (ts: number) => {
      if (startRef.current == null) startRef.current = ts;
      const elapsed = (ts - startRef.current) / 1000;
      setSimTime(elapsed);
      if (elapsed >= simulation.totalTime + 0.5) {
        setSimRunning(false);
        return;
      }
      rafHandle.id = requestAnimationFrame(tickFrame);
    };
    rafHandle.id = requestAnimationFrame(tickFrame);
    return () => cancelAnimationFrame(rafHandle.id);
  }, [simRunning, simulation]);

  useEffect(() => {
    if (!simRunning || !simulation) return;
    let idx = tableIndexRef.current;
    while (idx < tableTimeline.length && simTime >= tableTimeline[idx].time) {
      const update = tableTimeline[idx];
      if (update.changes.length) {
        setRoutingTables((prev) => applyTableChanges(prev, update.changes));
      }
      idx += 1;
    }
    tableIndexRef.current = idx;
  }, [simTime, simRunning, tableTimeline, simulation]);

  useEffect(() => {
    if (!simRunning && simulation) {
      setRoutingTables(simulation.tablesAfter);
      setTableTimeline([]);
      tableIndexRef.current = 0;
    }
  }, [simRunning, simulation]);

  const activeEvents: ActiveEvent[] = useMemo(() => {
    if (!simulation) return [];
    return simulation.events
      .filter(
        (evt) =>
          simTime >= evt.startTime && simTime <= evt.startTime + evt.duration
      )
      .map((evt) => ({
        ...evt,
        progress: clamp((simTime - evt.startTime) / evt.duration, 0, 1),
      }));
  }, [simulation, simTime]);

  const activeEdgeColors = useMemo(() => {
    const map = new Map<string, string>();
    for (const evt of activeEvents) {
      map.set(evt.edgeKey, evt.color);
    }
    return map;
  }, [activeEvents]);

  const activeNodes = useMemo(() => {
    const set = new Set<number>();
    for (const evt of activeEvents) {
      set.add(evt.from);
      set.add(evt.to);
    }
    return set;
  }, [activeEvents]);

  function resetSimulation(clearLogs = false) {
    setSimRunning(false);
    setSimTime(0);
    setSimulation(null);
    setTableTimeline([]);
    tableIndexRef.current = 0;
    if (clearLogs) setLogs([]);
  }

  function resetMatrixFromGraph() {
    setMatrix(edgesToIncMatrix(nodes.length, edges));
    setMatrixDirty(false);
    setMatrixErrors([]);
  }

  function ensureMatrixSize(nr: number, nc: number) {
    const rows = Math.max(0, nr);
    const cols = Math.max(0, nc);
    setMatrix((prev) => {
      let changed = prev.length !== rows;
      const next = Array.from({ length: rows }, (_, i) => {
        const row = Array.from({ length: cols }, (_, j) => prev[i]?.[j] ?? 0);
        if (!changed && prev[i]) {
          if (prev[i]!.length !== cols) changed = true;
          else {
            for (let j = 0; j < cols; j++) {
              if (prev[i]![j] !== row[j]) {
                changed = true;
                break;
              }
            }
          }
        }
        return row;
      });
      return changed ? next : prev;
    });
  }

  function addMatrixEdgeColumn() {
    ensureMatrixSize(
      matrix.length || nodes.length,
      (matrix[0]?.length ?? 0) + 1
    );
    setMatrixDirty(true);
  }

  function removeMatrixEdgeColumn() {
    const m = matrix[0]?.length ?? 0;
    if (m === 0) return;
    setMatrix((prev) => prev.map((row) => row.slice(0, m - 1)));
    setMatrixDirty(true);
  }

  function onMatrixCellChange(i: number, j: number, value: string) {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    setMatrix((prev) => {
      const next = prev.map((row) => row.slice());
      if (!next[i]) next[i] = [];
      next[i][j] = num;
      return next;
    });
    setMatrixDirty(true);
  }

  function defaultPosition(
    index: number,
    total: number
  ): { x: number; y: number } {
    const radius = 220;
    const angle = (index / Math.max(1, total)) * Math.PI * 2;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  }

  function applyMatrix() {
    const limit = clamp(matrix.length || nodes.length || 0, 1, 10);
    const cols = matrix[0]?.length ?? 0;
    const trimmed = Array.from({ length: limit }, (_, i) =>
      Array.from({ length: cols }, (_, j) => matrix[i]?.[j] ?? 0)
    );
    const { edges: parsed, errors } = parseIncMatrix(trimmed);
    setMatrix(trimmed);
    setMatrixErrors(errors);
    if (errors.length > 0) {
      setMatrixDirty(true);
      alert("Обнаружены ошибки в матрице. Исправьте их и повторите попытку.");
      return;
    }

    const positionMap = new Map<string, { x: number; y: number }>();
    vis.nodes.forEach((node) => {
      positionMap.set(node.id, { x: node.x, y: node.y });
    });
    const newNodes: Node[] = Array.from({ length: limit }, (_, i) => {
      const id = String(i + 1);
      const pos = positionMap.get(id) ?? defaultPosition(i, limit);
      return { id, idx: i, x: pos.x, y: pos.y };
    });

    resetSimulation(true);
    setNodes(newNodes);
    setEdges(parsed);
    setRoutingTables({});
    setMatrixDirty(false);
    setMatrixErrors([]);
  }

  function saveMatrixToFile() {
    try {
      const blob = new Blob([JSON.stringify(matrix)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "matrix.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
    }
  }

  function onMatrixFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const text =
          typeof ev.target?.result === "string" ? ev.target.result : "";
        const parsedJson = JSON.parse(text);
        const data = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray((parsedJson as any)?.matrix)
          ? (parsedJson as any).matrix
          : Array.isArray((parsedJson as any)?.data)
          ? (parsedJson as any).data
          : null;
        if (!data) throw new Error("invalid");
        const cols = data.reduce(
          (max: number, row: any) =>
            Array.isArray(row) && row.length > max ? row.length : max,
          0
        );
        const raw = Array.from({ length: data.length }, (_, i) =>
          Array.from({ length: cols }, (_, j) => Number(data[i]?.[j]) || 0)
        );
        const limit = clamp(raw.length || 0, 1, 10);
        const trimmed = raw.slice(0, limit);
        setMatrix(trimmed);
        const { edges: parsedEdges, errors } = parseIncMatrix(trimmed);

        const positionMap = new Map<string, { x: number; y: number }>();
        vis.nodes.forEach((node) => {
          positionMap.set(node.id, { x: node.x, y: node.y });
        });
        const newNodes: Node[] = Array.from({ length: limit }, (_, i) => {
          const id = String(i + 1);
          const pos = positionMap.get(id) ?? defaultPosition(i, limit);
          return { id, idx: i, x: pos.x, y: pos.y };
        });

        resetSimulation(true);
        setNodes(newNodes);
        setRoutingTables({});
        if (errors.length === 0) {
          setEdges(parsedEdges);
          setMatrixErrors([]);
          setMatrixDirty(false);
        } else {
          setEdges([]);
          setMatrixErrors(errors);
          setMatrixDirty(true);
        }
      } catch (err) {
        console.error(err);
        alert("Не удалось прочитать матрицу из файла");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  function handleAddNode(position?: { x: number; y: number }) {
    resetSimulation();

    const idx = nodes.length;
    const margin = 64;
    const halfW = size.w / 2;
    const halfH = size.h / 2;

    let x: number;
    let y: number;

    if (position) {
      x = position.x;
      y = position.y;
    } else if (idx === 0) {
      x = 0;
      y = 0;
    } else {
      const angle = (idx / Math.max(1, idx + 1)) * Math.PI * 2;
      const radius = 220;
      x = Math.cos(angle) * radius;
      y = Math.sin(angle) * radius;
    }

    const clampedX = clamp(x, -halfW + margin, halfW - margin);
    const clampedY = clamp(y, -halfH + margin, halfH - margin);

    const node: Node = {
      id: String(idx + 1),
      idx,
      x: clampedX,
      y: clampedY,
    };

    const nodesAfter = [...nodes, node];

    const existing = vis.nodes;
    const nearest = existing.length
      ? findNearestNode(existing, clampedX, clampedY, Infinity)
      : null;

    let edgesAfter = edges;
    if (nearest) {
      const source = Math.min(nearest.idx, idx);
      const target = Math.max(nearest.idx, idx);
      const newEdge: Edge = { id: uid("e"), source, target, weight: 1 };
      edgesAfter = [...edges, newEdge];
      setEdges(edgesAfter);
    }

    setNodes(nodesAfter);
    setRoutingTables({});
    setMatrix(edgesToIncMatrix(nodesAfter.length, edgesAfter));
    setMatrixDirty(false);
    setMatrixErrors([]);
  }

  function handleRemoveNode(idx: number) {
    if (idx < 0 || idx >= nodes.length) return;
    resetSimulation();
    setEdges((prev) =>
      prev
        .filter((e) => e.source !== idx && e.target !== idx)
        .map((e) => {
          let { source, target } = e;
          if (source > idx) source -= 1;
          if (target > idx) target -= 1;
          if (source > target) [source, target] = [target, source];
          return { ...e, source, target };
        })
    );
    setNodes((prev) =>
      prev
        .filter((n) => n.idx !== idx)
        .map((n, i) => ({ ...n, idx: i, id: String(i + 1) }))
    );
    setRoutingTables({});
  }

  function handleAddEdge(source: number, target: number, weight = 1) {
    if (source === target || source < 0 || target < 0) return;
    if (source >= nodes.length || target >= nodes.length) return;
    resetSimulation();
    const s = Math.min(source, target);
    const t = Math.max(source, target);
    const key = edgeKey(s, t);
    if (edges.some((e) => edgeKey(e.source, e.target) === key)) return;
    setEdges((prev) => [
      ...prev,
      { id: uid("e"), source: s, target: t, weight },
    ]);
  }

  function handleRemoveEdge(key: string) {
    resetSimulation();
    setEdges((prev) => prev.filter((e) => edgeKey(e.source, e.target) !== key));
  }

  function handleRemoveEdgeByIndex(index: number) {
    if (index < 0 || index >= edges.length) return;
    resetSimulation();
    setEdges((prev) => prev.filter((_, i) => i !== index));
  }

  function changeEdgeWeight(index: number, weight: number) {
    if (!(weight >= 0)) return;
    resetSimulation();
    setEdges((prev) =>
      prev.map((e, i) => (i === index ? { ...e, weight } : e))
    );
  }

  function handleSaveGraph() {
    const data = {
      nodes: vis.nodes.map((n) => ({ x: n.x, y: n.y })),
      edges: edges.map((e) => ({
        source: e.source,
        target: e.target,
        weight: e.weight ?? 1,
      })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "graph.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  function onGraphFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const text =
          typeof ev.target?.result === "string" ? ev.target.result : "";
        const obj = JSON.parse(text);
        if (!Array.isArray(obj.nodes) || !Array.isArray(obj.edges))
          throw new Error("Неверный формат файла");
        const newNodes: Node[] = obj.nodes.map((node: any, i: number) => ({
          id: String(i + 1),
          idx: i,
          x: Number(node?.x) || 0,
          y: Number(node?.y) || 0,
        }));
        const newEdges: Edge[] = [];
        for (const ed of obj.edges) {
          const s = Number(ed?.source);
          const t = Number(ed?.target);
          if (!Number.isInteger(s) || !Number.isInteger(t)) continue;
          if (
            s < 0 ||
            t < 0 ||
            s >= newNodes.length ||
            t >= newNodes.length ||
            s === t
          )
            continue;
          const key = edgeKey(Math.min(s, t), Math.max(s, t));
          if (newEdges.some((e) => edgeKey(e.source, e.target) === key))
            continue;
          newEdges.push({
            id: uid("e"),
            source: Math.min(s, t),
            target: Math.max(s, t),
            weight: Number(ed?.weight) || 1,
          });
        }
        resetSimulation(true);
        setNodes(newNodes);
        setEdges(newEdges);
        setRoutingTables({});
        setMatrixDirty(false);
        setMatrixErrors([]);
      } catch (err) {
        console.error(err);
        alert("Не удалось загрузить граф: " + (err as Error).message);
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  function buildPlan(): SimulationPlan | null {
    if (
      startNode < 0 ||
      goalNode < 0 ||
      startNode >= nodes.length ||
      goalNode >= nodes.length
    ) {
      alert("Выберите корректные узлы источника и назначения");
      return null;
    }
    if (startNode === goalNode) {
      alert("Источник и получатель должны быть разными вершинами");
      return null;
    }
    if (!neighbors[startNode]?.length) {
      alert("У выбранной вершины нет выходящих линий связи");
      return null;
    }
    const positions = vis.nodes.map((n) => ({ x: n.x, y: n.y }));
    const edgeWeights = new Map<string, number>();
    for (const e of edges) {
      edgeWeights.set(edgeKey(e.source, e.target), e.weight ?? 1);
    }
    const colorFor = (packet: number) =>
      PACKET_COLORS[(packet - 1) % PACKET_COLORS.length];
    const sizeList = Array.from({ length: packetCount }, () =>
      generatePacketSize(packetSize)
    );
    const logs: PacketLogEntry[] = [];
    const events: SimEvent[] = [];
    const tableUpdates: TableUpdateEvent[] = [];
    const tablesState = cloneTables(routingTables);
    let totalTime = 0;

    const sourceId = nodes[startNode]?.id;
    const destId = nodes[goalNode]?.id;
    if (!sourceId || !destId) return null;

    const planPacketPath = (
      packet: number,
      path: number[],
      startTime: number
    ): { endTime: number } => {
      const color = colorFor(packet);
      let t = startTime;
      for (let i = 0; i < path.length - 1; i++) {
        const from = path[i];
        const to = path[i + 1];
        const duration = computeDuration(from, to, positions, edgeWeights);
        events.push({
          id: uid("evt"),
          packet,
          from,
          to,
          startTime: t,
          duration,
          color,
          type: "actual",
          edgeKey: edgeKey(from, to),
        });
        t += duration;
      }
      return { endTime: t };
    };

    if (algorithm === "random") {
      if (mode === "virtual") {
        const path = randomPath(startNode, goalNode, neighbors);
        if (!path) {
          for (let i = 1; i <= packetCount; i++) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: totalTime,
              endTime: totalTime,
              notes: "Маршрут не найден",
            });
          }
          return {
            events,
            logs,
            tableUpdates,
            totalTime,
            tablesAfter: tablesState,
          };
        }
        let cursor = 0;
        for (let i = 1; i <= packetCount; i++) {
          const { endTime } = planPacketPath(i, path, cursor);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: cursor,
            endTime,
          });
          cursor = endTime + VIRTUAL_SPACING;
        }
        totalTime = Math.max(totalTime, logs[logs.length - 1]?.endTime ?? 0);
      } else {
        let maxEnd = 0;
        for (let i = 1; i <= packetCount; i++) {
          const base = (i - 1) * DATAGRAM_SPACING;
          const path = randomPath(startNode, goalNode, neighbors);
          if (!path) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: base,
              endTime: base,
              notes: "Маршрут не найден",
            });
            continue;
          }
          const { endTime } = planPacketPath(i, path, base);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: base,
            endTime,
          });
          maxEnd = Math.max(maxEnd, endTime);
        }
        totalTime = Math.max(totalTime, maxEnd);
      }
    } else if (algorithm === "flooding") {
      if (mode === "virtual") {
        const discovery = floodSearch(startNode, goalNode, neighbors);
        for (let i = 0; i < discovery.events.length; i++) {
          const evt = discovery.events[i];
          events.push({
            id: uid("clone"),
            packet: 1,
            from: evt.from,
            to: evt.to,
            startTime: evt.step * CLONE_STEP_DURATION,
            duration: CLONE_STEP_DURATION,
            color: colorFor(1),
            type: "clone",
            cloneId: evt.cloneId,
            edgeKey: edgeKey(evt.from, evt.to),
          });
        }
        const discoveryEnd = discovery.events.length
          ? Math.max(
              ...discovery.events.map(
                (evt) => evt.step * CLONE_STEP_DURATION + CLONE_STEP_DURATION
              )
            )
          : 0;
        if (!discovery.path) {
          for (let i = 1; i <= packetCount; i++) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: discoveryEnd,
              endTime: discoveryEnd,
              notes: "Назначение недоступно",
            });
          }
          totalTime = Math.max(totalTime, discoveryEnd);
        } else {
          let cursor = discoveryEnd + VIRTUAL_SPACING;
          for (let i = 1; i <= packetCount; i++) {
            const { endTime } = planPacketPath(i, discovery.path, cursor);
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: discovery.path.map((idx) => nodes[idx]?.id ?? "?"),
              status: "delivered",
              startTime: cursor,
              endTime,
            });
            cursor = endTime + VIRTUAL_SPACING;
          }
          totalTime = Math.max(totalTime, logs[logs.length - 1]?.endTime ?? 0);
        }
      } else {
        let maxEnd = 0;
        for (let i = 1; i <= packetCount; i++) {
          const base = (i - 1) * DATAGRAM_SPACING;
          const discovery = floodSearch(startNode, goalNode, neighbors);
          for (let k = 0; k < discovery.events.length; k++) {
            const evt = discovery.events[k];
            events.push({
              id: uid("clone"),
              packet: i,
              from: evt.from,
              to: evt.to,
              startTime: base + evt.step * CLONE_STEP_DURATION,
              duration: CLONE_STEP_DURATION,
              color: colorFor(i),
              type: "clone",
              cloneId: evt.cloneId,
              edgeKey: edgeKey(evt.from, evt.to),
            });
          }
          const discoveryEnd = discovery.events.length
            ? base +
              Math.max(
                ...discovery.events.map(
                  (evt) => evt.step * CLONE_STEP_DURATION + CLONE_STEP_DURATION
                )
              )
            : base;
          if (!discovery.path) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: base,
              endTime: discoveryEnd,
              notes: "Назначение недоступно",
            });
            maxEnd = Math.max(maxEnd, discoveryEnd);
            continue;
          }
          const { endTime } = planPacketPath(
            i,
            discovery.path,
            discoveryEnd + VIRTUAL_SPACING
          );
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: discovery.path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: base,
            endTime,
          });
          maxEnd = Math.max(maxEnd, endTime);
        }
        totalTime = Math.max(totalTime, maxEnd);
      }
    } else if (algorithm === "experience") {
      if (mode === "virtual") {
        const path = routeWithExperience(
          startNode,
          goalNode,
          neighbors,
          nodes,
          tablesState
        );
        if (!path) {
          for (let i = 1; i <= packetCount; i++) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: 0,
              endTime: 0,
              notes: "Недостаточно опыта для выбора маршрута",
            });
          }
          return {
            events,
            logs,
            tableUpdates,
            totalTime,
            tablesAfter: tablesState,
          };
        }
        let cursor = 0;
        const { endTime } = planPacketPath(1, path, cursor);
        logs.push({
          packet: 1,
          algorithm,
          method: mode,
          source: sourceId,
          destination: destId,
          size: sizeList[0],
          route: path.map((idx) => nodes[idx]?.id ?? "?"),
          status: "delivered",
          startTime: cursor,
          endTime,
        });
        const changes = tableChangesFromPath(path, nodes, tablesState);
        if (changes.length) {
          tableUpdates.push({ time: endTime, changes });
        }
        cursor = endTime + VIRTUAL_SPACING;
        for (let i = 2; i <= packetCount; i++) {
          const { endTime: e } = planPacketPath(i, path, cursor);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: cursor,
            endTime: e,
          });
          cursor = e + VIRTUAL_SPACING;
        }
        totalTime = Math.max(totalTime, logs[logs.length - 1]?.endTime ?? 0);
      } else {
        let maxEnd = 0;
        for (let i = 1; i <= packetCount; i++) {
          const base = (i - 1) * DATAGRAM_SPACING;
          const path = routeWithExperience(
            startNode,
            goalNode,
            neighbors,
            nodes,
            tablesState
          );
          if (!path) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: base,
              endTime: base,
              notes: "Маршрут не найден",
            });
            continue;
          }
          const { endTime } = planPacketPath(i, path, base);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: base,
            endTime,
          });
          const changes = tableChangesFromPath(path, nodes, tablesState);
          if (changes.length) {
            tableUpdates.push({ time: endTime, changes });
          }
          maxEnd = Math.max(maxEnd, endTime);
        }
        totalTime = Math.max(totalTime, maxEnd);
      }
    } else if (algorithm === "fixed") {
      const { path } = dijkstraShortestPath(
        nodes.length,
        edges,
        startNode,
        goalNode
      );
      if (!path) {
        for (let i = 1; i <= packetCount; i++) {
          const base = mode === "datagram" ? (i - 1) * DATAGRAM_SPACING : 0;
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: [],
            status: "dropped",
            startTime: base,
            endTime: base,
            notes: "Маршрут отсутствует в статической таблице",
          });
        }
        return {
          events,
          logs,
          tableUpdates,
          totalTime,
          tablesAfter: tablesState,
        };
      }
      const note = "Статическая таблица маршрутизации";
      if (mode === "virtual") {
        let cursor = 0;
        for (let i = 1; i <= packetCount; i++) {
          const { endTime } = planPacketPath(i, path, cursor);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: cursor,
            endTime,
            notes: note,
          });
          cursor = endTime + VIRTUAL_SPACING;
        }
        totalTime = Math.max(totalTime, logs[logs.length - 1]?.endTime ?? 0);
      } else {
        let maxEnd = 0;
        for (let i = 1; i <= packetCount; i++) {
          const base = (i - 1) * DATAGRAM_SPACING;
          const { endTime } = planPacketPath(i, path, base);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: base,
            endTime,
            notes: note,
          });
          maxEnd = Math.max(maxEnd, endTime);
        }
        totalTime = Math.max(totalTime, maxEnd);
      }
    } else if (algorithm === "adaptive") {
      const baseWeights = new Map<string, number>();
      for (const e of edges) {
        baseWeights.set(edgeKey(e.source, e.target), e.weight ?? 1);
      }
      if (mode === "virtual") {
        const effective = new Map<string, number>();
        baseWeights.forEach((w, key) => {
          const factor = 0.8 + Math.random() * 0.4;
          effective.set(key, Math.max(0.1, w * factor));
        });
        const { path } = dijkstraShortestPath(
          nodes.length,
          edges,
          startNode,
          goalNode,
          effective
        );
        if (!path) {
          for (let i = 1; i <= packetCount; i++) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: 0,
              endTime: 0,
              notes: "Маршрут недоступен при текущей нагрузке сети",
            });
          }
          return {
            events,
            logs,
            tableUpdates,
            totalTime,
            tablesAfter: tablesState,
          };
        }
        let cursor = 0;
        for (let i = 1; i <= packetCount; i++) {
          const { endTime } = planPacketPath(i, path, cursor);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: cursor,
            endTime,
            notes: "Маршрут выбран с учётом текущей загрузки сети",
          });
          cursor = endTime + VIRTUAL_SPACING;
        }
        totalTime = Math.max(totalTime, logs[logs.length - 1]?.endTime ?? 0);
      } else {
        const usage = new Map<string, number>();
        let maxEnd = 0;
        for (let i = 1; i <= packetCount; i++) {
          const base = (i - 1) * DATAGRAM_SPACING;
          const effective = new Map<string, number>();
          baseWeights.forEach((w, key) => {
            const load = usage.get(key) ?? 0;
            const noise = 0.9 + Math.random() * 0.25;
            effective.set(key, Math.max(0.1, (w + load * 0.4) * noise));
          });
          const { path } = dijkstraShortestPath(
            nodes.length,
            edges,
            startNode,
            goalNode,
            effective
          );
          if (!path) {
            logs.push({
              packet: i,
              algorithm,
              method: mode,
              source: sourceId,
              destination: destId,
              size: sizeList[i - 1],
              route: [],
              status: "dropped",
              startTime: base,
              endTime: base,
              notes: "Направление перегружено, маршрут не найден",
            });
            continue;
          }
          const { endTime } = planPacketPath(i, path, base);
          logs.push({
            packet: i,
            algorithm,
            method: mode,
            source: sourceId,
            destination: destId,
            size: sizeList[i - 1],
            route: path.map((idx) => nodes[idx]?.id ?? "?"),
            status: "delivered",
            startTime: base,
            endTime,
            notes: "Путь выбран с учётом загрузки каналов",
          });
          for (let k = 0; k < path.length - 1; k++) {
            const a = Math.min(path[k], path[k + 1]);
            const b = Math.max(path[k], path[k + 1]);
            const key = edgeKey(a, b);
            usage.set(key, (usage.get(key) ?? 0) + 1);
          }
          maxEnd = Math.max(maxEnd, endTime);
        }
        totalTime = Math.max(totalTime, maxEnd);
      }
    }

    return { events, logs, tableUpdates, totalTime, tablesAfter: tablesState };
  }

  function handleStartSimulation() {
    const plan = buildPlan();
    if (!plan) return;
    setLogs(plan.logs);
    setSimulation(plan);
    setTableTimeline(plan.tableUpdates);
    tableIndexRef.current = 0;
    setSimTime(0);
    if (plan.events.length) {
      setSimRunning(true);
    } else {
      setSimRunning(false);
      setRoutingTables(plan.tablesAfter);
    }
  }

  const edgeOptions = edges.map((e) => ({
    key: edgeKey(e.source, e.target),
    label: `${nodes[e.source]?.id ?? "?"} — ${nodes[e.target]?.id ?? "?"}`,
  }));

  const startOptions = nodes.map((n) => (
    <option key={n.id} value={n.idx}>{`Вершина ${n.id}`}</option>
  ));

  const adjacencyMatrix = useMemo(() => {
    const size = nodes.length;
    const data = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => null as number | null)
    );
    for (const edge of edges) {
      const { source, target } = edge;
      if (
        source < 0 ||
        target < 0 ||
        source >= size ||
        target >= size
      ) {
        continue;
      }
      const weight = edge.weight ?? 1;
      data[source][target] = weight;
      data[target][source] = weight;
    }
    return data;
  }, [nodes, edges]);

  const adjacencyHeaders = useMemo(
    () => nodes.map((node) => node.id),
    [nodes]
  );

  const matrixRowCount = matrix.length;
  const matrixColCount = matrix[0]?.length ?? 0;
  const adjacencySize = adjacencyMatrix.length;

  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden bg-slate-900 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-950/70">
        <div className="mx-auto max-w-7xl px-6 py-4">
          <h1 className="text-2xl font-semibold">
            Лабораторная работа №3 — Алгоритмы маршрутизации
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Построение графа и визуализация перемещения пакетов для случайной,
            лавинной, фиксированной, адаптивной и опытной маршрутизации
          </p>
        </div>
      </header>
      <main className="flex-1 min-h-0">
        <div className="mx-auto flex h-full min-h-0 w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:px-8">
          <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-slate-800 bg-slate-950/70">
            <div className="border-b border-slate-800 px-6 py-4">
              <h2 className="text-lg font-semibold">Редактор графа</h2>
              <p className="mt-1 text-xs text-slate-400">
                ПКМ для контекстного меню · Перетаскивайте вершины
              </p>
              {edgeAddMode && (
                <div className="mt-2 text-xs text-amber-300">
                  {edgeAddMode.sourceIdx == null
                    ? "Выберите вершину-источник, затем вершину-получатель для добавления ребра."
                    : `Источник: ${
                        nodes[edgeAddMode.sourceIdx]?.id ?? "—"
                      }. Кликните по второй вершине или по источнику ещё раз для отмены.`}
                </div>
              )}
            </div>
            <div
              ref={containerRef}
              className="relative flex-1 min-h-[360px] sm:min-h-[420px] lg:min-h-[560px]"
            >
              <svg
                viewBox={`${-size.w / 2} ${-size.h / 2} ${size.w} ${size.h}`}
                className="absolute inset-0 h-full w-full"
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={onPointerUp}
                onPointerDown={() => setMenu(null)}
                onContextMenu={onSvgContextMenu}
              >
                <rect
                  x={-size.w / 2}
                  y={-size.h / 2}
                  width={size.w}
                  height={size.h}
                  fill="#0f172a"
                />
                {vis.edges.map((e) => {
                  const a = vis.nodes[e.source];
                  const b = vis.nodes[e.target];
                  if (!a || !b) return null;
                  const { x1, y1, x2, y2 } = shrinkSegment(
                    a.x,
                    a.y,
                    b.x,
                    b.y,
                    28,
                    28
                  );
                  const key = edgeKey(e.source, e.target);
                  const stroke = activeEdgeColors.get(key) ?? "#64748b";
                  const strokeWidth = activeEdgeColors.has(key) ? 4 : 2;
                  const opacity = activeEdgeColors.has(key) ? 0.9 : 0.6;
                  return (
                    <line
                      key={e.id}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      strokeOpacity={opacity}
                    />
                  );
                })}
                {activeEvents.map((evt) => {
                  const from = vis.nodes[evt.from];
                  const to = vis.nodes[evt.to];
                  if (!from || !to) return null;
                  const x = from.x + (to.x - from.x) * evt.progress;
                  const y = from.y + (to.y - from.y) * evt.progress;
                  const r = evt.type === "clone" ? 6 : 9;
                  const opacity = evt.type === "clone" ? 0.35 : 0.95;
                  return (
                    <circle
                      key={evt.id}
                      cx={x}
                      cy={y}
                      r={r}
                      fill={evt.color}
                      fillOpacity={opacity}
                    />
                  );
                })}
                {vis.nodes.map((n) => {
                  const isStart = n.idx === startNode;
                  const isGoal = n.idx === goalNode;
                  const active = activeNodes.has(n.idx);
                  const fill = isStart
                    ? "#0ea5e9"
                    : isGoal
                    ? "#f97316"
                    : active
                    ? "#22c55e"
                    : "#1e293b";
                  const stroke =
                    isStart || isGoal
                      ? "#e2e8f0"
                      : active
                      ? "#4ade80"
                      : "#94a3b8";
                  const strokeWidth = isStart || isGoal ? 4 : 2;
                  return (
                    <g key={n.id}>
                      <circle
                        cx={n.x}
                        cy={n.y}
                        r={26}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={strokeWidth}
                        onPointerDown={(e) => onNodePointerDown(e, n.id)}
                        onClick={() => onNodeClick(n.idx)}
                        className="cursor-grab"
                      />
                      <text
                        x={n.x}
                        y={n.y + 6}
                        textAnchor="middle"
                        fontSize={16}
                        fontWeight={600}
                        fill="#0f172a"
                      >
                        {n.id}
                      </text>
                    </g>
                  );
                })}
              </svg>
              {menu && (
                <div
                  ref={menuRef}
                  className="absolute z-20 min-w-[220px] overflow-hidden rounded-xl border border-slate-700 bg-slate-900/95 shadow-2xl backdrop-blur"
                  style={{ left: menu.x, top: menu.y }}
                >
                  {menu.type === "empty" && (
                    <div className="py-1">
                      <MenuItem
                        onClick={() => {
                          handleAddNode({ x: menu.gx ?? 0, y: menu.gy ?? 0 });
                          setMenu(null);
                        }}
                      >
                        Добавить вершину
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          setEdgeAddMode({ sourceIdx: null });
                          setMenu(null);
                        }}
                      >
                        Добавить ребро (режим кликов)
                      </MenuItem>
                    </div>
                  )}
                  {menu.type === "node" && (
                    <div className="py-1">
                      <MenuItem
                        onClick={() => {
                          setStartNode(menu.nodeIdx!);
                          setMenu(null);
                        }}
                      >
                        Сделать источником
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          setGoalNode(menu.nodeIdx!);
                          setMenu(null);
                        }}
                      >
                        Сделать получателем
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          if (
                            menu.nodeIdx != null &&
                            window.confirm("Удалить вершину и все её ребра?")
                          ) {
                            handleRemoveNode(menu.nodeIdx);
                          }
                          setMenu(null);
                        }}
                      >
                        Удалить вершину
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          setEdgeAddMode({ sourceIdx: menu.nodeIdx! });
                          setMenu(null);
                        }}
                      >
                        Добавить ребро…
                      </MenuItem>
                    </div>
                  )}
                  {menu.type === "edge" && (
                    <div className="py-1">
                      <MenuItem
                        onClick={() => {
                          const current = edges[menu.edgeIdx!]?.weight ?? 1;
                          const next = Number(
                            window.prompt(
                              "Новый вес ребра (>= 0):",
                              String(current)
                            )
                          );
                          if (Number.isFinite(next) && next >= 0) {
                            changeEdgeWeight(menu.edgeIdx!, next);
                          }
                          setMenu(null);
                        }}
                      >
                        Изменить вес ребра…
                      </MenuItem>
                      <MenuItem
                        onClick={() => {
                          if (window.confirm("Удалить ребро?")) {
                            handleRemoveEdgeByIndex(menu.edgeIdx!);
                          }
                          setMenu(null);
                        }}
                      >
                        Удалить ребро
                      </MenuItem>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
          <aside className="flex min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-950/70 lg:w-[420px]">
            <nav className="border-b border-slate-800 bg-slate-950/60">
              <div className="flex gap-2 overflow-x-auto px-4 py-3 text-sm">
                {sidebarTabs.map((tab) => {
                  const active = sidebarTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setSidebarTab(tab)}
                      className={`shrink-0 rounded-md px-3 py-2 transition ${
                        active
                          ? "bg-sky-600 text-white shadow-lg shadow-sky-500/20"
                          : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                      }`}
                    >
                      {SIDEBAR_TAB_LABELS[tab]}
                    </button>
                  );
                })}
              </div>
            </nav>
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex-1 overflow-hidden px-6 py-5">
                {sidebarTab === "matrix" && (
                  <div className="h-full overflow-y-auto">
                    <div className="space-y-4 pb-4">
                      <h2 className="text-lg font-semibold">
                        Матрица инцидентности
                      </h2>
                      <div className="space-y-3 text-sm">
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={addMatrixEdgeColumn}
                            className="rounded-md bg-slate-700 px-3 py-2 transition hover:bg-slate-600"
                          >
                            + Столбец
                          </button>
                          <button
                            onClick={removeMatrixEdgeColumn}
                            className="rounded-md bg-slate-700 px-3 py-2 transition hover:bg-slate-600"
                          >
                            − Столбец
                          </button>
                          <button
                            onClick={applyMatrix}
                            className="flex-1 rounded-md bg-emerald-600 px-3 py-2 font-medium transition hover:bg-emerald-500"
                          >
                            Применить к графу
                          </button>
                          <button
                            onClick={resetMatrixFromGraph}
                            className="rounded-md bg-slate-700 px-3 py-2 transition hover:bg-slate-600"
                          >
                            Обновить из графа
                          </button>
                        </div>
                        {matrixDirty && (
                          <div className="text-xs text-amber-300">
                            Матрица изменена. Нажмите «Применить», чтобы
                            обновить граф.
                          </div>
                        )}
                        {matrixErrors.length > 0 && (
                          <div className="rounded-md border border-amber-500 bg-amber-500/10 p-3 text-xs text-amber-200">
                            {matrixErrors.map((msg, idx) => (
                              <div key={idx}>{msg}</div>
                            ))}
                          </div>
                        )}
                        <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/60">
                          <table className="min-w-full border-collapse text-xs">
                            <thead>
                              <tr>
                                <th className="border border-slate-800 bg-slate-900 px-2 py-1 text-left text-slate-400">
                                  Верш/Реб
                                </th>
                                {Array.from(
                                  { length: matrixColCount },
                                  (_, j) => (
                                    <th
                                      key={j}
                                      className="border border-slate-800 bg-slate-900 px-2 py-1 text-center text-slate-400"
                                    >
                                      e{j + 1}
                                    </th>
                                  )
                                )}
                              </tr>
                            </thead>
                            <tbody>
                              {matrixRowCount === 0 ? (
                                <tr>
                                  <td
                                    className="px-3 py-2 text-center text-slate-500"
                                    colSpan={Math.max(1, matrixColCount + 1)}
                                  >
                                    Матрица пуста
                                  </td>
                                </tr>
                              ) : (
                                Array.from(
                                  { length: matrixRowCount },
                                  (_, i) => (
                                    <tr key={i}>
                                      <th className="border border-slate-800 bg-slate-900 px-2 py-1 text-left text-slate-300">
                                        v{i + 1}
                                      </th>
                                      {matrixColCount === 0 ? (
                                        <td className="border border-slate-800 px-2 py-2 text-center text-slate-500">
                                          Нет столбцов
                                        </td>
                                      ) : (
                                        Array.from(
                                          { length: matrixColCount },
                                          (_, j) => (
                                            <td
                                              key={j}
                                              className="border border-slate-800 px-1 py-1 text-center"
                                            >
                                              <input
                                                type="number"
                                                step="any"
                                                value={Number(
                                                  matrix[i]?.[j] ?? 0
                                                )}
                                                onChange={(e) =>
                                                  onMatrixCellChange(
                                                    i,
                                                    j,
                                                    e.target.value
                                                  )
                                                }
                                                className="w-16 rounded border border-slate-700 bg-slate-900 px-1 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                                              />
                                            </td>
                                          )
                                        )
                                      )}
                                    </tr>
                                  )
                                )
                              )}
                            </tbody>
                          </table>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={saveMatrixToFile}
                            className="flex-1 rounded-md bg-slate-700 py-2 text-sm font-medium transition hover:bg-slate-600"
                          >
                            Сохранить матрицу
                          </button>
                          <div className="flex-1">
                            <input
                              ref={matrixFileInputRef}
                              type="file"
                              accept="application/json"
                              className="hidden"
                              onChange={onMatrixFileChange}
                            />
                            <button
                              onClick={() =>
                                matrixFileInputRef.current?.click()
                              }
                              className="w-full rounded-md bg-slate-700 py-2 text-sm font-medium transition hover:bg-slate-600"
                            >
                              Загрузить матрицу
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {sidebarTab === "adjacency" && (
                  <div className="h-full overflow-y-auto">
                    <div className="space-y-4 pb-4">
                      <h2 className="text-lg font-semibold">
                        Матрица смежности
                      </h2>
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60">
                        {adjacencySize === 0 ? (
                          <div className="px-4 py-6 text-center text-sm text-slate-400">
                            Граф пуст
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="min-w-full border-collapse text-sm">
                              <thead>
                                <tr>
                                  <th className="border border-slate-800 bg-slate-900 px-3 py-2 text-left text-slate-400">
                                    Вершина
                                  </th>
                                  {adjacencyHeaders.map((label) => (
                                    <th
                                      key={label}
                                      className="border border-slate-800 bg-slate-900 px-3 py-2 text-center text-slate-400"
                                    >
                                      {label}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {adjacencyMatrix.map((row, i) => {
                                  const rowLabel = adjacencyHeaders[i] ?? String(i + 1);
                                  return (
                                    <tr key={rowLabel}>
                                      <th className="border border-slate-800 bg-slate-900 px-3 py-2 text-left text-slate-300">
                                        {rowLabel}
                                      </th>
                                      {row.map((value, j) => {
                                        const displayValue =
                                          i === j
                                            ? "—"
                                            : value == null
                                            ? "—"
                                            : String(value);
                                        return (
                                          <td
                                            key={`${i}-${j}`}
                                            className="border border-slate-800 px-3 py-2 text-center font-mono text-sm text-slate-200"
                                          >
                                            {displayValue}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                      <p className="text-xs text-slate-500">
                        Таблица обновляется автоматически при изменении вершин
                        и рёбер графа.
                      </p>
                    </div>
                  </div>
                )}
                {sidebarTab === "graph" && (
                  <div className="h-full overflow-y-auto">
                    <div className="space-y-4 pb-4">
                      <h2 className="text-lg font-semibold">
                        Управление графом
                      </h2>
                      <div className="space-y-3 text-sm">
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleAddNode()}
                            className="flex-1 rounded-md bg-sky-600 py-2 text-sm font-medium transition hover:bg-sky-500"
                          >
                            Добавить вершину
                          </button>
                          <button
                            onClick={handleSaveGraph}
                            className="flex-1 rounded-md bg-slate-700 py-2 text-sm font-medium transition hover:bg-slate-600"
                          >
                            Сохранить граф
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="w-32 text-slate-300">
                            Удалить вершину
                          </label>
                          <select
                            value={nodes.length ? nodeToDelete : ""}
                            onChange={(e) =>
                              setNodeToDelete(Number(e.target.value))
                            }
                            className="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                          >
                            {nodes.length === 0 ? (
                              <option value="">—</option>
                            ) : (
                              nodes.map((n) => (
                                <option
                                  key={n.id}
                                  value={n.idx}
                                >{`Вершина ${n.id}`}</option>
                              ))
                            )}
                          </select>
                          <button
                            onClick={() => handleRemoveNode(nodeToDelete)}
                            disabled={nodes.length === 0}
                            className="rounded-md bg-rose-600 px-3 py-2 transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Удалить
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="w-32 text-slate-300">
                            Добавить ребро
                          </label>
                          <select
                            value={nodes.length ? edgeSource : ""}
                            onChange={(e) =>
                              setEdgeSource(Number(e.target.value))
                            }
                            className="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                          >
                            {nodes.length === 0 ? (
                              <option value="">—</option>
                            ) : (
                              startOptions
                            )}
                          </select>
                          <span className="text-slate-500">→</span>
                          <select
                            value={nodes.length ? edgeTarget : ""}
                            onChange={(e) =>
                              setEdgeTarget(Number(e.target.value))
                            }
                            className="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                          >
                            {nodes.length === 0 ? (
                              <option value="">—</option>
                            ) : (
                              startOptions
                            )}
                          </select>
                          <button
                            onClick={() =>
                              handleAddEdge(edgeSource, edgeTarget)
                            }
                            disabled={nodes.length < 2}
                            className="rounded-md bg-emerald-600 px-3 py-2 transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Добавить
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <label className="w-32 text-slate-300">
                            Удалить ребро
                          </label>
                          <select
                            value={edgeToDelete}
                            onChange={(e) => setEdgeToDelete(e.target.value)}
                            className="flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                          >
                            <option value="">—</option>
                            {edgeOptions.map((opt) => (
                              <option key={opt.key} value={opt.key}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <button
                            onClick={() =>
                              edgeToDelete && handleRemoveEdge(edgeToDelete)
                            }
                            disabled={!edgeToDelete}
                            className="rounded-md bg-rose-600 px-3 py-2 transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Удалить
                          </button>
                        </div>
                        <div>
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept="application/json"
                            className="hidden"
                            onChange={onGraphFileChange}
                          />
                          <button
                            onClick={() => fileInputRef.current?.click()}
                            className="w-full rounded-md bg-slate-700 py-2 text-sm font-medium transition hover:bg-slate-600"
                          >
                            Загрузить граф из файла
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {sidebarTab === "simulation" && (
                  <div className="h-full overflow-y-auto">
                    <div className="space-y-4 pb-4">
                      <h2 className="text-lg font-semibold">
                        Параметры маршрутизации
                      </h2>
                      <div className="space-y-3 text-sm">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Источник
                            </span>
                            <select
                              value={nodes.length ? startNode : ""}
                              onChange={(e) =>
                                setStartNode(Number(e.target.value))
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            >
                              {nodes.length === 0 ? (
                                <option value="">Нет вершин</option>
                              ) : (
                                startOptions
                              )}
                            </select>
                          </label>
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Получатель
                            </span>
                            <select
                              value={nodes.length ? goalNode : ""}
                              onChange={(e) =>
                                setGoalNode(Number(e.target.value))
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            >
                              {nodes.length === 0 ? (
                                <option value="">Нет вершин</option>
                              ) : (
                                startOptions
                              )}
                            </select>
                          </label>
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Метод передачи
                            </span>
                            <select
                              value={mode}
                              onChange={(e) =>
                                setMode(e.target.value as TransferMode)
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            >
                              <option value="virtual">Виртуальный канал</option>
                              <option value="datagram">Дейтаграммы</option>
                            </select>
                          </label>
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Алгоритм
                            </span>
                            <select
                              value={algorithm}
                              onChange={(e) =>
                                setAlgorithm(e.target.value as Algorithm)
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            >
                              <option value="random">
                                Случайная маршрутизация
                              </option>
                              <option value="flooding">
                                Лавинная маршрутизация
                              </option>
                              <option value="fixed">
                                Фиксированная маршрутизация
                              </option>
                              <option value="adaptive">
                                Адаптивная маршрутизация
                              </option>
                              <option value="experience">
                                По предыдущему опыту
                              </option>
                            </select>
                          </label>
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Количество пакетов
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={20}
                              value={packetCount}
                              onChange={(e) =>
                                setPacketCount(
                                  Math.max(
                                    1,
                                    Math.min(20, Number(e.target.value))
                                  )
                                )
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            />
                          </label>
                          <label className="flex flex-col">
                            <span className="mb-1 text-slate-300">
                              Размер пакета (байт)
                            </span>
                            <input
                              type="number"
                              min={64}
                              max={65535}
                              value={packetSize}
                              onChange={(e) =>
                                setPacketSize(
                                  Math.max(
                                    64,
                                    Math.min(65535, Number(e.target.value))
                                  )
                                )
                              }
                              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1"
                            />
                          </label>
                        </div>
                        <button
                          onClick={handleStartSimulation}
                          className="w-full rounded-md bg-emerald-600 py-2 text-sm font-medium transition hover:bg-emerald-500"
                        >
                          Запустить моделирование
                        </button>
                        <div className="text-xs text-slate-400">
                          Виртуальный канал устанавливает маршрут один раз,
                          дейтаграммы выбирают путь для каждого пакета отдельно.
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {sidebarTab === "logs" && (
                  <div className="flex h-full flex-col gap-4 max-h-[540px]">
                    <h2 className="text-lg font-semibold">
                      Передаваемые пакеты
                    </h2>
                    <div className="flex-1 overflow-y-auto pr-1">
                      <div className="space-y-3 text-sm pb-2">
                        {logs.length === 0 && (
                          <p className="text-slate-400">
                            Нет запущенных передач
                          </p>
                        )}
                        {logs.map((log) => (
                          <div
                            key={log.packet}
                            className="rounded-lg border border-slate-800 bg-slate-900/60 p-3"
                          >
                            <div className="flex justify-between">
                              <span className="font-semibold">
                                Пакет #{log.packet}
                              </span>
                              <span
                                className={
                                  log.status === "delivered"
                                    ? "text-emerald-400"
                                    : "text-rose-400"
                                }
                              >
                                {log.status === "delivered"
                                  ? "доставлен"
                                  : "потерян"}
                              </span>
                            </div>
                            <div className="mt-1 text-slate-300">
                              Маршрут: {log.route.join(" → ") || "нет"}
                            </div>
                            <div className="mt-1 text-slate-400">
                              Размер: {log.size} байт
                            </div>
                            <div className="mt-1 text-slate-500">
                              Время: {log.startTime.toFixed(1)} —{" "}
                              {log.endTime.toFixed(1)} с
                            </div>
                            {log.notes && (
                              <div className="mt-1 text-amber-300">
                                {log.notes}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                {sidebarTab === "tables" && (
                  <div className="h-full overflow-y-auto">
                    <div className="space-y-4 pb-4">
                      <h2 className="text-lg font-semibold">
                        Таблицы маршрутизации
                      </h2>
                      {algorithm === "experience" ? (
                        <div className="space-y-4 text-sm">
                          {nodes.map((node) => {
                            const table = routingTables[node.id];
                            const entries = table ? Object.entries(table) : [];
                            return (
                              <div
                                key={node.id}
                                className="rounded-lg border border-slate-800 bg-slate-900/60 p-3"
                              >
                                <div className="mb-2 font-semibold">
                                  Узел {node.id}
                                </div>
                                {entries.length === 0 ? (
                                  <div className="text-slate-500">
                                    Нет сведений о маршрутах
                                  </div>
                                ) : (
                                  <table className="w-full text-left">
                                    <thead className="text-xs uppercase text-slate-500">
                                      <tr>
                                        <th className="py-1">Назначение</th>
                                        <th className="py-1">Следующий узел</th>
                                        <th className="py-1">Хопов</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {entries.map(([dest, entry]) => (
                                        <tr
                                          key={dest}
                                          className="text-slate-300"
                                        >
                                          <td className="py-1">{dest}</td>
                                          <td className="py-1">
                                            {entry.nextHop}
                                          </td>
                                          <td className="py-1">{entry.hops}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-sm text-slate-400">
                          Таблицы доступны только для алгоритма по предыдущему
                          опыту.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
