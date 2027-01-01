/** Draws relations as horizontal and vertical lines that go around the cards instead of across them. */

export type Point = { x: number; y: number }
export type Rect = Point & { width: number; height: number }
export type RouteRequest = { id: string; source: string; target: string; labelWidth: number }
export type EdgeRoute = { path: string; points: Point[]; label: Point }

type Side = 'left' | 'right' | 'top' | 'bottom'
type Port = { side: Side; at: Point; exit: Point }

/** Space between a card and the nearest line running along it, and between neighbouring lines. */
const CLEARANCE = 20
const TRACK = 12
const LABEL_HEIGHT = 20
const BEND_COST = 50
const CROSS_COST = 30
const SHARED_COST = 6
const BLOCKED_COST = 40
const CORNER = 8
/** Above this many cards the search would be felt, so lines take the direct way; sooner while a card is being dragged. */
const MAX_CARDS = 160
const MAX_CARDS_MOVING = 40

const horizontal = (side: Side): boolean => side === 'left' || side === 'right'
const centerX = (rect: Rect): number => rect.x + rect.width / 2
const centerY = (rect: Rect): number => rect.y + rect.height / 2

/** The two sides that face each other. */
function facingSides(from: Rect, to: Rect): [Side, Side] {
  const gap = 2 * CLEARANCE
  if (to.x >= from.x + from.width + gap) return ['right', 'left']
  if (from.x >= to.x + to.width + gap) return ['left', 'right']
  if (to.y >= from.y + from.height) return ['bottom', 'top']
  if (from.y >= to.y + to.height) return ['top', 'bottom']
  return ['right', 'right']
}

function portAt(rect: Rect, side: Side, along: number): Port {
  if (horizontal(side)) {
    const x = side === 'left' ? rect.x : rect.x + rect.width
    return { side, at: { x, y: along }, exit: { x: x + (side === 'left' ? -CLEARANCE : CLEARANCE), y: along } }
  }
  const y = side === 'top' ? rect.y : rect.y + rect.height
  return { side, at: { x: along, y }, exit: { x: along, y: y + (side === 'top' ? -CLEARANCE : CLEARANCE) } }
}

/** Gives every line its own place on the side of a card, ordered so that lines leaving together do not cross. */
function assignPorts(cards: ReadonlyMap<string, Rect>, edges: readonly RouteRequest[]): Map<string, [Port, Port]> {
  type End = { edge: RouteRequest; first: boolean; other: Rect }
  const sides = new Map<string, { rect: Rect; side: Side; ends: End[] }>()
  const add = (card: string, side: Side, end: End): void => {
    const key = `${side} ${card}`
    const entry = sides.get(key) ?? { rect: cards.get(card)!, side, ends: [] }
    entry.ends.push(end)
    sides.set(key, entry)
  }
  for (const edge of edges) {
    const from = cards.get(edge.source)!
    const to = cards.get(edge.target)!
    const [fromSide, toSide] = facingSides(from, to)
    add(edge.source, fromSide, { edge, first: true, other: to })
    add(edge.target, toSide, { edge, first: false, other: from })
  }
  const ports = new Map<string, [Port, Port]>(edges.map((edge) => [edge.id, [] as unknown as [Port, Port]]))
  for (const { rect, side, ends } of sides.values()) {
    const place = horizontal(side) ? centerY : centerX
    ends.sort((a, b) => place(a.other) - place(b.other) || (a.edge.id < b.edge.id ? -1 : 1))
    const length = horizontal(side) ? rect.height : rect.width
    const step = Math.min(24, (length - 24) / Math.max(1, ends.length))
    ends.forEach((end, index) => {
      const along = Math.round(place(rect) + (index - (ends.length - 1) / 2) * step)
      ports.get(end.edge.id)![end.first ? 0 : 1] = portAt(rect, side, along)
    })
  }
  return ports
}

const uniqueSorted = (values: number[]): number[] => [...new Set(values.map(Math.round))].sort((a, b) => a - b)

/** Binary heap of numbers ordered by a separate cost. */
class Queue {
  private readonly items: number[] = []
  private readonly costs: number[] = []
  get size(): number {
    return this.items.length
  }
  push(item: number, cost: number): void {
    let i = this.items.length
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.costs[parent] <= cost) break
      this.items[i] = this.items[parent]
      this.costs[i] = this.costs[parent]
      i = parent
    }
    this.items[i] = item
    this.costs[i] = cost
  }
  pop(): number {
    const top = this.items[0]
    const item = this.items.pop()!
    const cost = this.costs.pop()!
    const size = this.items.length
    if (size > 0) {
      let i = 0
      for (;;) {
        let child = 2 * i + 1
        if (child >= size) break
        if (child + 1 < size && this.costs[child + 1] < this.costs[child]) child++
        if (this.costs[child] >= cost) break
        this.items[i] = this.items[child]
        this.costs[i] = this.costs[child]
        i = child
      }
      this.items[i] = item
      this.costs[i] = cost
    }
    return top
  }
}

/** The lines a relation may follow: along every card, and through every port. */
class Grid {
  readonly xs: number[]
  readonly ys: number[]
  private readonly columns: Map<number, number>
  private readonly rows: Map<number, number>
  /** For each grid point: is the step to the right / down inside a card, and has a line already taken it. */
  private readonly blocked: [Uint8Array, Uint8Array]
  private readonly taken: [Uint8Array, Uint8Array]
  private readonly best: Float64Array
  private readonly previous: Int32Array

  constructor(cards: readonly Rect[], ports: readonly Port[]) {
    const tracks = cards.length <= 60 ? 3 : 2
    const xs: number[] = []
    const ys: number[] = []
    for (const card of cards) {
      for (let track = 0; track < tracks; track++) {
        const away = CLEARANCE + track * TRACK
        xs.push(card.x - away, card.x + card.width + away)
        ys.push(card.y - away, card.y + card.height + away)
      }
    }
    for (const { exit } of ports) {
      xs.push(exit.x)
      ys.push(exit.y)
    }
    this.xs = uniqueSorted(xs)
    this.ys = uniqueSorted(ys)
    this.columns = new Map(this.xs.map((x, index) => [x, index]))
    this.rows = new Map(this.ys.map((y, index) => [y, index]))
    const size = this.xs.length * this.ys.length
    this.blocked = [new Uint8Array(size), new Uint8Array(size)]
    this.taken = [new Uint8Array(size), new Uint8Array(size)]
    this.best = new Float64Array(size * 2)
    this.previous = new Int32Array(size * 2)
    const near = CLEARANCE / 2
    const width = this.xs.length
    for (const card of cards) {
      const left = card.x - near
      const right = card.x + card.width + near
      const top = card.y - near
      const bottom = card.y + card.height + near
      for (let row = 0; row < this.ys.length; row++) {
        const y = this.ys[row]
        for (let column = 0; column < width; column++) {
          const x = this.xs[column]
          if (y > top && y < bottom && x < right && (this.xs[column + 1] ?? x) > left) this.blocked[0][row * width + column] = 1
          if (x > left && x < right && y < bottom && (this.ys[row + 1] ?? y) > top) this.blocked[1][row * width + column] = 1
        }
      }
    }
  }

  private index(point: Point): number {
    return this.rows.get(Math.round(point.y))! * this.xs.length + this.columns.get(Math.round(point.x))!
  }

  /** Cheapest way between two ports, counting length, corners, crossings and shared lines. */
  find(from: Port, to: Port): Point[] {
    const { xs, ys, best, previous } = this
    const width = xs.length
    const start = this.index(from.exit)
    const goal = this.index(to.exit)
    const goalAxis = horizontal(to.side) ? 0 : 1
    const goalX = xs[goal % width]
    const goalY = ys[Math.floor(goal / width)]
    best.fill(Infinity)
    const queue = new Queue()
    const first = start * 2 + (horizontal(from.side) ? 0 : 1)
    best[first] = 0
    previous[first] = -1
    queue.push(first, 0)
    let last = -1
    while (queue.size > 0) {
      const state = queue.pop()
      const point = state >> 1
      const axis = state & 1
      if (point === goal && axis === goalAxis) {
        last = state
        break
      }
      const cost = best[state]
      const turned = point * 2 + (1 - axis)
      const column = point % width
      const row = (point - column) / width
      const rest = Math.abs(xs[column] - goalX) + Math.abs(ys[row] - goalY)
      if (cost + BEND_COST < best[turned]) {
        best[turned] = cost + BEND_COST
        previous[turned] = state
        queue.push(turned, best[turned] + rest)
      }
      for (const forward of [true, false]) {
        const next = axis === 0
          ? forward ? (column + 1 < width ? point + 1 : -1) : column > 0 ? point - 1 : -1
          : forward ? (row + 1 < ys.length ? point + width : -1) : row > 0 ? point - width : -1
        if (next < 0) continue
        const step = Math.min(point, next)
        const nextColumn = next % width
        const nextRow = (next - nextColumn) / width
        const length = Math.abs(xs[nextColumn] - xs[column]) + Math.abs(ys[nextRow] - ys[row])
        const crosses = this.taken[1 - axis][next] || this.taken[1 - axis][next - (axis === 0 ? width : 1)]
        const total = cost
          + length * (this.blocked[axis][step] ? BLOCKED_COST : this.taken[axis][step] ? SHARED_COST : 1)
          + (crosses ? CROSS_COST : 0)
        const nextState = next * 2 + axis
        if (total < best[nextState]) {
          best[nextState] = total
          previous[nextState] = state
          queue.push(nextState, total + Math.abs(xs[nextColumn] - goalX) + Math.abs(ys[nextRow] - goalY))
        }
      }
    }
    const visited: number[] = []
    for (let state = last; state >= 0; state = previous[state]) {
      if (visited[visited.length - 1] !== state >> 1) visited.push(state >> 1)
    }
    visited.reverse()
    for (let i = 1; i < visited.length; i++) {
      this.taken[Math.abs(visited[i] - visited[i - 1]) === 1 ? 0 : 1][Math.min(visited[i], visited[i - 1])] = 1
    }
    return visited.map((point) => ({ x: xs[point % width], y: ys[Math.floor(point / width)] }))
  }
}

/** Drops repeated points and points in the middle of a straight line. */
function corners(points: readonly Point[]): Point[] {
  const out: Point[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (last && last.x === point.x && last.y === point.y) continue
    const before = out[out.length - 2]
    if (before && ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))) out.pop()
    out.push(point)
  }
  return out
}

function roundedPath(points: readonly Point[]): string {
  let path = `M ${points[0].x},${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const before = points[i - 1]
    const corner = points[i]
    const after = points[i + 1]
    const inLength = Math.hypot(corner.x - before.x, corner.y - before.y)
    const outLength = Math.hypot(after.x - corner.x, after.y - corner.y)
    const radius = Math.min(CORNER, inLength / 2, outLength / 2)
    const enter = { x: corner.x - ((corner.x - before.x) / inLength) * radius, y: corner.y - ((corner.y - before.y) / inLength) * radius }
    const leave = { x: corner.x + ((after.x - corner.x) / outLength) * radius, y: corner.y + ((after.y - corner.y) / outLength) * radius }
    path += ` L ${enter.x},${enter.y} Q ${corner.x},${corner.y} ${leave.x},${leave.y}`
  }
  const end = points[points.length - 1]
  return `${path} L ${end.x},${end.y}`
}

function covered(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/** A place on the line where the text covers as little as possible of cards and other texts, preferring long horizontal parts. */
function placeLabel(points: readonly Point[], width: number, height: number, occupied: readonly Rect[]): Point {
  const parts = points.slice(1).map((end, index) => {
    const start = points[index]
    const flat = start.y === end.y
    const length = Math.abs(end.x - start.x) + Math.abs(end.y - start.y)
    return { start, end, score: length * (flat ? (length > width ? 3 : 1.5) : 1) }
  })
  parts.sort((a, b) => b.score - a.score)
  let best: Point | null = null
  let least = Infinity
  for (const { start, end } of parts) {
    for (const share of [0.5, 0.35, 0.65, 0.2, 0.8, 0.05, 0.95]) {
      const at = { x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share }
      const box = { x: at.x - width / 2 - 2, y: at.y - height / 2 - 1, width: width + 4, height: height + 2 }
      const cost = occupied.reduce((sum, other) => sum + covered(box, other), 0)
      if (cost === 0) return at
      if (cost < least) {
        least = cost
        best = at
      }
    }
  }
  return best ?? points[0]
}

/** Places for a few texts of another size than usual, such as in the overview where they are larger than the cards around them allow. */
export function placeLabels(
  cards: ReadonlyMap<string, Rect>,
  routes: ReadonlyMap<string, EdgeRoute>,
  texts: readonly { id: string; width: number }[],
  height: number
): Map<string, Point> {
  const occupied: Rect[] = [...cards.values()]
  const places = new Map<string, Point>()
  for (const { id, width } of texts) {
    const route = routes.get(id)
    if (!route) continue
    const at = placeLabel(route.points, width, height, occupied)
    occupied.push({ x: at.x - width / 2, y: at.y - height / 2, width, height })
    places.set(id, at)
  }
  return places
}

/** A relation from a class to itself leaves on the right and comes back at the top. */
function loopPoints(rect: Rect, index: number): Point[] {
  const away = CLEARANCE + index * TRACK
  const x = rect.x + rect.width
  return [
    { x, y: rect.y + 24 + index * TRACK },
    { x: x + away, y: rect.y + 24 + index * TRACK },
    { x: x + away, y: rect.y - away },
    { x: x - 32 - index * TRACK, y: rect.y - away },
    { x: x - 32 - index * TRACK, y: rect.y }
  ]
}

function directPoints(from: Port, to: Port): Point[] {
  if (horizontal(from.side)) {
    const x = Math.round((from.exit.x + to.exit.x) / 2)
    return [from.at, { x, y: from.at.y }, { x, y: to.at.y }, to.at]
  }
  const y = Math.round((from.exit.y + to.exit.y) / 2)
  return [from.at, { x: from.at.x, y }, { x: to.at.x, y }, to.at]
}

export function routeEdges(
  cards: ReadonlyMap<string, Rect>,
  requests: readonly RouteRequest[],
  moving = false
): Map<string, EdgeRoute> {
  const known = requests.filter((edge) => cards.has(edge.source) && cards.has(edge.target))
  const between = known.filter((edge) => edge.source !== edge.target)
  const ports = assignPorts(cards, between)
  const grid = cards.size <= (moving ? MAX_CARDS_MOVING : MAX_CARDS) ? new Grid([...cards.values()], [...ports.values()].flat()) : null
  const lines = new Map<string, Point[]>()
  // Short relations have the least room to move, so they choose first.
  const length = (edge: RouteRequest): number => {
    const [from, to] = ports.get(edge.id)!
    return Math.abs(from.exit.x - to.exit.x) + Math.abs(from.exit.y - to.exit.y)
  }
  for (const edge of [...between].sort((a, b) => length(a) - length(b) || (a.id < b.id ? -1 : 1))) {
    const [from, to] = ports.get(edge.id)!
    lines.set(edge.id, corners(grid ? [from.at, ...grid.find(from, to), to.at] : directPoints(from, to)))
  }
  const loops = new Map<string, number>()
  for (const edge of known) {
    if (edge.source !== edge.target) continue
    const index = loops.get(edge.source) ?? 0
    loops.set(edge.source, index + 1)
    lines.set(edge.id, loopPoints(cards.get(edge.source)!, index))
  }
  const occupied: Rect[] = [...cards.values()]
  const routes = new Map<string, EdgeRoute>()
  for (const edge of known) {
    const points = lines.get(edge.id)!
    const label = placeLabel(points, edge.labelWidth, LABEL_HEIGHT, occupied)
    occupied.push({ x: label.x - edge.labelWidth / 2, y: label.y - LABEL_HEIGHT / 2, width: edge.labelWidth, height: LABEL_HEIGHT })
    routes.set(edge.id, { path: roundedPath(points), points, label })
  }
  return routes
}
