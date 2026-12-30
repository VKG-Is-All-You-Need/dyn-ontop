import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  ChevronDown,
  FileDiff,
  FlaskConical,
  Play,
  Plus,
  RotateCcw,
  Sparkles
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { Request } from '../OntologyWorkspace'
import { RuntimePanel } from '../OntologyTools'
import {
  AutoIriInput,
  deriveIriLocalSlug,
  ensureUniqueIri,
  resolveNamespaceAndPrefix
} from '../common/AutoIriInput'
import { useOntologyDrafts } from '../common/use-ontology-drafts'
import type { WorkbenchContextCapsule } from '../context-bus/workbench-context-bus'
import type { ConceptGraphScene, RelationCatalogPayload } from '../modeler/modeler-types'
import { ActionDiffDrawer } from './ActionDiffDrawer'
import { ActionTestSuiteRunner } from './ActionTestSuiteRunner'
import { ActionUpdateMatrixEditor } from './ActionUpdateMatrixEditor'
import { OntologyFunctionEditor } from './OntologyFunctionEditor'
import {
  ACTION_XSD_DATATYPES,
  shortIriName,
  type ActionsDiffPayload,
  type ActionsScenePayload,
  type ActionSuiteResult,
  type ActionSuiteRunReport,
  type ActionTestSuiteItem,
  type FunctionEvalPayload,
  type FunctionKind,
  type OntologyFunctionItem,
  type UpdateConcurrencyMode,
  type VisualActionSpecPayload
} from './actions-types'

type ListItem = {
  key: string
  name: string
  note: string
  warning: string
  active: boolean
  attribute: Record<string, string>
  select: () => void
}

function ItemList({ title, items, empty, isWide }: {
  title: string
  items: ListItem[]
  empty: string
  isWide: boolean
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <h4 className="flex items-center justify-between px-1 text-xs font-semibold">
        <span>{title}</span>
        <span className="font-normal text-muted-foreground">{items.length}</span>
      </h4>
      {items.length === 0 ? <p className="px-1 text-xs text-muted-foreground">{empty}</p> : (
        <div className={isWide ? 'space-y-1' : 'grid gap-1.5 sm:grid-cols-2'}>
          {items.map(item => (
            <button key={item.key} type="button" {...item.attribute} aria-pressed={item.active} onClick={item.select}
              className={`block w-full min-w-0 rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                item.active ? 'border-primary/60 bg-primary/10' : 'border-border/60 bg-background/60 hover:bg-accent'
              }`}>
              <span className="block truncate text-sm font-medium" title={item.name}>{item.name}</span>
              {item.note ? <span className="line-clamp-2 text-xs text-muted-foreground" title={item.note}>{item.note}</span> : null}
              {item.warning ? <span className="text-xs text-amber-800 dark:text-amber-200">{item.warning}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function SummaryRow({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  )
}

/** What an Action does, in the order people ask about it. */
function ActionSummary({ action, functions, t }: {
  action: ActionsScenePayload['actions'][number]
  functions: OntologyFunctionItem[]
  t: (en: string, zh: string) => string
}): React.JSX.Element {
  const list = (names: string[]): string => names.join(t(', ', '、')) || '—'
  const changed = (action.columns ?? []).filter(column => column.updatable).map(column => column.propertyIri ? shortIriName(column.propertyIri) : column.column)
  const checks = action.functionGuards.map(id => functions.find(fn => fn.id === id) ?? { id, label: id, description: '' })
  return (
    <div className="space-y-2">
      <h4 className="text-base font-semibold break-words">{shortIriName(action.actionIri)}</h4>
      <SummaryRow label={t('Acts on', '操作对象')}>{shortIriName(action.targetClassIri)}</SummaryRow>
      <SummaryRow label={t('Changes', '会修改')}>{list(changed)}</SummaryRow>
      <SummaryRow label={t('Fill in', '需要填写')}>
        {list(action.parameters.map(item => `${item.name}${item.required ? '' : t(' (optional)', '（可不填）')}`))}
      </SummaryRow>
      <SummaryRow label={t('Checks first', '执行前检查')}>
        {checks.length === 0 ? '—' : checks.map(check => <p key={check.id}>{check.description || check.label || check.id}</p>)}
      </SummaryRow>
      <SummaryRow label={t('Who', '谁可以做')}>{list(action.allowedRoles ?? [])}</SummaryRow>
    </div>
  )
}

export function ActionsFunctionsPane({
  projectId,
  projectName,
  request,
  chinese,
  onSendCapsule,
  onConfigure
}: {
  projectId: string
  projectName: string
  request: Request
  chinese: boolean
  onSendCapsule?: (capsule: WorkbenchContextCapsule, instruction: string) => Promise<void>
  onConfigure: () => void
}): React.JSX.Element {
  const t = useCallback((en: string, zh: string): string => (chinese ? zh : en), [chinese])
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(900)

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

  const isWide = containerWidth >= 780

  const [scene, setScene] = useState<ActionsScenePayload | null>(null)
  const [modelerScene, setModelerScene] = useState<ConceptGraphScene | null>(null)
  const [catalog, setCatalog] = useState<RelationCatalogPayload | null>(null)
  const [selectedKind, setSelectedKind] = useState<'action' | 'function' | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [suiteReport, setSuiteReport] = useState<ActionSuiteRunReport | null>(null)
  const [diffPayload, setDiffPayload] = useState<ActionsDiffPayload | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [newFnOpen, setNewFnOpen] = useState(false)
  const [newActionOpen, setNewActionOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const [fnIdInput, setFnIdInput] = useState('')
  const [fnKindInput, setFnKindInput] = useState<FunctionKind>('DERIVED_PROPERTY')
  const [fnTargetClass, setFnTargetClass] = useState('')
  const [fnOutputProp, setFnOutputProp] = useState('')
  const [fnInputProp, setFnInputProp] = useState('')
  const [fnExprInput, setFnExprInput] = useState('')

  const [actLabelInput, setActLabelInput] = useState('')
  const [actIriInput, setActIriInput] = useState('')
  const [actVersionInput, setActVersionInput] = useState('1.0.0')
  const [actTargetClass, setActTargetClass] = useState('')
  const [actRelationInput, setActRelationInput] = useState('')
  const [actDialectInput, setActDialectInput] = useState<'postgresql' | 'duckdb'>('postgresql')
  const [actDataSourceInput, setActDataSourceInput] = useState('maintenance')
  const [actTenantCol, setActTenantCol] = useState('tenant_id')
  const [actKeyCol, setActKeyCol] = useState('id')
  const [actVersionCol, setActVersionCol] = useState('version')
  const [actModeInput, setActModeInput] = useState<UpdateConcurrencyMode>('KEY_AND_MODIFIED_ORIGINALS')
  const [actSelectedCols, setActSelectedCols] = useState<string[]>([])
  const [actCustomCol, setActCustomCol] = useState('')
  const [actRoles, setActRoles] = useState<string[]>(['maintenance_engineer'])
  const [actRoleDraft, setActRoleDraft] = useState('')

  // Why a ref: choosing an item must not re-create the loader, which would read the whole scene again.
  const selectionRef = useRef({ selectedId, selectedKind })
  useEffect(() => {
    selectionRef.current = { selectedId, selectedKind }
  }, [selectedId, selectedKind])

  const selectDefaultItem = useCallback((next: ActionsScenePayload, preserveKind = true): void => {
    const { selectedId, selectedKind } = selectionRef.current
    if (preserveKind && selectedKind === 'action' && selectedId && next.actions.some(a => a.actionIri === selectedId)) {
      return
    }
    if (preserveKind && selectedKind === 'function' && selectedId && next.functions.some(f => f.id === selectedId)) {
      return
    }
    if (next.actions.length > 0) {
      setSelectedKind('action')
      setSelectedId(next.actions[0].actionIri)
    } else if (next.functions.length > 0) {
      setSelectedKind('function')
      setSelectedId(next.functions[0].id)
    } else {
      setSelectedKind(null)
      setSelectedId(null)
    }
  }, [])

  const loadScene = useCallback(async () => {
    setBusy(true)
    try {
      // Class and column choices are only needed for editing, so the list does not wait for them.
      void (request('modeler-scene') as unknown as Promise<ConceptGraphScene>).then(result => {
        if (result.ok) setModelerScene(result)
      }, () => {})
      void (request('modeler-catalog') as unknown as Promise<RelationCatalogPayload>).then(result => {
        if (result.ok) setCatalog(result)
      }, () => {})
      const res = (await request('actions-scene')) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        selectDefaultItem(res, true)
      } else {
        setNotice({
          kind: 'err',
          text: res.message ?? t('Could not read actions and functions baseline.', '无法读取动作和函数。')
        })
      }
    } finally {
      setBusy(false)
    }
  }, [request, selectDefaultItem, t])

  const { namespace: primaryNs, prefix: primaryPrefix } = useMemo(
    () => resolveNamespaceAndPrefix(modelerScene?.prefixes, 'https://example.org/model#'),
    [modelerScene?.prefixes]
  )
  const classOptions = useMemo(
    () =>
      (modelerScene?.nodes ?? [])
        .filter(n => n.diffStatus !== 'REMOVED')
        .map(n => ({ iri: n.iri, label: `${n.label} (${n.prefixedName})` })),
    [modelerScene?.nodes]
  )
  const propertyOptions = useMemo(() => {
    const out: { iri: string; label: string }[] = []
    const seen = new Set<string>()
    for (const p of modelerScene?.dataProperties ?? []) {
      if (!seen.has(p.iri)) { seen.add(p.iri); out.push({ iri: p.iri, label: `${p.label} (${p.prefixedName})` }) }
    }
    for (const n of modelerScene?.nodes ?? []) {
      for (const a of n.attributes) {
        if (!seen.has(a.propertyIri)) {
          seen.add(a.propertyIri)
          out.push({ iri: a.propertyIri, label: `${a.label} (${a.prefixedName})` })
        }
      }
    }
    return out
  }, [modelerScene?.dataProperties, modelerScene?.nodes])
  const baseRelations = useMemo(
    () => (catalog?.relations ?? []).filter(r => r.sourceType === 'BASE_TABLE'),
    [catalog?.relations]
  )
  const actionParamNames = useMemo(() => {
    const set = new Set<string>()
    for (const a of scene?.actions ?? []) {
      for (const p of a.parameters) set.add(p.name)
    }
    return Array.from(set)
  }, [scene?.actions])

  useEffect(() => {
    void loadScene()
  }, [loadScene])

  // An agent can stage a draft, or the draft can be published, while this page is open.
  const { drafts, publishedSeq } = useOntologyDrafts(projectId)
  const seenRef = useRef({ publishedSeq, revision: '' })
  useEffect(() => {
    if (!scene || busy) return
    const revision = drafts?.revision ?? ''
    const seen = seenRef.current
    seenRef.current = { publishedSeq, revision }
    const known = revision.split('|')[1] ?? ''
    if (seen.publishedSeq !== publishedSeq || (seen.revision !== revision && known !== scene.draftRevision)) {
      void loadScene()
    }
  }, [busy, drafts?.revision, loadScene, publishedSeq, scene])

  const selectedFunction = useMemo(
    () => (selectedKind === 'function' ? scene?.functions.find(f => f.id === selectedId) ?? null : null),
    [scene, selectedId, selectedKind]
  )
  const selectedAction = useMemo(
    () => (selectedKind === 'action' ? scene?.actions.find(a => a.actionIri === selectedId) ?? null : null),
    [scene, selectedId, selectedKind]
  )
  const activeSuite = useMemo(() => {
    if (!scene || !selectedAction) return scene?.testSuites[0] ?? null
    return scene.testSuites.find(s => s.actionIri === selectedAction.actionIri) ?? scene.testSuites[0] ?? null
  }, [scene, selectedAction])
  const activeSuiteResult = useMemo<ActionSuiteResult | null>(() => {
    if (!suiteReport || !activeSuite) return suiteReport?.suites[0] ?? null
    return suiteReport.suites.find(s => s.suiteId === activeSuite.id) ?? suiteReport.suites[0] ?? null
  }, [activeSuite, suiteReport])

  const handleLoadStarter = async (): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-load-starter')) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        setSuiteReport(null)
        if (res.actions.length > 0) {
          setSelectedKind('action')
          setSelectedId(res.actions[0].actionIri)
        }
        setNotice({
          kind: 'ok',
          text: t(
            'Starter draft staged in .dyontop/actions (baseline untouched).',
            '示例已载入，发布后生效。'
          )
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not load starter draft.', '载入示例草稿失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRunSuite = async (): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-run-suite', {})) as unknown as ActionSuiteRunReport
      if (res.ok) {
        setSuiteReport(res)
        setNotice({
          kind: res.allPassed ? 'ok' : 'err',
          text: res.allPassed
            ? t(
                `Boundary suite passed (${res.passedCount}/${res.passedCount + res.failedCount}) with zero DB residue.`,
                `边界测试集全部通过（${res.passedCount}/${res.passedCount + res.failedCount}），没有改动真实数据。`
              )
            : t(
                `Boundary suite reported ${res.failedCount} failing case(s).`,
                `边界测试集存在 ${res.failedCount} 个未通过用例。`
              )
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not execute sandbox suite.', '沙盒测试执行失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleOpenDiff = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = (await request('actions-diff')) as unknown as ActionsDiffPayload
      if (res.ok) {
        setDiffPayload(res)
        setDiffOpen(true)
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not compute diff.', '无法生成代码差异。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleStageFunction = async (spec: OntologyFunctionItem): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', {
        upsertFunction: {
          id: spec.id,
          kind: spec.kind,
          targetClassIri: spec.targetClassIri,
          ...(spec.outputPropertyIri ? { outputPropertyIri: spec.outputPropertyIri } : {}),
          returnDatatype: spec.returnDatatype,
          inputs: spec.inputs,
          expression: spec.expression,
          pushdownMode: spec.pushdownMode,
          ...(spec.violationCode ? { violationCode: spec.violationCode } : {}),
          ...(spec.messageTemplate ? { messageTemplate: spec.messageTemplate } : {}),
          ...(spec.label ? { label: spec.label } : {}),
          ...(spec.description ? { description: spec.description } : {})
        }
      })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        setSelectedKind('function')
        setSelectedId(spec.id)
        setNotice({ kind: 'ok', text: t(`Function '${spec.id}' staged in draft.`, `函数 '${spec.id}' 已保存到草稿。`) })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not stage function.', '暂存函数失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveFunction = async (id: string): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', { removeFunctionId: id })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        selectDefaultItem(res, false)
        setNotice({ kind: 'ok', text: t(`Removed '${id}' from draft.`, `已从草稿移除 '${id}'。`) })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not remove function.', '移除函数失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleEvalFunction = async (
    spec: OntologyFunctionItem,
    sampleInputs: Record<string, unknown>
  ): Promise<FunctionEvalPayload> => {
    return (await request('actions-eval-function', {
      spec: {
        id: spec.id,
        kind: spec.kind,
        targetClassIri: spec.targetClassIri,
        ...(spec.outputPropertyIri ? { outputPropertyIri: spec.outputPropertyIri } : {}),
        returnDatatype: spec.returnDatatype,
        inputs: spec.inputs,
        expression: spec.expression,
        pushdownMode: spec.pushdownMode,
        ...(spec.violationCode ? { violationCode: spec.violationCode } : {}),
        ...(spec.messageTemplate ? { messageTemplate: spec.messageTemplate } : {})
      },
      inputs: sampleInputs
    })) as unknown as FunctionEvalPayload
  }

  const handleChangeConcurrencyMode = async (mode: UpdateConcurrencyMode): Promise<void> => {
    if (!selectedAction) return
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', {
        ops: [{ op: 'SET_CONCURRENCY_MODE', actionIri: selectedAction.actionIri, concurrencyMode: mode }]
      })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        setNotice({
          kind: 'ok',
          text: t(`Updated concurrency mode to ${mode} in draft.`, `已保存到草稿。`)
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not update concurrency mode.', '切换并发锁策略失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleDiscard = async (): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-discard')) as unknown as { ok: boolean; message?: string }
      if (res.ok) {
        setSuiteReport(null)
        await loadScene()
        setNotice({
          kind: 'ok',
          text: t('Draft discarded. Project baseline untouched.', '修改已丢弃。')
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not discard draft.', '丢弃草稿失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleUpsertVisualAction = async (spec: VisualActionSpecPayload): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', {
        ops: [{ op: 'UPSERT_VISUAL_ACTION', spec }]
      })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        setSelectedKind('action')
        setSelectedId(spec.actionIri)
        setNotice({
          kind: 'ok',
          text: t(
            `Staged action '${shortIriName(spec.actionIri)}' in .dyontop/actions.`,
            `动作契约 '${shortIriName(spec.actionIri)}' 已保存到草稿。`
          )
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not compile visual action.', '编译可视化动作契约失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveAction = async (actionIri: string, actionVersion: string): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', {
        ops: [{ op: 'REMOVE_ACTION', actionIri, actionVersion }]
      })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        selectDefaultItem(res, false)
        setNotice({
          kind: 'ok',
          text: t(`Removed action '${shortIriName(actionIri)}' from draft.`, `已从草稿移除动作 '${shortIriName(actionIri)}'。`)
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not remove action.', '移除动作失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleSaveSuite = async (nextSuite: ActionTestSuiteItem): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const res = (await request('actions-apply-ops', { testSuite: nextSuite })) as unknown as ActionsScenePayload
      if (res.ok) {
        setScene(res)
        setSuiteReport(null)
        setNotice({
          kind: 'ok',
          text: t(`Test suite '${nextSuite.id}' staged in draft.`, `测试集 '${nextSuite.id}' 已保存到草稿。`)
        })
      } else {
        setNotice({ kind: 'err', text: res.message ?? t('Could not save test suite.', '保存测试集失败。') })
      }
    } finally {
      setBusy(false)
    }
  }

  const openNewFnDialog = (): void => {
    const nsClean = primaryNs.endsWith('#') || primaryNs.endsWith('/') ? primaryNs : `${primaryNs}#`
    setFnIdInput('')
    setFnKindInput('DERIVED_PROPERTY')
    setFnTargetClass(classOptions[0]?.iri ?? `${nsClean}Entity`)
    setFnOutputProp(propertyOptions[0]?.iri ?? `${nsClean}computedMetric`)
    setFnInputProp(propertyOptions[0]?.iri ?? `${nsClean}value`)
    setFnExprInput('COALESCE(val, 0)')
    setNewFnOpen(true)
  }

  const openNewActionDialog = (): void => {
    const nsClean = primaryNs.endsWith('#') || primaryNs.endsWith('/') ? primaryNs : `${primaryNs}#`
    const firstRel = baseRelations[0]
    const relName = firstRel?.id.replace(/"/g, '').toLowerCase() ?? 'public.records'
    const firstCols = (firstRel?.columns ?? []).map(c => c.name.toLowerCase())
    const keyCol = firstRel?.keyColumns?.[0]?.toLowerCase() ?? firstCols[0] ?? 'id'
    const tenantCol = firstCols.find(c => c.includes('tenant')) ?? 'tenant_id'
    setActLabelInput('')
    setActIriInput(ensureUniqueIri(`${nsClean}updateRecord`, (scene?.actions ?? []).map(a => a.actionIri)))
    setActVersionInput('1.0.0')
    setActTargetClass(classOptions[0]?.iri ?? `${nsClean}Entity`)
    setActRelationInput(relName)
    setActDialectInput(scene?.actions[0]?.dialect === 'duckdb' ? 'duckdb' : 'postgresql')
    setActDataSourceInput(scene?.actions[0]?.dataSource || 'maintenance')
    setActTenantCol(tenantCol)
    setActKeyCol(keyCol)
    setActVersionCol(firstCols.find(c => c.includes('version')) ?? 'version')
    setActModeInput('KEY_AND_MODIFIED_ORIGINALS')
    setActSelectedCols(firstCols.filter(c => c !== keyCol && c !== tenantCol).slice(0, 2))
    setActCustomCol('')
    setActRoles(['maintenance_engineer'])
    setActRoleDraft('')
    setNewActionOpen(true)
  }

  const handleCreateFunction = async (): Promise<void> => {
    const id = fnIdInput.trim()
    if (!id) return
    const nsClean = primaryNs.endsWith('#') || primaryNs.endsWith('/') ? primaryNs : `${primaryNs}#`
    const spec: OntologyFunctionItem = {
      id,
      kind: fnKindInput,
      targetClassIri: fnTargetClass.trim() || `${nsClean}Entity`,
      outputPropertyIri: fnKindInput === 'DERIVED_PROPERTY' ? (fnOutputProp.trim() || `${nsClean}${deriveIriLocalSlug(id, 'camelCase')}`) : undefined,
      returnDatatype:
        fnKindInput === 'PRECONDITION_GUARD'
          ? 'http://www.w3.org/2001/XMLSchema#boolean'
          : 'http://www.w3.org/2001/XMLSchema#decimal',
      inputs: {
        val: {
          sourceKind: 'PROPERTY_IRI',
          sourceRef: fnInputProp.trim() || propertyOptions[0]?.iri || `${nsClean}value`,
          datatype: 'http://www.w3.org/2001/XMLSchema#decimal'
        }
      },
      expression: fnExprInput.trim() || (fnKindInput === 'PRECONDITION_GUARD' ? 'COALESCE(val, 0) < 120' : 'COALESCE(val, 0)'),
      pushdownMode: 'AUTO',
      violationCode: fnKindInput === 'PRECONDITION_GUARD' ? 'CUSTOM_GUARD_REJECTED' : undefined,
      messageTemplate: fnKindInput === 'PRECONDITION_GUARD' ? 'Value {val} violates guard condition.' : undefined,
      label: id
    }
    setNewFnOpen(false)
    setFnIdInput('')
    await handleStageFunction(spec)
  }

  const handleCreateAction = async (): Promise<void> => {
    if (!actIriInput.trim() || !actTargetClass.trim() || !actRelationInput.trim()) return
    const cols = actSelectedCols.length ? actSelectedCols : ['status']
    const nsClean = primaryNs.endsWith('#') || primaryNs.endsWith('/') ? primaryNs : `${primaryNs}#`
    const spec: VisualActionSpecPayload = {
      actionIri: actIriInput.trim(),
      actionVersion: actVersionInput.trim() || '1.0.0',
      dataSource: actDataSourceInput.trim() || 'maintenance',
      dialect: actDialectInput,
      targetClassIri: actTargetClass.trim(),
      targetRelation: actRelationInput.trim().toLowerCase(),
      tenantColumn: actTenantCol.trim().toLowerCase() || 'tenant_id',
      keyColumn: actKeyCol.trim().toLowerCase() || 'id',
      concurrencyMode: actModeInput,
      ...(actModeInput === 'KEY_AND_ROW_VERSION' ? { versionColumn: actVersionCol.trim().toLowerCase() || 'version' } : {}),
      allowedRoles: actRoles.length ? actRoles : ['maintenance_engineer'],
      functionGuards: [],
      columns: cols.map(c => {
        const clean = c.trim().toLowerCase()
        const matchedProp = propertyOptions.find(p => shortIriName(p.iri).toLowerCase() === clean.replace(/_/g, ''))
        return {
          column: clean,
          propertyIri: matchedProp?.iri ?? `${nsClean}${deriveIriLocalSlug(clean, 'camelCase')}`,
          datatypeIri: ACTION_XSD_DATATYPES[0].value,
          updatable: true,
          originalLock: actModeInput === 'KEY_AND_MODIFIED_ORIGINALS',
          required: true
        }
      })
    }
    setNewActionOpen(false)
    await handleUpsertVisualAction(spec)
  }

  const sendAgent = (mode: 'design' | 'tests' | 'diagnose'): void => {
    if (!onSendCapsule) return
    if (mode === 'design') {
      void onSendCapsule(
        {
          projectId,
          projectName,
          module: 'actions',
          kind: 'ontology-function',
          label: selectedFunction?.id ?? projectName,
          summary: {
            functionCount: scene?.functions.length ?? 0,
            selectedFunction: selectedFunction?.id ?? null,
            pushdownMode: selectedFunction?.pushdownMode ?? null
          }
        },
        t(
          'First call workspace_function_action_inspect(view="functions") and workspace_function_action_inspect(view="actions"), then stage a deterministic EvalEx DERIVED_PROPERTY or PRECONDITION_GUARD via workspace_function_action_propose(upsertFunction or ops[], save-as: plain draft label) without publishing.',
          '请先调用 workspace_function_action_inspect(view="functions") 与 workspace_function_action_inspect(view="actions")，再调用 workspace_function_action_propose（传入 upsertFunction 或 ops[] 及纯草稿标签 save-as）暂存可下推 EvalEx 函数草稿，不要发布或写入业务库。'
        )
      )
    } else if (mode === 'tests') {
      void onSendCapsule(
        {
          projectId,
          projectName,
          module: 'actions',
          kind: 'action-test-suite',
          label: selectedAction ? shortIriName(selectedAction.actionIri) : projectName,
          summary: {
            actionIri: selectedAction?.actionIri ?? null,
            concurrencyMode: selectedAction?.concurrencyMode ?? null,
            suiteCount: scene?.testSuites.length ?? 0
          }
        },
        t(
          'First call workspace_function_action_inspect(view="actions") and view="test_suites", then stage boundary test cases (HAPPY_PATH, NULL_ORIGINAL_MATCH, FUNCTION_GUARD_REJECT, CONCURRENT_MODIFICATION_CONFLICT, SHACL_VIOLATION) via workspace_function_action_propose(testSuite, save-as: plain draft label).',
          '请先调用 workspace_function_action_inspect(view="actions") 与 view="test_suites"，再调用 workspace_function_action_propose（传入 testSuite 与纯草稿标签 save-as）暂存涵盖正常回滚、空原值匹配、函数守卫拦截、并发列级冲突与 SHACL 约束失败的边界测试集。'
        )
      )
    } else {
      void onSendCapsule(
        {
          projectId,
          projectName,
          module: 'actions',
          kind: 'action-contract',
          label: selectedAction ? shortIriName(selectedAction.actionIri) : projectName,
          summary: {
            actionIri: selectedAction?.actionIri ?? null,
            concurrencyMode: selectedAction?.concurrencyMode ?? null,
            expectedOriginals: selectedAction?.expectedOriginals ?? {},
            lastSuiteFailed: suiteReport ? suiteReport.failedCount : 0,
            conflictColumns:
              activeSuiteResult?.cases.find(c => (c.conflictColumns?.length ?? 0) > 0)?.conflictColumns ?? []
          }
        },
        t(
          'Call workspace_function_action_inspect(view="actions") and view="test_suites" to diagnose preflight conflicts, IS NOT DISTINCT FROM optimistic-lock columns, and guard failures without applying writes. Stage any fix via workspace_function_action_propose(save-as: plain draft label).',
          '请调用 workspace_function_action_inspect(view="actions") 与 view="test_suites" 诊断预检冲突、IS NOT DISTINCT FROM 乐观锁列及守卫失败原因，勿执行写操作；如需修订草稿，调用 workspace_function_action_propose（纯草稿标签 save-as）。'
        )
      )
    }
  }

  const functionItems = (kind: FunctionKind): ListItem[] =>
    (scene?.functions ?? []).filter(fn => fn.kind === kind).map(fn => ({
      key: fn.id,
      name: fn.label || fn.id,
      note: fn.description ?? '',
      warning: '',
      active: selectedKind === 'function' && selectedId === fn.id,
      attribute: { 'data-actions-fn-item': fn.id },
      select: () => { setSelectedKind('function'); setSelectedId(fn.id) }
    }))

  return (
    <div ref={rootRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" data-actions-functions-pane="">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold">
            {t('Actions and functions', '动作与函数')}
            <span
              data-actions-status-badge=""
              className={`ml-2 text-xs font-normal ${scene?.hasDraft ? 'text-amber-800 dark:text-amber-200' : 'text-muted-foreground'}`}
            >
              {scene?.hasDraft ? t('has unpublished changes', '有未发布的修改') : scene ? t('all published', '全部已发布') : ''}
            </span>
          </h3>
          <Button type="button" size="sm" variant="outline" data-actions-new-action="" onClick={openNewActionDialog}>
            <Plus size={13} />
            {t('New Action', '新建动作')}
          </Button>
          <Button type="button" size="sm" variant="outline" data-actions-new-function="" onClick={openNewFnDialog}>
            <Plus size={13} />
            {t('New Function', '新建函数')}
          </Button>
          <Button type="button" size="sm" variant="ghost" data-actions-more="" aria-expanded={moreOpen} onClick={() => setMoreOpen(open => !open)}>
            {t('More', '更多')}
            <ChevronDown size={13} className={moreOpen ? 'rotate-180' : undefined} />
          </Button>
        </div>

        {moreOpen ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-2">
            <Button type="button" size="sm" variant="outline" data-actions-run-suite="" disabled={busy || !scene?.testSuites.length} onClick={() => void handleRunSuite()}>
              <Play size={13} />
              {t('Run tests', '运行测试')}
            </Button>
            <Button type="button" size="sm" variant="outline" data-actions-open-diff="" disabled={busy} onClick={() => void handleOpenDiff()}>
              <FileDiff size={13} />
              {t('Compare files', '对比文件')}
            </Button>
            <Button type="button" size="sm" variant="outline" data-actions-discard="" disabled={busy || !scene?.hasDraft} onClick={() => void handleDiscard()}>
              <RotateCcw size={13} />
              {t('Discard changes', '丢弃动作和函数的修改')}
            </Button>
            {onSendCapsule ? (
              <>
                <span className="ml-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Bot size={13} />
                  {t('Ask an agent to', '让智能体')}
                </span>
                <Button type="button" size="sm" variant="ghost" data-actions-agent="design" onClick={() => sendAgent('design')}>
                  {t('design functions', '设计函数')}
                </Button>
                <Button type="button" size="sm" variant="ghost" data-actions-agent="tests" onClick={() => sendAgent('tests')}>
                  {t('write tests', '编写测试')}
                </Button>
                <Button type="button" size="sm" variant="ghost" data-actions-agent="diagnose" onClick={() => sendAgent('diagnose')}>
                  {t('find problems', '排查问题')}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}

        {notice ? (
          <p role={notice.kind === 'err' ? 'alert' : 'status'} className={`text-xs ${notice.kind === 'err' ? 'text-destructive' : 'text-muted-foreground'}`}>
            {notice.text}
          </p>
        ) : null}

        {(scene?.functionsError || scene?.actionsError) ? (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive">
            {scene.functionsError ? `functions.json: ${scene.functionsError} ` : ''}
            {scene.actionsError ? `actions/writes: ${scene.actionsError}` : ''}
          </div>
        ) : null}

        <div className={isWide ? 'grid gap-3 grid-cols-[240px_minmax(0,1fr)]' : 'flex flex-col gap-3'}>
          <aside className="min-w-0 space-y-2.5 rounded-lg border border-border bg-muted/20 p-2.5">
            <ItemList title={t('Actions', '动作')} empty={t('None yet.', '还没有动作。')} isWide={isWide}
              items={(scene?.actions ?? []).map(act => ({
                key: `${act.actionIri}@${act.actionVersion}`,
                name: shortIriName(act.actionIri),
                note: t(`Changes ${shortIriName(act.targetClassIri)}`, `修改 ${shortIriName(act.targetClassIri)}`),
                warning: act.weakConcurrency ? t('May overwrite others’ edits', '可能覆盖他人的修改') : '',
                active: selectedKind === 'action' && selectedId === act.actionIri,
                attribute: { 'data-actions-act-item': act.actionIri },
                select: () => { setSelectedKind('action'); setSelectedId(act.actionIri) }
              }))} />
            <ItemList title={t('Calculations', '计算函数')} empty={t('None yet.', '还没有计算函数。')} isWide={isWide}
              items={functionItems('DERIVED_PROPERTY')} />
            <ItemList title={t('Checks before an Action', '动作前的检查')} empty={t('None yet.', '还没有检查。')} isWide={isWide}
              items={functionItems('PRECONDITION_GUARD')} />
          </aside>

          <div className="min-w-0 space-y-4">
            {selectedFunction || selectedAction ? (
              <div className="space-y-3 rounded-lg border border-border bg-background/60 p-4" data-actions-summary="">
                {selectedAction ? (
                  <ActionSummary action={selectedAction} functions={scene?.functions ?? []} t={t} />
                ) : selectedFunction ? (
                  <div className="space-y-2">
                    <h4 className="text-base font-semibold break-words">{selectedFunction.label || selectedFunction.id}</h4>
                    {selectedFunction.description ? <p className="text-sm text-muted-foreground">{selectedFunction.description}</p> : null}
                    <SummaryRow label={t('Used on', '用在')}>{shortIriName(selectedFunction.targetClassIri)}</SummaryRow>
                    <SummaryRow label={t('Looks at', '依据')}>{Object.keys(selectedFunction.inputs).join(t(', ', '、')) || '—'}</SummaryRow>
                    <SummaryRow label={t('Formula', '公式')}><code className="text-xs break-words">{selectedFunction.expression}</code></SummaryRow>
                  </div>
                ) : null}
                <Button type="button" size="sm" variant="outline" data-actions-edit="" aria-expanded={editing} onClick={() => setEditing(open => !open)}>
                  {editing ? t('Hide details', '收起') : t('Edit and test', '修改和测试')}
                  <ChevronDown size={13} className={editing ? 'rotate-180' : undefined} />
                </Button>
              </div>
            ) : null}
            {(selectedFunction || selectedAction) && !editing ? null : selectedFunction ? (
              <OntologyFunctionEditor
                fn={selectedFunction}
                classOptions={classOptions}
                propertyOptions={propertyOptions}
                actionParamNames={actionParamNames}
                chinese={chinese}
                busy={busy}
                isWide={isWide}
                onStage={handleStageFunction}
                onRemove={handleRemoveFunction}
                onEvaluate={handleEvalFunction}
              />
            ) : selectedAction ? (
              <>
                <ActionUpdateMatrixEditor
                  action={selectedAction}
                  availableGuards={scene?.functions ?? []}
                  propertyOptions={propertyOptions}
                  tableColumnOptions={
                    (baseRelations.find(r => r.id.replace(/"/g, '').toLowerCase() === (selectedAction.targetRelation || selectedAction.table).toLowerCase())?.columns ?? [])
                      .map(c => c.name.toLowerCase())
                  }
                  chinese={chinese}
                  busy={busy}
                  onChangeConcurrencyMode={handleChangeConcurrencyMode}
                  onUpsertVisualAction={handleUpsertVisualAction}
                  onRemoveAction={handleRemoveAction}
                />
                <ActionTestSuiteRunner
                  action={selectedAction}
                  suite={activeSuite}
                  result={activeSuiteResult}
                  chinese={chinese}
                  busy={busy}
                  onRunSuite={handleRunSuite}
                  onSaveSuite={handleSaveSuite}
                />
              </>
            ) : (
              <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-muted/15 p-6">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <FlaskConical size={16} />
                  {t('No Actions or functions yet', '还没有动作和函数')}
                </div>
                <p className="max-w-xl text-sm text-muted-foreground">
                  {t(
                    'An Action is something people can do to an object, such as approving an order. Create one, ask an agent in the chat, or load an example to look around.',
                    '动作是人可以对对象做的操作，比如“批准订单”。可以新建一个、在聊天里让智能体设计，或载入示例看看。'
                  )}
                </p>
                <Button type="button" size="sm" disabled={busy} data-actions-load-starter="" onClick={() => void handleLoadStarter()}>
                  <Sparkles size={13} />
                  {t('Load the maintenance example', '载入设备维保示例')}
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Directly visible runtime services panel preserving smoke-test selectors inside actions module */}
      <div className="rounded-xl border border-border bg-card">
        <div className="border-b border-border px-4 py-2.5">
          <h3 className="text-sm font-semibold">
            {t('Run services', '运行服务')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              'Start these to query data and run Actions. Each run is checked first and needs your confirmation.',
              '启动后才能查询数据和执行动作。每次执行前都会先检查，并由你确认。'
            )}
          </p>
        </div>
        <RuntimePanel
          request={request}
          chinese={chinese}
          onConfigure={onConfigure}
          onConnectionChange={() => {}}
        />
      </div>

      <ActionDiffDrawer open={diffOpen} onOpenChange={setDiffOpen} chinese={chinese} diff={diffPayload} />

      <Dialog open={newFnOpen} onOpenChange={setNewFnOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('New Ontology Function', '新建本体函数')}</DialogTitle>
            <DialogDescription>
              {t('Staged in .dyontop/actions without touching baseline files.', '保存后先进草稿，发布后生效。')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-muted-foreground">{t('Function ID (snake_case)', '函数 ID（snake_case）')}</span>
              <Input className="font-mono" placeholder="risk_margin" value={fnIdInput} onChange={e => setFnIdInput(e.target.value)} />
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground">{t('Kind', '类型')}</span>
              <select
                value={fnKindInput}
                onChange={e => setFnKindInput(e.target.value as FunctionKind)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="DERIVED_PROPERTY">DERIVED_PROPERTY</option>
                <option value="PRECONDITION_GUARD">PRECONDITION_GUARD</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted-foreground">{t('Target Class', '目标本体类')}</span>
              {classOptions.length > 0 ? (
                <select
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                  value={fnTargetClass}
                  onChange={e => setFnTargetClass(e.target.value)}
                >
                  {classOptions.map(c => (
                    <option key={c.iri} value={c.iri}>{c.label}</option>
                  ))}
                </select>
              ) : (
                <Input className="font-mono" value={fnTargetClass} onChange={e => setFnTargetClass(e.target.value)} />
              )}
            </label>
            {fnKindInput === 'DERIVED_PROPERTY' ? (
              <label className="block space-y-1">
                <span className="text-muted-foreground">{t('Output Property', '输出属性')}</span>
                {propertyOptions.length > 0 ? (
                  <select
                    className="h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    value={fnOutputProp}
                    onChange={e => setFnOutputProp(e.target.value)}
                  >
                    {propertyOptions.map(p => (
                      <option key={p.iri} value={p.iri}>{p.label}</option>
                    ))}
                  </select>
                ) : (
                  <Input className="font-mono" value={fnOutputProp} onChange={e => setFnOutputProp(e.target.value)} />
                )}
              </label>
            ) : null}
            <label className="block space-y-1">
              <span className="text-muted-foreground">{t('EvalEx Expression', 'EvalEx 表达式')}</span>
              <Input className="font-mono" value={fnExprInput} onChange={e => setFnExprInput(e.target.value)} />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setNewFnOpen(false)}>
              {t('Cancel', '取消')}
            </Button>
            <Button type="button" disabled={busy || !fnIdInput.trim()} onClick={() => void handleCreateFunction()}>
              {t('Stage Draft', '暂存草稿')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newActionOpen} onOpenChange={setNewActionOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl" data-actions-new-contract-dialog="">
          <DialogHeader>
            <DialogTitle>{t('New Action Contract', '新建动作契约')}</DialogTitle>
            <DialogDescription>
              {t(
                'Compiles a validated actions.ttl + writes.yaml contract with parameterized SQL and optimistic locking.',
                '可视化生成经 ActionRegistry 严格校验的 actions.ttl 与 writes.yaml 参数化更新契约。'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <AutoIriInput
              labelValue={actLabelInput}
              onLabelChange={setActLabelInput}
              iriValue={actIriInput}
              onIriChange={setActIriInput}
              namespace={primaryNs.endsWith('#') || primaryNs.endsWith('/') ? primaryNs : `${primaryNs}#`}
              prefix={primaryPrefix}
              casing="camelCase"
              existingIris={(scene?.actions ?? []).map(a => a.actionIri)}
              labelTitle={t('Action Display Label', '动作名称')}
              labelPlaceholder={t('e.g. Update Equipment Note', '例如 更新设备备注 / updateEquipmentNote')}
              chinese={chinese}
              dataTestId="new-action-iri"
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Target Ontology Class', '目标本体类')}</span>
                {classOptions.length > 0 ? (
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                    data-new-action-class=""
                    value={actTargetClass}
                    onChange={e => setActTargetClass(e.target.value)}
                  >
                    {classOptions.map(c => (
                      <option key={c.iri} value={c.iri}>{c.label}</option>
                    ))}
                  </select>
                ) : (
                  <Input className="h-8 font-mono text-xs" data-new-action-class="" value={actTargetClass} onChange={e => setActTargetClass(e.target.value)} />
                )}
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Target Table (schema.table)', '目标数据库表')}</span>
                {baseRelations.length > 0 ? (
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                    data-new-action-table=""
                    value={actRelationInput}
                    onChange={e => {
                      const val = e.target.value
                      setActRelationInput(val)
                      const rel = baseRelations.find(r => r.id.replace(/"/g, '').toLowerCase() === val)
                      if (rel) {
                        const names = rel.columns.map(c => c.name.toLowerCase())
                        const k = rel.keyColumns[0]?.toLowerCase() ?? names[0] ?? 'id'
                        const tn = names.find(n => n.includes('tenant')) ?? actTenantCol
                        setActKeyCol(k)
                        setActTenantCol(tn)
                        setActSelectedCols(names.filter(n => n !== k && n !== tn).slice(0, 2))
                      }
                    }}
                  >
                    {baseRelations.map(r => {
                      const cleanId = r.id.replace(/"/g, '').toLowerCase()
                      return <option key={r.id} value={cleanId}>{cleanId}</option>
                    })}
                    {actRelationInput && !baseRelations.some(r => r.id.replace(/"/g, '').toLowerCase() === actRelationInput) ? (
                      <option value={actRelationInput}>{actRelationInput}</option>
                    ) : null}
                  </select>
                ) : (
                  <Input
                    className="h-8 font-mono text-xs"
                    data-new-action-table=""
                    placeholder="public.equipment"
                    value={actRelationInput}
                    onChange={e => setActRelationInput(e.target.value)}
                  />
                )}
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Dialect', 'SQL 方言')}</span>
                <select
                  className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
                  value={actDialectInput}
                  onChange={e => setActDialectInput(e.target.value as 'postgresql' | 'duckdb')}
                >
                  <option value="postgresql">postgresql</option>
                  <option value="duckdb">duckdb</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Data Source', '数据源别名')}</span>
                <Input className="h-8 font-mono text-xs" value={actDataSourceInput} onChange={e => setActDataSourceInput(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Version', '版本')}</span>
                <Input className="h-8 font-mono text-xs" value={actVersionInput} onChange={e => setActVersionInput(e.target.value)} />
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Tenant Column', '租户列')}</span>
                <Input className="h-8 font-mono text-xs" value={actTenantCol} onChange={e => setActTenantCol(e.target.value)} />
              </label>
              <label className="space-y-1">
                <span className="text-muted-foreground">{t('Key Column', '主键列')}</span>
                <Input className="h-8 font-mono text-xs" value={actKeyCol} onChange={e => setActKeyCol(e.target.value)} />
              </label>
              {actModeInput === 'KEY_AND_ROW_VERSION' ? (
                <label className="space-y-1">
                  <span className="text-muted-foreground">{t('Version Column', '版本列')}</span>
                  <Input className="h-8 font-mono text-xs" value={actVersionCol} onChange={e => setActVersionCol(e.target.value)} />
                </label>
              ) : null}
            </div>
            <label className="block space-y-1">
              <span className="text-muted-foreground">{t('Concurrency Mode', '并发锁模式')}</span>
              <select
                value={actModeInput}
                onChange={e => setActModeInput(e.target.value as UpdateConcurrencyMode)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs"
              >
                <option value="KEY_AND_MODIFIED_ORIGINALS">KEY_AND_MODIFIED_ORIGINALS</option>
                <option value="KEY_AND_ROW_VERSION">KEY_AND_ROW_VERSION</option>
                <option value="KEY_ONLY">KEY_ONLY</option>
              </select>
            </label>
            <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5">
              <div className="text-xs font-medium text-muted-foreground">
                {t('Initial Updatable Columns', '初始可更新列')}
              </div>
              <div className="flex flex-wrap gap-2">
                {Array.from(
                  new Set([
                    ...(baseRelations
                      .find(r => r.id.replace(/"/g, '').toLowerCase() === actRelationInput)
                      ?.columns.map(c => c.name.toLowerCase())
                      .filter(c => c !== actKeyCol && c !== actTenantCol) ?? []),
                    ...actSelectedCols
                  ])
                ).map(col => (
                  <label key={col} className="inline-flex cursor-pointer items-center gap-1 font-mono text-xs">
                    <Checkbox
                      checked={actSelectedCols.includes(col)}
                      onCheckedChange={ch =>
                        setActSelectedCols(prev => (ch === true ? [...prev, col] : prev.filter(x => x !== col)))
                      }
                    />
                    <span>{col}</span>
                  </label>
                ))}
              </div>
              <div className="flex gap-1.5 pt-1">
                <Input
                  className="h-7 font-mono text-xs"
                  placeholder={t('Add column (e.g. status, note)…', '添加列名（例如 status, note）…')}
                  value={actCustomCol}
                  data-new-action-col-input=""
                  onChange={e => setActCustomCol(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && actCustomCol.trim()) {
                      e.preventDefault()
                      const clean = actCustomCol.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_')
                      if (clean && !actSelectedCols.includes(clean)) setActSelectedCols(prev => [...prev, clean])
                      setActCustomCol('')
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    const clean = actCustomCol.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_')
                    if (clean && !actSelectedCols.includes(clean)) setActSelectedCols(prev => [...prev, clean])
                    setActCustomCol('')
                  }}
                >
                  <Plus size={12} />
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-muted-foreground">{t('Allowed Roles', '允许角色')}</span>
              <div className="flex flex-wrap items-center gap-1">
                {actRoles.map(r => (
                  <Badge key={r} variant="secondary" className="gap-1 font-mono text-xs">
                    {r}
                    {actRoles.length > 1 ? (
                      <button type="button" onClick={() => setActRoles(prev => prev.filter(x => x !== r))}>×</button>
                    ) : null}
                  </Badge>
                ))}
                <Input
                  className="h-6 w-40 font-mono text-xs"
                  placeholder={t('Add role…', '添加角色…')}
                  value={actRoleDraft}
                  onChange={e => setActRoleDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && actRoleDraft.trim()) {
                      e.preventDefault()
                      if (!actRoles.includes(actRoleDraft.trim())) setActRoles(prev => [...prev, actRoleDraft.trim()])
                      setActRoleDraft('')
                    }
                  }}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setNewActionOpen(false)}>
              {t('Cancel', '取消')}
            </Button>
            <Button
              type="button"
              data-new-action-submit=""
              disabled={busy || !actIriInput.trim() || !actRelationInput.trim() || actSelectedCols.length === 0}
              onClick={() => void handleCreateAction()}
            >
              {t('Compile & Stage Action', '编译并暂存动作')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
