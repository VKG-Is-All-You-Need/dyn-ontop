import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Database,
  Diamond,
  Eye,
  EyeOff,
  FileDiff,
  GitBranch,
  Layers,
  LayoutGrid,
  Link2,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useOntologyDrafts } from '../common/use-ontology-drafts'
import type { Request } from '../OntologyWorkspace'
import type { WorkbenchContextCapsule } from '../context-bus/workbench-context-bus'
import {
  AutoIriInput,
  deriveIriLocalSlug,
  ensureUniqueIri,
  resolveNamespaceAndPrefix
} from '../common/AutoIriInput'
import { useOntologyWorkbenchRoute } from '../ontology-ui-bridge'
import { ConceptInspector } from './ConceptInspector'
import { ConceptTBoxCanvas } from './ConceptTBoxCanvas'
import { ModelerDiffDrawer } from './ModelerDiffDrawer'
import {
  defaultBaseNamespace,
  diffBadgeClass,
  diffBadgeLabel,
  autoLayoutConceptScene,
  type ConceptGraphScene,
  type ModelerDiffPayload,
  type ModelerValidationResult,
  type RelationCatalogPayload
} from './modeler-types'

export function OntologyModelerPane({
  projectId,
  projectName,
  request,
  chinese,
  graphAvailable,
  onSendCapsule,
  onExploreInstances
}: {
  projectId: string
  projectName: string
  request: Request
  chinese: boolean
  graphAvailable: boolean
  onSendCapsule?: (capsule: WorkbenchContextCapsule, instruction: string) => Promise<void>
  onExploreInstances: (iri: string, label: string) => void
}): React.JSX.Element {
  const t = useCallback((en: string, zh: string): string => (chinese ? zh : en), [chinese])
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(1100)

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const update = (): void => {
      const next = Math.round(el.getBoundingClientRect().width)
      if (next > 0) setContainerWidth(next)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isWide = containerWidth >= 980

  const [scene, setScene] = useState<ConceptGraphScene | null>(null)
  const [catalog, setCatalog] = useState<RelationCatalogPayload | null>(null)
  const [validation, setValidation] = useState<ModelerValidationResult | null>(null)
  const [diffPayload, setDiffPayload] = useState<ModelerDiffPayload | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [createMode, setCreateMode] = useState<'class' | 'reified' | 'edge' | 'subclass' | null>(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const layoutTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (layoutTimerRef.current !== null) window.clearTimeout(layoutTimerRef.current)
    }
  }, [])

  const [newName, setNewName] = useState('')
  const [newIri, setNewIri] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [edgeSource, setEdgeSource] = useState('')
  const [edgeTarget, setEdgeTarget] = useState('')
  const [edgeCard, setEdgeCard] = useState('0..*')

  const [assetFilter, setAssetFilter] = useState('')
  const [selectedNodeIri, setSelectedNodeIri] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [showRemoved, setShowRemoved] = useState(true)
  const [layout, setLayout] = useState<Record<string, { x: number; y: number }>>({})
  const [layoutSeq, setLayoutSeq] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const loadAll = useCallback(async () => {
    setBusy(true)
    try {
      // Tables come from the database and take longer; the model does not wait for them.
      const tables = (request('modeler-catalog') as unknown as Promise<RelationCatalogPayload>).then(result => {
        if (result.ok) setCatalog(result)
      })
      const sceneRes = (await request('modeler-scene')) as unknown as ConceptGraphScene
      if (sceneRes.ok) {
        setScene(sceneRes)
        setLayout(sceneRes.layout ?? {})
        setSelectedNodeIri(prev =>
          prev && sceneRes.nodes.some(n => n.iri === prev)
            ? prev
            : sceneRes.nodes[0]?.iri ?? null
        )
      } else {
        setNotice({ kind: 'err', text: sceneRes.message ?? t('Could not load ontology TBox.', '无法读取本体。') })
      }
      void tables
    } finally {
      setBusy(false)
    }
  }, [request, t])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // Another page can ask for one class to be shown.
  const route = useOntologyWorkbenchRoute(projectId)
  const shownRouteRef = useRef(0)
  useEffect(() => {
    const iri = route?.focusClass
    if (!iri || !scene || shownRouteRef.current === route.seq || !scene.nodes.some(node => node.iri === iri)) return
    shownRouteRef.current = route.seq
    setSelectedNodeIri(iri)
    setSelectedEdgeId(null)
  }, [route, scene])

  // An agent can stage a draft, or the draft can be published, while this page is open.
  const { drafts, publishedSeq } = useOntologyDrafts(projectId)
  const seenRef = useRef({ publishedSeq, revision: '' })
  useEffect(() => {
    if (!scene || busy) return
    const revision = drafts?.revision ?? ''
    const seen = seenRef.current
    seenRef.current = { publishedSeq, revision }
    const known = revision.split('|')[0] ?? ''
    if (seen.publishedSeq !== publishedSeq || (seen.revision !== revision && known !== scene.draftRevision)) {
      void loadAll()
    }
  }, [busy, drafts?.revision, loadAll, publishedSeq, scene])

  const applyOps = useCallback(
    async (ops: Record<string, unknown>[]) => {
      setBusy(true)
      setNotice(null)
      try {
        const res = (await request('modeler-apply-ops', { ops, layout })) as unknown as ConceptGraphScene
        if (res.ok) {
          setScene(res)
          setValidation(null)
          if (res.nodes.length > 0 && !res.nodes.some(n => n.iri === selectedNodeIri)) {
            setSelectedNodeIri(res.nodes[0].iri)
          }
          setNotice({ kind: 'ok', text: t('Staged in draft (.dyontop/modeler).', '已保存到草稿。') })
        } else {
          setNotice({ kind: 'err', text: res.message ?? t('Could not stage edit.', '保存失败。') })
        }
      } finally {
        setBusy(false)
      }
    },
    [layout, request, selectedNodeIri, t]
  )

  const saveRaw = useCallback(
    async (role: 'ontology' | 'mapping' | 'shapes', content: string) => {
      setBusy(true)
      setNotice(null)
      try {
        const res = (await request('modeler-save-raw', { role, content })) as unknown as ConceptGraphScene
        if (res.ok) {
          setScene(res)
          setValidation(null)
          setNotice({ kind: 'ok', text: t('Raw draft validated and staged.', '已保存到草稿。') })
        } else {
          setNotice({ kind: 'err', text: res.message ?? t('Raw draft failed syntax validation.', '语法有误，没有保存。') })
        }
      } finally {
        setBusy(false)
      }
    },
    [request, t]
  )

  const runValidate = useCallback(async () => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('modeler-validate')) as unknown as ModelerValidationResult
      setValidation(res)
      if (res.ok) {
        setNotice({
          kind: res.valid ? 'ok' : 'err',
          text: res.valid
            ? t(
                `Valid (${res.warningCount} warning(s)${res.onlineValidated ? ', Ontop engine verified' : ''}).`,
                `检查通过（${res.warningCount} 条警告${res.onlineValidated ? '' : ''}）。`
              )
            : t(
                `Found ${res.errorCount} error(s) and ${res.warningCount} warning(s).`,
                `发现 ${res.errorCount} 个错误、${res.warningCount} 条警告。`
              )
        })
      }
    } finally {
      setBusy(false)
    }
  }, [request, t])

  const openDiff = useCallback(async () => {
    setBusy(true)
    try {
      const res = (await request('modeler-diff')) as unknown as ModelerDiffPayload
      if (res.ok) {
        setDiffPayload(res)
        setDiffOpen(true)
      }
    } finally {
      setBusy(false)
    }
  }, [request])

  const handleDiscard = useCallback(async () => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await request('modeler-discard')
      if (res.ok) {
        setValidation(null)
        setNotice({ kind: 'ok', text: t('Staged draft discarded.', '修改已丢弃。') })
        await loadAll()
      }
    } finally {
      setBusy(false)
    }
  }, [loadAll, request, t])

  function saveLayoutSoon(next: Record<string, { x: number; y: number }>): void {
    if (layoutTimerRef.current !== null) window.clearTimeout(layoutTimerRef.current)
    layoutTimerRef.current = window.setTimeout(() => {
      layoutTimerRef.current = null
      void request('modeler-apply-ops', { layout: next }).catch(() => {})
    }, 600)
  }

  function handleNodeMoved(iri: string, pos: { x: number; y: number }): void {
    setLayout(prev => {
      const next = { ...prev, [iri]: pos }
      saveLayoutSoon(next)
      return next
    })
  }

  /** Places every class again and remembers it, so the page looks the same when it is reopened. */
  function tidyUp(): void {
    if (!scene) return
    const next = autoLayoutConceptScene(scene.nodes, scene.edges)
    setLayout(next)
    setLayoutSeq(seq => seq + 1)
    saveLayoutSoon(next)
  }

  function handleConnectRequest(sourceIri: string, targetIri: string): void {
    const { namespace } = resolveNamespaceAndPrefix(scene?.prefixes, defaultBaseNamespace(scene?.prefixes ?? {}))
    const nsClean = namespace.endsWith('#') || namespace.endsWith('/') ? namespace : `${namespace}#`
    setCreateMode('edge')
    setNewName('')
    setNewDesc('')
    setNewIri(`${nsClean}relatedTo`)
    setEdgeSource(sourceIri)
    setEdgeTarget(targetIri)
    setEdgeCard('0..*')
  }

  async function confirmDeleteSelected(): Promise<void> {
    setDeleteConfirmOpen(false)
    if (selectedEdgeId && scene) {
      const edge = scene.edges.find(e => e.id === selectedEdgeId)
      if (!edge) return
      if (edge.edgeKind === 'SUBCLASS_OF') {
        const src = scene.nodes.find(n => n.iri === edge.source)
        if (!src) return
        await applyOps([
          {
            op: 'UPSERT_CLASS',
            iri: src.iri,
            nodeKind: src.nodeKind,
            label: src.label,
            description: src.description ?? '',
            superClassIris: (src.superClassIris ?? []).filter(x => x !== edge.target)
          }
        ])
      } else {
        await applyOps([{ op: 'REMOVE_OBJECT_PROPERTY', iri: edge.propertyIri }])
      }
      setSelectedEdgeId(null)
    } else if (selectedNodeIri) {
      await applyOps([{ op: 'REMOVE_CLASS', iri: selectedNodeIri }])
      setSelectedNodeIri(null)
    }
  }

  function startCreate(mode: 'class' | 'reified' | 'edge'): void {
    const { namespace } = resolveNamespaceAndPrefix(scene?.prefixes, defaultBaseNamespace(scene?.prefixes ?? {}))
    const nsClean = namespace.endsWith('#') || namespace.endsWith('/') ? namespace : `${namespace}#`
    setCreateMode(mode)
    setNewName('')
    setNewDesc('')
    setNewIri(`${nsClean}${mode === 'reified' ? 'RelationEvent' : mode === 'edge' ? 'relatedTo' : 'NewConcept'}`)
    const liveNodes = (scene?.nodes ?? []).filter(n => n.diffStatus !== 'REMOVED')
    setEdgeSource(selectedNodeIri && liveNodes.some(n => n.iri === selectedNodeIri) ? selectedNodeIri : liveNodes[0]?.iri ?? '')
    setEdgeTarget(liveNodes.find(n => n.iri !== selectedNodeIri)?.iri ?? liveNodes[0]?.iri ?? '')
    setEdgeCard('0..*')
  }

  async function submitCreate(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!createMode) return
    if (createMode === 'subclass') {
      if (!edgeSource || !edgeTarget || edgeSource === edgeTarget) return
      const src = scene?.nodes.find(n => n.iri === edgeSource)
      if (!src) return
      const nextSupers = Array.from(new Set([...(src.superClassIris ?? []), edgeTarget]))
      setCreateMode(null)
      await applyOps([
        {
          op: 'UPSERT_CLASS',
          iri: src.iri,
          nodeKind: src.nodeKind,
          label: src.label,
          description: src.description ?? '',
          superClassIris: nextSupers
        }
      ])
      return
    }
    if (!newName.trim() || !newIri.trim()) return
    const targetMode = createMode
    setCreateMode(null)
    if (targetMode === 'class' || targetMode === 'reified') {
      const op: Record<string, unknown> = {
        op: 'UPSERT_CLASS',
        iri: newIri.trim(),
        nodeKind: targetMode === 'reified' ? 'REIFIED_RELATION_CLASS' : 'ENTITY_CLASS',
        label: newName.trim(),
        description: newDesc.trim()
      }
      if (targetMode === 'reified' && edgeSource && edgeTarget && edgeSource !== edgeTarget) {
        const baseNs = defaultBaseNamespace(scene?.prefixes ?? {})
        op.participantRoles = [
          { propertyIri: `${baseNs}${slug(newName)}_source`, label: 'source', targetClassIri: edgeSource, minCount: 1, maxCount: 1 },
          { propertyIri: `${baseNs}${slug(newName)}_target`, label: 'target', targetClassIri: edgeTarget, minCount: 1, maxCount: 1 }
        ]
      }
      await applyOps([op])
      setSelectedNodeIri(newIri.trim())
      setSelectedEdgeId(null)
    } else {
      const [minStr, maxStr] = edgeCard.split('..')
      await applyOps([
        {
          op: 'UPSERT_OBJECT_PROPERTY',
          iri: newIri.trim(),
          label: newName.trim(),
          description: newDesc.trim(),
          domainIri: edgeSource,
          rangeIri: edgeTarget,
          minCount: Number(minStr),
          maxCount: maxStr === '*' ? null : Number(maxStr)
        }
      ])
    }
  }

  async function sendModelerCapsule(action: 'evolve' | 'mapping' | 'reified'): Promise<void> {
    if (!onSendCapsule || !scene) return
    const selected = scene.nodes.find(n => n.iri === selectedNodeIri)
    const capsule: WorkbenchContextCapsule = {
      projectId,
      projectName,
      module: 'ontology',
      kind: action === 'mapping' ? 'mapping-draft' : 'ontology-model',
      label: selected?.label ?? projectName,
      iri: selected?.iri,
      summary: {
        topology: scene.topology,
        hasDraft: scene.hasDraft,
        classCount: scene.nodes.length,
        edgeCount: scene.edges.length,
        mappingCount: scene.mappings.length,
        lensCount: catalog?.relations.filter(r => r.sourceType === 'ONTOP_LENS').length ?? 0,
        errorCount: validation?.errorCount ?? 0
      }
    }
    const instruction =
      action === 'evolve'
        ? t(
            'First call workspace_ontology_inspect(view="tbox") and workspace_ontology_inspect(view="mappings"), then stage incremental TBox changes via workspace_ontology_propose(ops[], save-as: plain draft label). Keep existing comments intact and do not publish.',
            '请先调用 workspace_ontology_inspect(view="tbox") 与 workspace_ontology_inspect(view="mappings")，再调用 workspace_ontology_propose（传入 ops[] 与纯草稿标签 save-as）暂存增量本体变更草稿。请保留原有注释，不要直接发布。'
          )
        : action === 'mapping'
          ? t(
              'First call workspace_ontology_inspect(view="mappings") and workspace_sources_list, then stage OBDA mapping updates via workspace_ontology_propose(ops:[{op:"UPSERT_MAPPING",...}], save-as: plain draft label) covering key determinants in IRI templates.',
              '请先调用 workspace_ontology_inspect(view="mappings") 与 workspace_sources_list，再调用 workspace_ontology_propose（传入 ops:[{op:"UPSERT_MAPPING",...}] 与纯草稿标签 save-as）补全覆盖主键决定簇的 OBDA 映射与复合 IRI 模板草稿。'
            )
          : t(
              'Call workspace_ontology_inspect(view="tbox") and workspace_ontology_inspect(view="shapes") to review N-ary reified relations, participant roles, and OWL/SHACL cardinalities, then verify with a read-only workspace_query.',
              '请调用 workspace_ontology_inspect(view="tbox") 与 workspace_ontology_inspect(view="shapes") 审查多元关系类、参与角色与 OWL/SHACL 双轨基数约束，再通过只读 workspace_query 执行核验查询。'
            )
    await onSendCapsule(capsule, instruction)
  }

  const needle = assetFilter.trim().toLowerCase()
  const entityNodes = useMemo(
    () => (scene?.nodes ?? []).filter(n => n.nodeKind === 'ENTITY_CLASS' && (!needle || n.label.toLowerCase().includes(needle) || n.prefixedName.toLowerCase().includes(needle))),
    [needle, scene?.nodes]
  )
  const reifiedNodes = useMemo(
    () => (scene?.nodes ?? []).filter(n => n.nodeKind === 'REIFIED_RELATION_CLASS' && (!needle || n.label.toLowerCase().includes(needle) || n.prefixedName.toLowerCase().includes(needle))),
    [needle, scene?.nodes]
  )
  const selectedNode = scene?.nodes.find(n => n.iri === selectedNodeIri) ?? null
  const selectedEdge = scene?.edges.find(e => e.id === selectedEdgeId) ?? null

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden" data-ontology-modeler="">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-card/70 px-3 py-2" data-modeler-toolbar="">
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !scene} data-modeler-add-class="" onClick={() => startCreate('class')}>
          <Plus size={13} />
          {t('New class', '新建类')}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !scene || (scene.nodes.length < 2)} data-modeler-add-edge="" onClick={() => startCreate('edge')}>
          <Link2 size={13} />
          {t('New relation', '新建关系')}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !scene} data-modeler-validate="" onClick={() => void runValidate()}>
          <ShieldCheck size={13} />
          {t('Check', '检查')}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={!scene} data-modeler-autolayout="" onClick={tidyUp}>
          <LayoutGrid size={13} />
          {t('Tidy up', '自动排列')}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="ml-auto h-7 text-xs" data-modeler-more="" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)}>
          {t('More', '更多')}
          <ChevronDown size={13} className={moreOpen ? 'rotate-180' : undefined} />
        </Button>
      </div>
      {moreOpen ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/40 px-3 py-2">
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !scene} data-modeler-add-reified="" onClick={() => startCreate('reified')}>
            <Diamond size={12} />
            {t('Relation between 3 or more', '新建多方关系')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" data-modeler-toggle-removed="" onClick={() => setShowRemoved(v => !v)}>
            {showRemoved ? <EyeOff size={13} /> : <Eye size={13} />}
            {showRemoved ? t('Hide removed', '隐藏已删除') : t('Show removed', '显示已删除')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={busy || !scene} data-modeler-open-diff="" onClick={() => void openDiff()}>
            <FileDiff size={13} />
            {t('Compare files', '对比文件')}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={busy || !scene?.hasDraft} data-modeler-discard="" onClick={() => void handleDiscard()}>
            <RotateCcw size={13} />
            {t('Discard changes', '丢弃本体的修改')}
          </Button>
          {onSendCapsule ? (
            <>
              <span className="ml-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Bot size={13} />
                {t('Ask an agent to', '让智能体')}
              </span>
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" data-modeler-agent="evolve" onClick={() => void sendModelerCapsule('evolve')}>
                {t('extend the model', '补充模型')}
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" data-modeler-agent="mapping" onClick={() => void sendModelerCapsule('mapping')}>
                <Layers size={12} />
                {t('connect data', '接上数据')}
              </Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" data-modeler-agent="reified" onClick={() => void sendModelerCapsule('reified')}>
                <GitBranch size={12} />
                {t('review relations', '检查关系')}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {/* Status / Validation Strip */}
      {(notice || scene?.baseConflict || validation) ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/35 px-3 py-1.5 text-xs" data-modeler-status-bar="">
          {scene?.baseConflict ? (
            <span className="inline-flex items-center gap-1 font-medium text-destructive">
              <TriangleAlert size={12} />
              {t('Baseline changed on disk (CAS conflict). Discard draft or reload.', '草稿生成后，文件又被改过。请丢弃草稿后重新生成。')}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {scene?.hasDraft && scene.modifiedRoles.length > 0 && scene.diffSummary
              ? t(
                  `Unpublished: ${scene.diffSummary.added} added, ${scene.diffSummary.modified} changed, ${scene.diffSummary.removed} removed`,
                  `未发布：新增 ${scene.diffSummary.added}，修改 ${scene.diffSummary.modified}，删除 ${scene.diffSummary.removed}`
                )
              : t('All published', '全部已发布')}
          </span>
          {notice ? (
            <span className={`inline-flex items-center gap-1 ${notice.kind === 'err' ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-300'}`}>
              {notice.kind === 'err' ? <TriangleAlert size={12} /> : <CheckCircle2 size={12} />}
              {notice.text}
            </span>
          ) : null}
          {validation && validation.issues.length > 0 ? (
            <span className="ml-auto max-w-md truncate text-xs text-amber-700 dark:text-amber-300" title={validation.issues[0].message}>
              {validation.issues[0].message}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Three-Pane Studio Modeler Body (auto-stacks cleanly in narrow split panes) */}
      <div
        className={
          isWide
            ? 'grid min-h-0 flex-1 grid-cols-[224px_minmax(0,1fr)_336px] grid-rows-[minmax(0,1fr)] overflow-hidden'
            : 'flex min-h-0 flex-1 flex-col overflow-y-auto'
        }
      >
        {/* Left Ontology Asset Tree */}
        <aside
          className={
            isWide
              ? 'flex min-h-0 flex-col border-r border-border bg-card/45 text-xs'
              : 'order-2 flex shrink-0 flex-col border-b border-border bg-card/45 text-xs'
          }
          data-modeler-asset-tree=""
        >
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search size={12} className="pointer-events-none absolute left-2 top-2 text-muted-foreground" />
              <Input
                className="h-7 pl-6 text-xs"
                value={assetFilter}
                onChange={e => setAssetFilter(e.target.value)}
                placeholder={t('Filter assets…', '查找类…')}
              />
            </div>
          </div>
          <div className={isWide ? 'min-h-0 flex-1 space-y-3 overflow-y-auto p-2' : 'grid max-h-44 grid-cols-2 gap-2 overflow-y-auto p-2'}>
            <section className="space-y-1">
              <div className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('Entity Classes', '类')} ({entityNodes.length})
              </div>
              {entityNodes.map(node => (
                <button
                  key={node.iri}
                  type="button"
                  onClick={() => { setSelectedNodeIri(node.iri); setSelectedEdgeId(null) }}
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs hover:bg-accent ${selectedNodeIri === node.iri ? 'bg-accent font-medium' : ''}`}
                >
                  <span className="truncate flex-1">{node.label}</span>
                  {node.diffStatus !== 'UNCHANGED' ? (
                    <span className={`rounded border px-1 text-xs ${diffBadgeClass(node.diffStatus)}`}>
                      {diffBadgeLabel(node.diffStatus, chinese)}
                    </span>
                  ) : null}
                </button>
              ))}
            </section>

            <section className="space-y-1">
              <div className="px-1 text-xs font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                {t('N-ary Relations', '多方关系')} ({reifiedNodes.length})
              </div>
              {reifiedNodes.map(node => (
                <button
                  key={node.iri}
                  type="button"
                  onClick={() => { setSelectedNodeIri(node.iri); setSelectedEdgeId(null) }}
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-xs hover:bg-accent ${selectedNodeIri === node.iri ? 'bg-accent font-medium' : ''}`}
                >
                  <Diamond size={10} className="shrink-0 text-indigo-500" />
                  <span className="truncate flex-1">{node.label}</span>
                  {node.diffStatus !== 'UNCHANGED' ? (
                    <span className={`rounded border px-1 text-xs ${diffBadgeClass(node.diffStatus)}`}>
                      {diffBadgeLabel(node.diffStatus, chinese)}
                    </span>
                  ) : null}
                </button>
              ))}
            </section>

            <section className="space-y-1">
              <div className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('Link Types', '关系')} ({scene?.objectProperties.length ?? 0})
              </div>
              {(scene?.objectProperties ?? []).slice(0, 20).map(prop => (
                <div key={prop.iri} className="truncate px-2 py-0.5 font-mono text-xs text-muted-foreground" title={prop.iri}>
                  {prop.label}
                </div>
              ))}
            </section>

            <section className="space-y-1">
              <div className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('Tables & Lenses', '数据表')} ({catalog?.relations.length ?? 0})
              </div>
              {(catalog?.relations ?? []).map(rel => (
                <div key={rel.id} className="flex items-center gap-1.5 px-2 py-0.5 text-xs" title={rel.id}>
                  {rel.sourceType === 'ONTOP_LENS' ? (
                    <Layers size={10} className="shrink-0 text-sky-600 dark:text-sky-300" />
                  ) : (
                    <Database size={10} className="shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">{rel.label}</span>
                </div>
              ))}
            </section>
          </div>
        </aside>

        {/* Center 2D Conceptual TBox Canvas */}
        <main
          className={
            isWide
              ? 'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden'
              : 'order-1 relative flex h-[340px] w-full shrink-0 flex-col overflow-hidden border-b border-border'
          }
        >
          {scene ? (
            <ConceptTBoxCanvas
              nodes={scene.nodes}
              edges={scene.edges}
              layout={layout}
              selectedNodeIri={selectedNodeIri}
              selectedEdgeId={selectedEdgeId}
              showRemoved={showRemoved}
              chinese={chinese}
              layoutSeq={layoutSeq}
              onSelectNode={iri => { setSelectedNodeIri(iri); setSelectedEdgeId(null) }}
              onSelectEdge={id => { setSelectedEdgeId(id); setSelectedNodeIri(null) }}
              onNodeMoved={handleNodeMoved}
              onConnectRequest={handleConnectRequest}
              onDeleteSelected={() => setDeleteConfirmOpen(true)}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              {t('Loading conceptual TBox…', '正在加载概念模型…')}
            </div>
          )}
        </main>

        {/* Right No-Code Editor & Virtual Mapping Inspector */}
        {scene ? (
          <div className={isWide ? 'min-h-0 overflow-hidden' : 'order-3 shrink-0'}>
            <ConceptInspector
              request={request}
              scene={scene}
              catalog={catalog}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              chinese={chinese}
              busy={busy}
              graphAvailable={graphAvailable}
              stacked={!isWide}
              onApplyOps={applyOps}
              onSaveRaw={saveRaw}
              onExploreInstances={onExploreInstances}
            />
          </div>
        ) : <aside className={isWide ? 'border-l border-border bg-card/50' : 'order-3 border-t border-border bg-card/50'} />}
      </div>

      {/* Create Concept / N-ary Relation / Object Relation Dialog */}
      <Dialog open={createMode !== null} onOpenChange={open => { if (!open) setCreateMode(null) }}>
        <DialogContent className="sm:max-w-md" data-modeler-create-dialog="">
          <DialogHeader>
            <DialogTitle>
              {createMode === 'reified'
                ? t('Create N-ary Reified Relation', '新建多方关系')
                : createMode === 'subclass'
                  ? t('Create Inheritance (rdfs:subClassOf)', '新建继承关系')
                  : createMode === 'edge'
                    ? t('Create Object Relationship', '新建关系')
                    : t('Create Entity Class', '新建类')}
            </DialogTitle>
            <DialogDescription>
              {t('Edits are staged inside .dyontop/modeler until you validate and publish.', '保存后先进草稿，发布后生效。')}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={e => void submitCreate(e)}>
            {createMode === 'edge' || createMode === 'subclass' ? (
              <div className="flex gap-1.5 rounded-md border border-border bg-muted/40 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setCreateMode('edge')}
                  className={`flex-1 rounded px-2 py-1 font-medium ${createMode === 'edge' ? 'bg-background shadow-xs' : 'text-muted-foreground'}`}
                >
                  owl:ObjectProperty
                </button>
                <button
                  type="button"
                  onClick={() => setCreateMode('subclass')}
                  className={`flex-1 rounded px-2 py-1 font-medium ${createMode === 'subclass' ? 'bg-background shadow-xs' : 'text-muted-foreground'}`}
                >
                  rdfs:subClassOf
                </button>
              </div>
            ) : null}
            {createMode !== 'subclass' ? (() => {
              const { namespace, prefix } = resolveNamespaceAndPrefix(
                scene?.prefixes,
                defaultBaseNamespace(scene?.prefixes ?? {})
              )
              const nsClean = namespace.endsWith('#') || namespace.endsWith('/') ? namespace : `${namespace}#`
              const casing = createMode === 'edge' ? 'camelCase' : 'PascalCase'
              const existing = [
                ...(scene?.nodes ?? []).map(n => n.iri),
                ...(scene?.objectProperties ?? []).map(p => p.iri)
              ]
              return (
                <>
                  <label className="block space-y-1 text-xs">
                    {t('Display label', '显示名称')}
                    <Input
                      required
                      data-modeler-create-label=""
                      value={newName}
                      onChange={e => {
                        const val = e.target.value
                        setNewName(val)
                        setNewIri(ensureUniqueIri(`${nsClean}${deriveIriLocalSlug(val, casing)}`, existing))
                      }}
                    />
                  </label>
                  <AutoIriInput
                    labelValue={newName}
                    iriValue={newIri}
                    onIriChange={setNewIri}
                    namespace={nsClean}
                    prefix={prefix}
                    casing={casing}
                    existingIris={existing}
                    chinese={chinese}
                    dataTestId="modeler-create"
                  />
                  <label className="block space-y-1 text-xs">
                    {t('Description', '描述')}
                    <Input value={newDesc} onChange={e => setNewDesc(e.target.value)} />
                  </label>
                </>
              )
            })() : null}
            {createMode === 'edge' || createMode === 'reified' || createMode === 'subclass' ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1 text-xs">
                  {createMode === 'reified'
                    ? t('Participant A', '参与类 A')
                    : createMode === 'subclass'
                      ? t('Subclass', '子类')
                      : t('Domain class', '从哪个类')}
                  <select className="block h-8 w-full rounded border border-border bg-card px-2 text-xs" value={edgeSource} onChange={e => setEdgeSource(e.target.value)}>
                    {(scene?.nodes ?? []).filter(n => n.diffStatus !== 'REMOVED').map(n => (
                      <option key={n.iri} value={n.iri}>{n.label}</option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-xs">
                  {createMode === 'reified'
                    ? t('Participant B', '参与类 B')
                    : createMode === 'subclass'
                      ? t('Superclass', '父类')
                      : t('Range class', '到哪个类')}
                  <select className="block h-8 w-full rounded border border-border bg-card px-2 text-xs" value={edgeTarget} onChange={e => setEdgeTarget(e.target.value)}>
                    {(scene?.nodes ?? []).filter(n => n.diffStatus !== 'REMOVED').map(n => (
                      <option key={n.iri} value={n.iri}>{n.label}</option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
            {createMode === 'edge' ? (
              <label className="block space-y-1 text-xs">
                {t('Cardinality (OWL + SHACL)', '数量限制')}
                <select className="block h-8 w-full rounded border border-border bg-card px-2 text-xs" value={edgeCard} onChange={e => setEdgeCard(e.target.value)}>
                  <option value="0..*">0..*</option>
                  <option value="0..1">0..1</option>
                  <option value="1..1">1..1</option>
                  <option value="1..*">1..*</option>
                </select>
              </label>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateMode(null)}>{t('Cancel', '取消')}</Button>
              <Button type="submit" disabled={busy || (createMode !== 'subclass' && !newName.trim())} data-modeler-create-submit="">
                {t('Save', '保存')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Selected Confirmation Dialog */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('Remove selected item?', '确认移除选中项？')}</DialogTitle>
            <DialogDescription>
              {selectedEdge
                ? t(
                    `Mark relationship "${selectedEdge.label}" as removed in draft (.dyontop/modeler).`,
                    `将在草稿中移除关系“${selectedEdge.label}”（可随时恢复）。`
                  )
                : selectedNode
                  ? t(
                      `Mark concept "${selectedNode.label}" as removed in draft (.dyontop/modeler).`,
                      `将在草稿中移除概念“${selectedNode.label}”（可随时恢复）。`
                    )
                  : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteConfirmOpen(false)}>{t('Cancel', '取消')}</Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirmDeleteSelected()}>
              {t('Remove', '确认移除')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Monaco Diff Drawer */}
      <ModelerDiffDrawer
        open={diffOpen}
        onOpenChange={setDiffOpen}
        chinese={chinese}
        diff={diffPayload}
      />
    </div>
  )
}

function slug(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_|_$/g, '')
  return cleaned || 'Concept'
}
