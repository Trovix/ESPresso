import {
  BaseEdge,
  getSmoothStepPath,
  useReactFlow,
  Position,
  type EdgeProps,
  type XYPosition,
} from '@xyflow/react';
import { useRef, useState } from 'react';
import { canvasGrid } from '../editor/canvasGrid';

export type Point = { x: number; y: number };
export type Route = {
  source: Position;
  target: Position;
  bends?: Point[];
  sourceOffset?: number;
  targetOffset?: number;
};
type End = 'source' | 'target';
type Attachment = { side: Position; point: XYPosition; offset: number };
type Routing = { route: Route; save: (route?: Route) => void };

function automatic(props: EdgeProps): Point[] {
  const [path] = getSmoothStepPath({ ...props, borderRadius: 0 });
  // With zero corner radius every L endpoint is an orthogonal bend.
  return Array.from(
    path.matchAll(/[ML]\s*([-+\d.eE]+)[ ,]+([-+\d.eE]+)/g),
    (match) => ({ x: Number(match[1]), y: Number(match[2]) }),
  );
}

function snap(value: number) {
  return Math.round(value / canvasGrid) * canvasGrid;
}

function attachmentLane(value: number, origin: number, length: number) {
  const low = Math.ceil((origin + canvasGrid) / canvasGrid) * canvasGrid;
  const high =
    Math.floor((origin + length - canvasGrid) / canvasGrid) * canvasGrid;
  return low <= high
    ? Math.max(low, Math.min(high, snap(value)))
    : origin + length / 2;
}

const onGrid = (value: number) => Math.abs(value - snap(value)) < 0.01;
const minimumJog = 24;
const horizontal = (p: Position) => p === Position.Left || p === Position.Right;
function stub(p: Point, side: Position) {
  const delta = side === Position.Left || side === Position.Top ? -16 : 16;
  return {
    x: p.x + (horizontal(side) ? delta : 0),
    y: p.y + (horizontal(side) ? 0 : delta),
  };
}
function facing(source: Point, target: Point, from: Position, to: Position) {
  if (from === to || horizontal(from) !== horizontal(to)) return false;
  const outward = stub(source, from);
  return horizontal(from)
    ? (outward.x - source.x) * (target.x - source.x) > 0
    : (outward.y - source.y) * (target.y - source.y) > 0;
}
function elbow(a: Point, b: Point, horizontalFirst: boolean) {
  return horizontalFirst ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
}

function orthogonal(points: Point[]) {
  const result: Point[] = [];
  for (const point of points) {
    const last = result.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    if (last && last.x !== point.x && last.y !== point.y)
      result.push(elbow(last, point, true));
    result.push(point);
  }
  // Straighten short interior offsets when the next bend can absorb the
  // move without changing either attachment or introducing a diagonal.
  for (let i = 2; i < result.length - 3; i++) {
    const [a, b, c, d, after] = result.slice(i - 1, i + 4);
    const axis = b.x === c.x ? 'y' : 'x';
    const cross = axis === 'x' ? 'y' : 'x';
    if (
      Math.abs(b[axis] - c[axis]) < minimumJog &&
      a[axis] === b[axis] &&
      c[axis] === d[axis] &&
      d[cross] === after[cross]
    ) {
      result[i + 1] = { ...c, [axis]: b[axis] };
      result[i + 2] = { ...d, [axis]: b[axis] };
    }
  }
  // Keep the approach at either card, but remove interior points that
  // double back or continue along the same straight line.
  for (let i = 2; i < result.length - 2; ) {
    const a = result[i - 1],
      b = result[i],
      c = result[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) {
      result.splice(i, 1);
      i = Math.max(2, i - 1);
    } else i++;
  }
  return result.filter(
    (point, i) =>
      i === 0 || point.x !== result[i - 1].x || point.y !== result[i - 1].y,
  );
}

export function RoutedEdge(props: EdgeProps) {
  const { route, save } = props.data as Routing;
  const { screenToFlowPosition, getInternalNode } = useReactFlow();
  const [endpoint, setEndpoint] = useState<{
    end: End;
    attachment: Attachment;
  }>();
  const endpointDrag = useRef<{ end: End; start: Point } | null>(null);
  const [draft, setDraft] = useState<Point[]>();
  const drag = useRef<{
    points: Point[];
    index: number;
    start: Point;
    moved: boolean;
  } | null>(null);
  function cardEdge(
    end: End,
    side: Position,
    offset: number,
    snapToGrid = false,
  ): Attachment | undefined {
    const node = getInternalNode(props[end]);
    if (!node?.measured.width || !node.measured.height) return;
    const { x, y } = node.internals.positionAbsolute;
    const { width, height } = node.measured;
    const alongY = horizontal(side);
    const origin = alongY ? y : x;
    const length = alongY ? height : width;
    const raw = origin + offset * length;
    const lane = snapToGrid ? attachmentLane(raw, origin, length) : raw;
    const point = alongY
      ? { x: side === Position.Right ? x + width : x, y: lane }
      : { x: lane, y: side === Position.Bottom ? y + height : y };
    return { side, point, offset };
  }

  function nearestAttachment(end: End, pointer: Point) {
    const node = getInternalNode(props[end]);
    if (!node) return;
    const { x, y } = node.internals.positionAbsolute;
    const { width = 0, height = 0 } = node.measured;
    const candidates = Object.values(Position).flatMap((side) => {
      const isHorizontal = horizontal(side);
      const length = isHorizontal ? height : width;
      if (!length) return [];
      const local = isHorizontal ? pointer.y - y : pointer.x - x;
      const projected = Math.max(0, Math.min(length, local));
      const edge = cardEdge(end, side, projected / length);
      const origin = isHorizontal ? y : x;
      const opposite = end === 'source' ? target : source;
      const oppositeSide = end === 'source' ? route.target : route.source;
      const peerLane = isHorizontal ? opposite.y : opposite.x;
      const aligned =
        edge &&
        (end === 'source'
          ? facing(edge.point, opposite, side, oppositeSide)
          : facing(opposite, edge.point, oppositeSide, side)) &&
        Math.abs(origin + local - peerLane) < minimumJog &&
        Math.abs(attachmentLane(peerLane, origin, length) - peerLane) < 0.01;
      const snapped = aligned
        ? snap(peerLane)
        : attachmentLane(origin + local, origin, length);
      const attachment = cardEdge(end, side, (snapped - origin) / length, true);
      return edge && attachment
        ? [
            {
              attachment,
              distance: Math.hypot(
                pointer.x - edge.point.x,
                pointer.y - edge.point.y,
              ),
            },
          ]
        : [];
    });
    return candidates.sort((a, b) => a.distance - b.distance)[0]?.attachment;
  }

  const source = (route.sourceOffset === undefined
    ? undefined
    : cardEdge('source', route.source, route.sourceOffset, true)?.point) ?? {
    x: props.sourceX,
    y: props.sourceY,
  };
  const target = (route.targetOffset === undefined
    ? undefined
    : cardEdge('target', route.target, route.targetOffset, true)?.point) ?? {
    x: props.targetX,
    y: props.targetY,
  };
  let a = endpoint?.end === 'source' ? endpoint.attachment.point : source;
  let b = endpoint?.end === 'target' ? endpoint.attachment.point : target;
  const sourceSide =
    endpoint?.end === 'source' ? endpoint.attachment.side : route.source;
  const targetSide =
    endpoint?.end === 'target' ? endpoint.attachment.side : route.target;
  const bends = route.bends;
  const axis = horizontal(sourceSide) ? 'x' : 'y';
  const across = axis === 'x' ? 'y' : 'x';
  const lanes = [
    a[across],
    b[across],
    ...(bends ?? []).map((point) => point[across]),
  ];
  // A short saved zigzag between facing cards can use one straight lane.
  // Explicit attachment points can slide, while built-in step ports stay put.
  const nearlyStraight =
    facing(a, b, sourceSide, targetSide) &&
    Math.max(...lanes) - Math.min(...lanes) < minimumJog &&
    (bends ?? []).every(
      (point) =>
        point[axis] >= Math.min(a[axis], b[axis]) &&
        point[axis] <= Math.max(a[axis], b[axis]),
    );
  function onCard(end: End, lane: number) {
    const node = getInternalNode(props[end]);
    if (!node) return false;
    const origin = node.internals.positionAbsolute[across];
    const length = across === 'y' ? node.measured.height : node.measured.width;
    return (
      !!length &&
      onGrid(lane) &&
      Math.abs(attachmentLane(lane, origin, length) - lane) < 0.01
    );
  }
  if (nearlyStraight && !endpoint) {
    if (route.targetOffset !== undefined && onCard('target', a[across]))
      b = { ...b, [across]: a[across] };
    else if (route.sourceOffset !== undefined && onCard('source', b[across]))
      a = { ...a, [across]: b[across] };
  }
  const straight = nearlyStraight && Math.abs(a[across] - b[across]) < 0.01;
  if (straight) b = { ...b, [across]: a[across] };
  const first = stub(a, sourceSide),
    last = stub(b, targetSide);
  const path = straight
    ? [a, b]
    : bends?.length
      ? [
          a,
          first,
          elbow(first, bends[0], !horizontal(sourceSide)),
          ...bends,
          elbow(last, bends[bends.length - 1], !horizontal(targetSide)),
          last,
          b,
        ]
      : automatic({
          ...props,
          sourceX: a.x,
          sourceY: a.y,
          targetX: b.x,
          targetY: b.y,
          sourcePosition: sourceSide,
          targetPosition: targetSide,
        });
  const points = draft ?? orthogonal(path);
  const d = points.map((p, i) => (i ? 'L' : 'M') + p.x + ',' + p.y).join(' ');
  const segments = points
    .slice(1)
    .map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  const mid = segments.indexOf(Math.max(...segments));
  const x = (points[mid].x + points[mid + 1].x) / 2,
    y = (points[mid].y + points[mid + 1].y) / 2;
  return (
    <g
      className={'routed-edge' + (endpoint ? ' routing-endpoint' : '')}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        save();
      }}
    >
      <BaseEdge
        path={d}
        markerEnd={props.markerEnd}
        style={props.style}
        label={props.label}
        labelX={x}
        labelY={y}
        labelStyle={props.labelStyle}
        labelBgStyle={props.labelBgStyle}
      />
      {(drag.current?.points ?? points).slice(1).map((p, i) => {
        const start = (drag.current?.points ?? points)[i];
        return (
          <line
            key={i}
            x1={start.x}
            y1={start.y}
            x2={p.x}
            y2={p.y}
            className="nodrag nopan"
            stroke="transparent"
            strokeWidth={12}
            pointerEvents="stroke"
            style={{ cursor: start.x === p.x ? 'ew-resize' : 'ns-resize' }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = {
                points,
                index: i,
                start: screenToFlowPosition({ x: e.clientX, y: e.clientY }),
                moved: false,
              };
            }}
            onPointerMove={(e) => {
              const g = drag.current;
              if (!g) return;
              const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
              const axis =
                g.points[g.index].x === g.points[g.index + 1].x ? 'x' : 'y';
              const delta = pos[axis] - g.start[axis];
              if (!g.moved && Math.abs(delta) < 2) return;
              g.moved = true;
              const next = g.points.map((p) => ({ ...p }));
              const desired = next[g.index][axis] + delta;
              const neighbours = [next[g.index - 1], next[g.index + 2]];
              const nearby = neighbours
                .filter(
                  (point) =>
                    point &&
                    onGrid(point[axis]) &&
                    Math.abs(point[axis] - desired) < minimumJog,
                )
                .sort(
                  (a, b) =>
                    Math.abs(a[axis] - desired) - Math.abs(b[axis] - desired),
                )[0];
              const snapped = nearby?.[axis] ?? snap(desired);
              next[g.index][axis] = snapped;
              next[g.index + 1][axis] = snapped;
              if (!g.index)
                next.unshift(
                  a,
                  first,
                  elbow(first, next[0], !horizontal(sourceSide)),
                );
              if (g.index === g.points.length - 2)
                next.push(
                  elbow(last, next[next.length - 1], !horizontal(targetSide)),
                  last,
                  b,
                );
              setDraft(orthogonal(next));
            }}
            onLostPointerCapture={() => {
              drag.current = null;
              setDraft(undefined);
            }}
            onPointerUp={(e) => {
              if (!drag.current) return;
              if (drag.current.moved && draft)
                save({ ...route, bends: draft.slice(1, -1) });
              drag.current = null;
              setDraft(undefined);
              e.stopPropagation();
            }}
          />
        );
      })}
      {(['source', 'target'] as const).map((end) => {
        // Put the grip just outside the card, clear of its connection port.
        const anchor = end === 'source' ? a : b;
        const outward = stub(
          anchor,
          end === 'source' ? sourceSide : targetSide,
        );
        return (
          <circle
            key={end}
            data-route-end={end}
            className="route-grip nodrag nopan"
            cx={(anchor.x + outward.x) / 2}
            cy={(anchor.y + outward.y) / 2}
            r={6}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              endpointDrag.current = {
                end,
                start: { x: e.clientX, y: e.clientY },
              };
            }}
            onPointerMove={(e) => {
              const gesture = endpointDrag.current;
              if (
                gesture?.end !== end ||
                Math.hypot(
                  e.clientX - gesture.start.x,
                  e.clientY - gesture.start.y,
                ) < 4
              )
                return;
              const attachment = nearestAttachment(
                end,
                screenToFlowPosition({ x: e.clientX, y: e.clientY }),
              );
              if (attachment) setEndpoint({ end, attachment });
            }}
            onPointerUp={(e) => {
              const gesture = endpointDrag.current;
              if (gesture?.end !== end) return;
              if (
                Math.hypot(
                  e.clientX - gesture.start.x,
                  e.clientY - gesture.start.y,
                ) >= 4
              ) {
                const attachment = nearestAttachment(
                  end,
                  screenToFlowPosition({ x: e.clientX, y: e.clientY }),
                );
                const offsetKey =
                  end === 'source' ? 'sourceOffset' : 'targetOffset';
                if (
                  attachment &&
                  (attachment.side !== route[end] ||
                    attachment.offset !== route[offsetKey])
                )
                  save({
                    ...route,
                    [end]: attachment.side,
                    [offsetKey]: attachment.offset,
                  });
              }
              endpointDrag.current = null;
              setEndpoint(undefined);
              e.stopPropagation();
            }}
            onLostPointerCapture={() => {
              endpointDrag.current = null;
              setEndpoint(undefined);
            }}
          />
        );
      })}
    </g>
  );
}
export const edgeTypes = { routed: RoutedEdge };
