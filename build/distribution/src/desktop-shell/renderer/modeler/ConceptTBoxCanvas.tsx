import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Database, Diamond, Layers, ShieldCheck } from 'lucide-react'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import {
  TBOX_NODE_WIDTH,
  autoLayoutConceptScene,
  diffBadgeClass,
  diffBadgeLabel,
  estimateNodeHeight,
  formatCardinality,
  type ConceptEdge,
  type ConceptNode
} from './modeler-types'
import { placeLabels, routeEdges, type EdgeRoute, type Point, type Rect } from './edge-router'

type ClassNodeData = {
  concept: ConceptNode
  chinese: boolean
}

type ConceptFlowNode = Node<ClassNodeData, 'entityClass' | 'reifiedRelation'>

type ConceptFlowEdgeData = {
  edge: ConceptEdge
  route: EdgeRoute
  title: string
  color: string
  /** Belongs to the selected class or is selected itself. */
  strong: boolean
  faded: boolean
  /** Makes up for the zoom, which would leave lines and names too small to see. */
  scale: number
  /** Where the name goes in the overview. */
  name?: Point
}

type ConceptFlowEdge = Edge<ConceptFlowEdgeData, 'conceptRelation'>

/** Below this zoom the details are too small to read, so cards show only their name. */
const OVERVIEW_ZOOM = 0.6

/** Still about one pixel wide when the whole model is in view. */
const OVERVIEW_BORDER = { borderWidth: 4 }

function useOverview(): boolean {
  return useStore(state => state.transform[2] < OVERVIEW_ZOOM)
}

/** The class name in letters that stay readable when the whole model is in view. */
function OverviewName({ concept }: { concept: ConceptNode }): React.JSX.Element {
  const name = concept.label.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  const longest = Math.max(...name.split(/\s+/).map(word => word.length))
  const cjk = /[\u2e80-\uffff]/.test(name)
  const size = Math.round(Math.max(20, Math.min(34, (cjk ? 210 : 360) / Math.max(1, cjk ? Math.min(6, longest) : longest))))
  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden px-4 text-center">
      <span
        className={`line-clamp-3 break-words font-semibold leading-tight ${concept.diffStatus === 'REMOVED' ? 'line-through' : ''}`}
        style={{ fontSize: size }}
      >
        {name}
      </span>
    </div>
  )
}

function cardBorderClass(status: ConceptNode['diffStatus'], selected: boolean, reified: boolean): string {
  if (status === 'REMOVED') {
    return `border-2 border-dashed border-destructive/75 opacity-65 ${selected ? 'ring-2 ring-destructive/40' : ''}`
  }
  if (status === 'ADDED') {
    return `border-emerald-500/70 ${selected ? 'ring-2 ring-emerald-500/40' : ''}`
  }
  if (status === 'MODIFIED') {
    return `border-amber-500/70 ${selected ? 'ring-2 ring-amber-500/40' : ''}`
  }
  if (reified) {
    return `border-2 border-indigo-500 dark:border-indigo-400 ${selected ? 'ring-4 ring-indigo-500/40' : ''}`
  }
  return selected ? 'border-blue-600 ring-4 ring-blue-500/30 dark:border-blue-400' : 'border-slate-400 dark:border-slate-500'
}

function NodeHeaderBadges({ concept, chinese }: { concept: ConceptNode; chinese: boolean }): React.JSX.Element {
  const diffLabel = diffBadgeLabel(concept.diffStatus, chinese)
  const hasLens = concept.mappingBadge.sourceTypes.includes('ONTOP_LENS')
  const hasBase = concept.mappingBadge.sourceTypes.includes('BASE_TABLE')

  return (
    <div className="flex flex-wrap items-center gap-1 pt-1">
      {concept.mappingBadge.mappingCount > 0 ? (
        <span
          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-medium ${
            hasLens
              ? 'border-sky-500/40 bg-sky-500/12 text-sky-700 dark:text-sky-300'
              : 'border-border bg-muted text-muted-foreground'
          }`}
        >
          {hasLens ? <Layers size={9} /> : <Database size={9} />}
          {hasLens && hasBase
            ? `${concept.mappingBadge.mappingCount} · Lens/Table`
            : hasLens
              ? `${concept.mappingBadge.mappingCount} · Lens`
              : `${concept.mappingBadge.mappingCount} · Table`}
        </span>
      ) : (
        <span className="rounded border border-dashed border-border px-1.5 py-0.5 text-[9px] text-muted-foreground">
          {chinese ? '未映射' : 'Unmapped'}
        </span>
      )}
      {concept.shaclShapeIris.length > 0 ? (
        <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700 dark:text-emerald-300">
          <ShieldCheck size={9} />
          SHACL
        </span>
      ) : null}
      {diffLabel ? (
        <span className={`ml-auto rounded border px-1 py-0.5 text-[9px] font-semibold ${diffBadgeClass(concept.diffStatus)}`}>
          {diffLabel}
        </span>
      ) : null}
    </div>
  )
}

function EntityClassNode({ data, selected }: NodeProps<ConceptFlowNode>): React.JSX.Element {
  const { concept, chinese } = data
  const overview = useOverview()
  const visibleAttrs = concept.attributes.slice(0, 4)
  const extraCount = Math.max(0, concept.attributes.length - visibleAttrs.length)

  return (
    <div
      data-tbox-node={concept.iri}
      data-tbox-kind="ENTITY_CLASS"
      data-diff-status={concept.diffStatus}
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm ${cardBorderClass(concept.diffStatus, Boolean(selected), false)}`}
      style={overview ? OVERVIEW_BORDER : undefined}
    >
      <Handle type="target" position={Position.Left} isConnectable={true} className="!h-2.5 !w-2.5 !border-background !bg-muted-foreground hover:!bg-primary" />
      {overview ? <OverviewName concept={concept} /> : (
      <>
      <div className="border-b border-border/70 bg-muted/40 px-3 py-1.5">
        <div className="truncate font-mono text-[9px] text-muted-foreground">{concept.prefixedName}</div>
        <div className={`truncate text-[13px] font-semibold leading-tight ${concept.diffStatus === 'REMOVED' ? 'line-through' : ''}`}>
          {concept.label}
        </div>
      </div>
      <div className="flex flex-1 flex-col justify-between px-3 py-1.5">
        {visibleAttrs.length > 0 ? (
          <div className="space-y-0.5">
            {visibleAttrs.map(attr => {
              const card = formatCardinality(attr.minCount, attr.maxCount)
              return (
                <div key={attr.propertyIri} className="flex items-center gap-1.5 text-[10px]">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${attr.mapped ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
                  <span className="truncate font-medium">{attr.label}</span>
                  <span className="ml-auto shrink-0 font-mono text-[9px] text-muted-foreground">
                    {attr.datatypeLabel.replace('xsd:', '')}{card ? ` [${card}]` : ''}
                  </span>
                </div>
              )
            })}
            {extraCount > 0 ? (
              <div className="text-[9px] text-muted-foreground">
                +{extraCount} {chinese ? '更多属性' : 'more'}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="truncate text-[10px] text-muted-foreground">
            {concept.description || (chinese ? '无数据属性' : 'No data attributes')}
          </div>
        )}
        <NodeHeaderBadges concept={concept} chinese={chinese} />
      </div>
      </>
      )}
      <Handle type="source" position={Position.Right} isConnectable={true} className="!h-2.5 !w-2.5 !border-background !bg-primary hover:!scale-125" />
    </div>
  )
}

function ReifiedRelationNode({ data, selected }: NodeProps<ConceptFlowNode>): React.JSX.Element {
  const { concept, chinese } = data
  const overview = useOverview()
  const visibleAttrs = concept.attributes.slice(0, 3)

  return (
    <div
      data-tbox-node={concept.iri}
      data-tbox-kind="REIFIED_RELATION_CLASS"
      data-diff-status={concept.diffStatus}
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-lg bg-card p-[2px] text-card-foreground shadow-sm border ${cardBorderClass(concept.diffStatus, Boolean(selected), true)}`}
      style={overview ? OVERVIEW_BORDER : undefined}
    >
      <Handle type="target" position={Position.Left} isConnectable={true} className="!h-2.5 !w-2.5 !border-background !bg-indigo-500 hover:!scale-125" />
      <div className="flex h-full w-full flex-col overflow-hidden rounded-md border border-indigo-500/35">
        {overview ? <OverviewName concept={concept} /> : (
        <>
        <div className="flex items-center gap-1.5 border-b border-indigo-500/25 bg-indigo-500/12 px-2.5 py-1.5">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-indigo-500/50 bg-background text-indigo-600 dark:text-indigo-300">
            <Diamond size={11} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[9px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
              {chinese ? '多元关系' : 'N-ary Relation'}
            </div>
            <div className={`truncate text-[12px] font-semibold leading-tight ${concept.diffStatus === 'REMOVED' ? 'line-through' : ''}`}>
              {concept.label}
            </div>
          </div>
        </div>
        <div className="flex flex-1 flex-col justify-between px-2.5 py-1.5">
          {visibleAttrs.length > 0 ? (
            <div className="space-y-0.5">
              {visibleAttrs.map(attr => {
                const card = formatCardinality(attr.minCount, attr.maxCount)
                return (
                  <div key={attr.propertyIri} className="flex items-center gap-1 text-[10px]">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${attr.mapped ? 'bg-indigo-500' : 'bg-muted-foreground/40'}`} />
                    <span className="truncate">{attr.label}</span>
                    <span className="ml-auto shrink-0 font-mono text-[9px] text-muted-foreground">
                      {card || attr.datatypeLabel.replace('xsd:', '')}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="truncate text-[10px] text-muted-foreground">{concept.prefixedName}</div>
          )}
          <NodeHeaderBadges concept={concept} chinese={chinese} />
        </div>
        </>
        )}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={true} className="!h-2.5 !w-2.5 !border-background !bg-indigo-500 hover:!scale-125" />
    </div>
  )
}

function edgeTitle(edge: ConceptEdge, chinese: boolean): string {
  const card = formatCardinality(edge.minCount, edge.maxCount)
  return `${edge.edgeKind === 'SUBCLASS_OF' ? (chinese ? '继承' : 'is a') : edge.label}${card ? ` [${card}]` : ''}`
}

/** Narrower than the space between two columns of cards; the full name is in the tooltip. */
const MAX_LABEL_WIDTH = 156

/** Close enough to keep labels apart before they are drawn. */
function labelWidth(title: string): number {
  let width = 30
  for (const char of title) width += char.charCodeAt(0) > 0x2e80 ? 12 : 6.8
  return Math.min(MAX_LABEL_WIDTH, width)
}

function edgeColor(edge: ConceptEdge, strong: boolean, dark: boolean): string {
  if (edge.diffStatus === 'REMOVED') return '#ef4444'
  if (edge.diffStatus === 'ADDED') return '#10b981'
  if (edge.diffStatus === 'MODIFIED') return '#f59e0b'
  if (strong) return dark ? '#60a5fa' : '#2563eb'
  if (edge.edgeKind === 'REIFIED_ROLE') return dark ? '#a5b4fc' : '#6366f1'
  return dark ? '#a8b3c4' : '#56637a'
}

function ConceptRelationEdge({ id, data, selected, markerEnd }: EdgeProps<ConceptFlowEdge>): React.JSX.Element | null {
  const overview = useOverview()
  if (!data) return null
  const { edge, route, title, color, strong, faded, scale, name } = data
  const at = name ?? route.label
  const isSubclass = edge.edgeKind === 'SUBCLASS_OF'
  const isRole = edge.edgeKind === 'REIFIED_ROLE'
  const status = edge.diffStatus

  return (
    <>
      <g>
        <title>{title}</title>
        <BaseEdge
          id={id}
          path={route.path}
          interactionWidth={14}
          markerEnd={markerEnd}
          style={{
            stroke: color,
            strokeWidth: (selected ? 2.8 : strong ? 2.2 : 1.5) * scale,
            strokeDasharray: status === 'REMOVED' || isSubclass ? `${6 * scale} ${4 * scale}` : undefined,
            opacity: faded ? 0.18 : status === 'REMOVED' ? 0.65 : 1
          }}
        />
      </g>
      {title && !faded && (overview ? name : true) ? (
        <EdgeLabelRenderer>
          <div
            data-tbox-edge={edge.id}
            title={title}
            data-diff-status={status}
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${at.x}px,${at.y}px)${name ? ` scale(${scale})` : ''}`,
              zIndex: strong ? 1 : undefined,
              pointerEvents: 'all',
              maxWidth: MAX_LABEL_WIDTH
            }}
            className={`nodrag nopan inline-flex items-center gap-1 border bg-card font-medium whitespace-nowrap ${name ? 'rounded px-1 text-[11px] leading-[15px]' : 'rounded-full px-2 py-px text-xs'} ${
              status === 'REMOVED'
                ? 'border-destructive/60 text-destructive line-through'
                : status === 'ADDED'
                  ? 'border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                  : selected
                    ? 'border-blue-600 text-blue-700 dark:border-blue-400 dark:text-blue-300'
                    : isRole
                      ? 'border-indigo-400 text-indigo-700 dark:text-indigo-300'
                      : strong
                        ? 'border-blue-400 text-blue-700 dark:border-blue-500 dark:text-blue-300'
                        : 'border-slate-400/70 text-foreground dark:border-slate-500'
            }`}
          >
            {!isSubclass && !name ? (
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${edge.mapped ? 'bg-emerald-500' : 'bg-muted-foreground/45'}`} />
            ) : null}
            <span className="truncate">{name ? title.replace(/ \[[^\]]*\]$/, '') : title}</span>
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
}

const nodeTypes = {
  entityClass: EntityClassNode,
  reifiedRelation: ReifiedRelationNode
}

const edgeTypes = {
  conceptRelation: ConceptRelationEdge
}

function CanvasHint({ chinese }: { chinese: boolean }): React.JSX.Element {
  const overview = useOverview()
  return (
    <Panel position="bottom-right" className="pointer-events-none rounded border border-border/70 bg-card/85 px-2 py-0.5 text-xs text-muted-foreground backdrop-blur-xs">
      {overview
        ? chinese ? '鼠标移到卡片或线上看关系名，滚轮放大看属性' : 'Point at a card or a line for relation names, scroll to zoom in for attributes'
        : chinese ? '从卡片边上的圆点拖到另一个类，可新建关系' : 'Drag from the dot on a card to another class to add a relation'}
    </Panel>
  )
}

function FitOnLayoutChange({ triggerKey }: { triggerKey: string }): null {
  const { fitView } = useReactFlow()
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      void fitView({ padding: 0.06, minZoom: 0.25, maxZoom: 1.05, duration: 0 })
    })
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.06, minZoom: 0.25, maxZoom: 1.05, duration: 0 })
    }, 120)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [fitView, triggerKey])
  return null
}

export function ConceptTBoxCanvas({
  nodes: conceptNodes,
  edges: conceptEdges,
  layout: savedLayout,
  selectedNodeIri,
  selectedEdgeId,
  showRemoved,
  chinese,
  layoutSeq,
  onSelectNode,
  onSelectEdge,
  onNodeMoved,
  onConnectRequest,
  onDeleteSelected
}: {
  nodes: ConceptNode[]
  edges: ConceptEdge[]
  layout: Record<string, { x: number; y: number }>
  selectedNodeIri: string | null
  selectedEdgeId: string | null
  showRemoved: boolean
  chinese: boolean
  layoutSeq: number
  onSelectNode: (iri: string) => void
  onSelectEdge: (edgeId: string) => void
  onNodeMoved: (iri: string, pos: { x: number; y: number }) => void
  onConnectRequest?: (sourceIri: string, targetIri: string) => void
  onDeleteSelected?: () => void
}): React.JSX.Element {
  const dark = useDocumentDarkTheme()

  useEffect(() => {
    if (!onDeleteSelected) return
    const handleKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Delete' && ev.key !== 'Backspace') return
      if (!selectedNodeIri && !selectedEdgeId) return
      const target = ev.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('.monaco-editor') ||
          target.closest('[role="dialog"]'))
      ) {
        return
      }
      ev.preventDefault()
      onDeleteSelected()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onDeleteSelected, selectedEdgeId, selectedNodeIri])

  const handleConnect = (conn: Connection): void => {
    if (!onConnectRequest || !conn.source || !conn.target || conn.source === conn.target) return
    onConnectRequest(conn.source, conn.target)
  }

  const visibleNodes = useMemo(
    () => (showRemoved ? conceptNodes : conceptNodes.filter(n => n.diffStatus !== 'REMOVED')),
    [conceptNodes, showRemoved]
  )
  const visibleNodeIds = useMemo(() => new Set(visibleNodes.map(n => n.iri)), [visibleNodes])
  const visibleEdges = useMemo(
    () =>
      conceptEdges.filter(
        e =>
          visibleNodeIds.has(e.source) &&
          visibleNodeIds.has(e.target) &&
          (showRemoved || e.diffStatus !== 'REMOVED')
      ),
    [conceptEdges, showRemoved, visibleNodeIds]
  )

  const computedLayout = useMemo(
    () => autoLayoutConceptScene(visibleNodes, visibleEdges),
    [visibleNodes, visibleEdges, layoutSeq]
  )

  // The card being dragged; its place is saved when it is dropped.
  const [moving, setMoving] = useState<{ iri: string; x: number; y: number } | null>(null)
  const handleNodesChange = useCallback((changes: NodeChange<ConceptFlowNode>[]) => {
    for (const change of changes) {
      if (change.type === 'position' && change.dragging && change.position) {
        setMoving({ iri: change.id, x: change.position.x, y: change.position.y })
      }
    }
  }, [])

  const restingNodes: ConceptFlowNode[] = useMemo(
    () =>
      visibleNodes.map(concept => ({
        id: concept.iri,
        type: concept.nodeKind === 'REIFIED_RELATION_CLASS' ? 'reifiedRelation' : 'entityClass',
        data: { concept, chinese },
        position: savedLayout[concept.iri] ?? computedLayout[concept.iri] ?? { x: 40, y: 40 },
        width: TBOX_NODE_WIDTH,
        height: estimateNodeHeight(concept),
        selected: selectedNodeIri === concept.iri,
        ariaLabel: concept.label
      })),
    [chinese, computedLayout, savedLayout, selectedNodeIri, visibleNodes]
  )
  const flowNodes = useMemo(
    () =>
      moving
        ? restingNodes.map(node => (node.id === moving.iri ? { ...node, position: { x: moving.x, y: moving.y } } : node))
        : restingNodes,
    [moving, restingNodes]
  )

  // What the pointer is on. Its relations stand out while the others step back.
  const [hovered, setHovered] = useState<string | null>(null)
  // In steps, so that not every turn of the wheel draws all lines again.
  const [zoom, setZoom] = useState(1)

  const cards = useMemo(
    () => new Map<string, Rect>(flowNodes.map(node => [node.id, { ...node.position, width: node.width ?? 0, height: node.height ?? 0 }])),
    [flowNodes]
  )
  const routes = useMemo(
    () =>
      routeEdges(
        cards,
        visibleEdges.map(edge => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          labelWidth: labelWidth(edgeTitle(edge, chinese))
        })),
        moving !== null
      ),
    [cards, chinese, moving, visibleEdges]
  )

  const isStrong = useCallback(
    (edge: ConceptEdge): boolean =>
      hovered !== null
        ? [edge.id, edge.source, edge.target].includes(hovered)
        : [edge.id, edge.source, edge.target].some(id => id === selectedEdgeId || id === selectedNodeIri),
    [hovered, selectedEdgeId, selectedNodeIri]
  )
  const names = useMemo(
    () =>
      zoom < OVERVIEW_ZOOM
        ? placeLabels(
            cards,
            routes,
            visibleEdges.filter(isStrong).map(edge => ({ id: edge.id, width: (labelWidth(edgeTitle({ ...edge, minCount: null, maxCount: null }, chinese)) - 18) / zoom })),
            17 / zoom
          )
        : new Map<string, Point>(),
    [cards, chinese, isStrong, routes, visibleEdges, zoom]
  )

  const flowEdges: ConceptFlowEdge[] = useMemo(
    () =>
      visibleEdges.flatMap(edge => {
        const route = routes.get(edge.id)
        if (!route) return []
        const selected = selectedEdgeId === edge.id
        const strong = isStrong(edge)
        const color = edgeColor(edge, strong, dark)
        return [{
          id: edge.id,
          source: edge.source,
          target: edge.target,
          type: 'conceptRelation' as const,
          data: { edge, route, title: edgeTitle(edge, chinese), color, strong, faded: hovered !== null && !strong, scale: 1 / zoom, name: names.get(edge.id) },
          selected,
          markerEnd: {
            type: edge.edgeKind === 'SUBCLASS_OF' ? MarkerType.Arrow : MarkerType.ArrowClosed,
            width: 13,
            height: 13,
            color
          }
        }]
      }).sort((a, b) => Number(a.data.strong) - Number(b.data.strong)), // later lines are drawn on top
    [chinese, dark, hovered, isStrong, names, routes, selectedEdgeId, visibleEdges, zoom]
  )

  return (
    <div className="relative h-full min-h-[280px] w-full flex-1" data-tbox-canvas="">
      <ReactFlow
        style={{ width: '100%', height: '100%' }}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodes={flowNodes}
        edges={flowEdges}
        fitView
        fitViewOptions={{ minZoom: 0.25, maxZoom: 1.05, padding: 0.06 }}
        minZoom={0.25}
        nodesConnectable={Boolean(onConnectRequest)}
        onConnect={handleConnect}
        onNodeClick={(_ev, node) => onSelectNode(node.id)}
        onEdgeClick={(_ev, edge) => onSelectEdge(edge.id)}
        onNodeMouseEnter={(_ev, node) => setHovered(node.id)}
        onNodeMouseLeave={() => setHovered(null)}
        onEdgeMouseEnter={(_ev, edge) => setHovered(edge.id)}
        onEdgeMouseLeave={() => setHovered(null)}
        onMove={(_ev, viewport) => setZoom(Math.min(1, Math.round(viewport.zoom * 20) / 20))}
        onNodesChange={handleNodesChange}
        onNodeDragStop={(_ev, node) => {
          onNodeMoved(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) })
          setMoving(null)
        }}
        colorMode={dark ? 'dark' : 'light'}
        className="bg-muted/25"
      >
        <FitOnLayoutChange triggerKey={`${visibleNodes.length}:${visibleEdges.length}:${layoutSeq}`} />
        <Background gap={20} size={1} color="var(--muted-foreground)" className="opacity-25" />
        <Controls showInteractive={false} position="bottom-left" />
        <CanvasHint chinese={chinese} />
      </ReactFlow>
      {visibleNodes.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {chinese
            ? '当前本体尚无概念类。可点击上方「新建实体类」或「新建多元关系」开始建模。'
            : 'No ontology classes declared yet. Use New Entity Class or New N-ary Relation above to begin.'}
        </div>
      ) : null}
    </div>
  )
}
