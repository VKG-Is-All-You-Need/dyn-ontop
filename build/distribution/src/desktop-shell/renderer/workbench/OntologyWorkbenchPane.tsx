import { useCallback, useEffect, useRef, useState } from 'react'
import { OntologyPublishBar } from '../common/OntologyPublishBar'
import { useBilingualText } from '../common/use-bilingual-text'
import { refreshOntologyDrafts, useOntologyDrafts } from '../common/use-ontology-drafts'
import { appliedMessage, type PipelineApplied } from '../pipeline/pipeline-applied'
import {
  Columns2,
  Database,
  GitBranch,
  Layers,
  ListChecks,
  PlayCircle
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale } from '@/i18n/use-translate'
import studioIcon from '../../../../../../resources/dyontop-studio.png'
import { useAppStore } from '@/store'
import {
  setOntologyWorkbenchRoute,
  useOntologyWorkbenchRoute,
  type OntologyWorkbenchModule,
  type OntologyWorkbenchTab
} from '../ontology-ui-bridge'
import {
  sendCapsuleToSideBySideAgent,
  type WorkbenchContextCapsule
} from '../context-bus/workbench-context-bus'
import { DataSourcesPanel } from '../sources/DataSourcesPanel'
import { PipelineBuilderPane } from '../pipeline/PipelineBuilderPane'
import {
  type PipelinePreviewPayload,
  type PipelineSpec,
  type PipelineSummary
} from '../pipeline/pipeline-types'
import {
  SemanticDataWindow,
  type DataWindowBuffer
} from '../datawindow/SemanticDataWindow'
import type { DataWindowRow } from '../pipeline/pipeline-types'
import OntologyWorkspace, { type Request, type Result } from '../OntologyWorkspace'
import { ActionsFunctionsPane } from '../actions/ActionsFunctionsPane'
import { QuestionsPane } from '../questions/QuestionsPane'
import type { QuestionReport } from '../questions/question-types'

const MODULE_TABS: readonly {
  id: OntologyWorkbenchModule
  en: string
  zh: string
  icon: React.ComponentType<{ size?: number; className?: string }>
}[] = [
  { id: 'ontology', en: 'Ontology', zh: '本体', icon: GitBranch },
  { id: 'actions', en: 'Actions and functions', zh: '动作与函数', icon: PlayCircle },
  { id: 'sources', en: 'Data Sources', zh: '数据源', icon: Database },
  { id: 'pipeline', en: 'Data preparation', zh: '数据加工', icon: Layers },
  { id: 'questions', en: 'Test questions', zh: '考题', icon: ListChecks }
]

async function requestForProject(
  projectId: string,
  operation: string,
  input?: Record<string, unknown>
): Promise<Result> {
  try {
    return await window.dyontop!.ontology(operation as never, { ...input, projectId })
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export function OntologyWorkbenchPane({
  projectId,
  worktreeId,
  groupId,
  tabLabel,
  isActive
}: {
  projectId: string
  worktreeId: string
  groupId: string
  tabLabel: string
  isActive: boolean
}): React.JSX.Element {
  const chinese = useIntlLocale().startsWith('zh')
  const t = useBilingualText(chinese)
  const route = useOntologyWorkbenchRoute(projectId)
  const projectName = useAppStore((state) => {
    const repo = state.repos.find((entry) => entry.id === projectId)
    if (repo?.displayName) return repo.displayName
    const group = state.projectGroups.find((entry) => entry.id === projectId)
    if (group?.name) return group.name
    const suffix = tabLabel.split(' · ')[0]?.trim()
    return suffix || projectId
  })

  const activeModule: OntologyWorkbenchModule = route?.module ?? 'ontology'
  const innerTab: OntologyWorkbenchTab = route?.innerTab ?? 'modeler'
  const [sourceCount, setSourceCount] = useState<number | null>(null)
  const [questionTrouble, setQuestionTrouble] = useState(0)
  const [projectInfo, setProjectInfo] = useState<Result>()
  const [statusMessage, setStatusMessage] = useState('')
  const [agentBusy, setAgentBusy] = useState(false)
  const [pipelines, setPipelines] = useState<PipelineSummary[]>([])
  const [activePipelineId, setActivePipelineId] = useState('starter-dual-track')
  const [pipelineSpec, setPipelineSpec] = useState<PipelineSpec | null>(null)
  const [pipelineRevision, setPipelineRevision] = useState('')
  const [pipelineSynthesized, setPipelineSynthesized] = useState(false)
  const [pipelineHasDraft, setPipelineHasDraft] = useState(false)
  const [pipelineHasPrevious, setPipelineHasPrevious] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [pipelinePreview, setPipelinePreview] = useState<PipelinePreviewPayload | null>(null)
  const [pipelineBusy, setPipelineBusy] = useState(false)
  const { drafts, publishedSeq } = useOntologyDrafts(projectId, isActive)
  const [dwBuffer, setDwBuffer] = useState<DataWindowBuffer>('errorReview')

  const request = useCallback<Request>(
    (operation, input) => requestForProject(projectId, operation, input),
    [projectId]
  )

  // A message belongs to the page it was shown on.
  useEffect(() => setStatusMessage(''), [activeModule])

  // Read the pages people open next while they look at this one. The service keeps the results until a file changes.
  useEffect(() => {
    if (!isActive) return
    const timer = window.setTimeout(() => {
      for (const operation of ['modeler-scene', 'actions-scene', 'modeler-catalog', 'source-usage'] as const) {
        void request(operation)
      }
    }, 600)
    return () => window.clearTimeout(timer)
  }, [drafts?.revision, isActive, publishedSeq, request])

  // Publishing can change answers, so the saved questions are checked then, whatever page is open.
  useEffect(() => {
    if (!isActive || publishedSeq === 0) return
    void (async () => {
      const list = (await request('questions-list')) as unknown as QuestionReport
      if (!list.questions?.length) return
      const report = (await request('questions')) as unknown as QuestionReport
      if (report.ok) setQuestionTrouble((report.changed ?? 0) + (report.failed ?? 0))
    })()
  }, [isActive, publishedSeq, request])

  const shownPublishRef = useRef(publishedSeq)
  useEffect(() => {
    if (shownPublishRef.current === publishedSeq) return
    shownPublishRef.current = publishedSeq
    void request('project-config').then((result) => {
      if (result.ok) setProjectInfo(result)
    })
  }, [publishedSeq, request])

  /** The pipeline as it was last read from the project, to notice edits and outside changes. */
  const shownPipelineRef = useRef('')
  const loadPipelineModule = useCallback(
    async (targetId?: string) => {
      if (typeof window === 'undefined' || !window.dyontop) return
      const listRes = (await request('pipeline-list')) as unknown as {
        ok: boolean
        pipelines?: PipelineSummary[]
      }
      const nextList = listRes.ok && listRes.pipelines ? listRes.pipelines : []
      setPipelines(nextList)
      const chosenId = targetId ?? (nextList[0]?.id || 'starter-dual-track')
      setActivePipelineId(chosenId)
      const loaded = (await request('pipeline-load', { pipelineId: chosenId })) as unknown as {
        ok: boolean
        pipeline?: PipelineSpec
        revision?: string
        synthesized?: boolean
        hasDraft?: boolean
        hasPrevious?: boolean
      }
      if (loaded.ok && loaded.pipeline) {
        shownPipelineRef.current = JSON.stringify(loaded.pipeline)
        setPipelineHasPrevious(Boolean(loaded.hasPrevious))
        setPipelineSpec(loaded.pipeline)
        setPipelineRevision(loaded.revision ?? '')
        setPipelineSynthesized(Boolean(loaded.synthesized))
        setPipelineHasDraft(Boolean(loaded.hasDraft))
        const defaultNode =
          loaded.pipeline.nodes.find((n) => n.kind === 'ontology-output' && n.track === 'sql-relation')?.id ??
          loaded.pipeline.nodes[0]?.id ??
          null
        setSelectedNodeId((prev) =>
          prev && loaded.pipeline?.nodes.some((n) => n.id === prev) ? prev : defaultNode
        )
      }
    },
    [request]
  )

  useEffect(() => {
    if (isActive && activeModule === 'pipeline' && !pipelineSpec) {
      void loadPipelineModule()
    }
  }, [activeModule, isActive, loadPipelineModule, pipelineSpec])

  // An agent can change the pipeline while it is shown. Edits that are not saved yet are never replaced.
  useEffect(() => {
    if (!isActive || activeModule !== 'pipeline' || !pipelineSpec || pipelineBusy) return
    let current = true
    const check = (): void => {
      if (document.hidden || JSON.stringify(pipelineSpec) !== shownPipelineRef.current) return
      void (request('pipeline-load', { pipelineId: pipelineSpec.id }) as unknown as Promise<{ ok: boolean; pipeline?: PipelineSpec; hasDraft?: boolean }>).then((loaded) => {
        if (!current || !loaded.ok || !loaded.pipeline) return
        if (JSON.stringify(loaded.pipeline) === shownPipelineRef.current && Boolean(loaded.hasDraft) === pipelineHasDraft) return
        setPipelinePreview(null)
        void loadPipelineModule(pipelineSpec.id)
      })
    }
    check()
    const timer = window.setInterval(check, 5000)
    return () => {
      current = false
      window.clearInterval(timer)
    }
  }, [activeModule, isActive, loadPipelineModule, pipelineBusy, pipelineHasDraft, pipelineSpec, request])

  const handleSavePipeline = useCallback(
    async (overrideSpec?: PipelineSpec) => {
      const target = overrideSpec ?? pipelineSpec
      if (!target) return
      setPipelineBusy(true)
      setStatusMessage('')
      try {
        const res = (await request('pipeline-save', {
          pipeline: target,
          revision: pipelineRevision
        })) as unknown as {
          ok: boolean
          message?: string
          pipeline?: PipelineSpec
          revision?: string
          synthesized?: boolean
          hasDraft?: boolean
        }
        if (res.ok && res.pipeline) {
          shownPipelineRef.current = JSON.stringify(res.pipeline)
          setPipelineSpec(res.pipeline)
          setPipelineRevision(res.revision ?? '')
          setPipelineSynthesized(Boolean(res.synthesized))
          setPipelineHasDraft(Boolean(res.hasDraft))
          setStatusMessage(
            t('Pipeline definition saved to .dyontop/pipelines.', '已保存。')
          )
        } else {
          setStatusMessage(res.message ?? t('Could not save pipeline.', '保存管道失败。'))
        }
      } finally {
        setPipelineBusy(false)
      }
    },
    [pipelineRevision, pipelineSpec, request, t]
  )

  const handleRunPipelinePreview = useCallback(
    async (nodeIdOverride?: string) => {
      if (!pipelineSpec) return
      setPipelineBusy(true)
      setStatusMessage('')
      try {
        const focusNode = nodeIdOverride ?? selectedNodeId ?? ''
        const res = (await request('pipeline-preview', {
          pipelineId: pipelineSpec.id,
          pipeline: pipelineSpec,
          nodeId: focusNode,
          limit: 200
        })) as unknown as PipelinePreviewPayload
        if (res.ok) {
          setPipelinePreview(res)
          if ((res.counts?.errorReview ?? 0) === 0 && (res.counts?.primary ?? 0) > 0) {
            setDwBuffer('primary')
          }
          setStatusMessage(
            t(
              `Preview ready: Primary ${res.counts?.primary ?? 0} · Error/Review ${res.counts?.errorReview ?? 0} · Filter ${res.counts?.filtered ?? 0} · Original ${res.counts?.originalShadow ?? 0}`,
              `预览完成：可用 ${res.counts?.primary ?? 0} 行，待检查 ${res.counts?.errorReview ?? 0} 行，已筛掉 ${res.counts?.filtered ?? 0} 行`
            )
          )
        } else {
          setStatusMessage(res.message ?? t('Pipeline preview failed.', '管道预览失败。'))
        }
      } finally {
        setPipelineBusy(false)
      }
    },
    [pipelineSpec, request, selectedNodeId, t]
  )

  const handleMaterializePipeline = useCallback(async (spec?: PipelineSpec) => {
    const target = spec ?? pipelineSpec
    if (!target) return
    setPipelineBusy(true)
    setStatusMessage('')
    try {
      const res = (await request('pipeline-materialize', {
        pipelineId: target.id,
        pipeline: target,
        updateProjectConfig: true
      })) as unknown as PipelineApplied
      if (res.ok) {
        await refreshOntologyDrafts(projectId)
        const reloaded = await request('project-config')
        if (reloaded.ok) setProjectInfo(reloaded)
        const rePreview = (await request('pipeline-preview', {
          pipelineId: target.id,
          pipeline: target,
          nodeId: spec ? '' : (selectedNodeId ?? ''),
          limit: 200
        })) as unknown as PipelinePreviewPayload
        if (rePreview.ok) setPipelinePreview(rePreview)
        setStatusMessage(appliedMessage(res, t))
      } else {
        setStatusMessage(res.message ?? t('Could not compile and apply pipeline.', '应用失败。'))
      }
    } finally {
      setPipelineBusy(false)
    }
  }, [pipelineSpec, projectId, request, selectedNodeId, t])

  const handleRestorePipeline = useCallback(async () => {
    if (!pipelineSpec) return
    const restored = (await request('pipeline-restore', { pipelineId: pipelineSpec.id })) as unknown as { ok: boolean; message?: string; pipeline?: PipelineSpec }
    if (!restored.ok || !restored.pipeline) {
      setStatusMessage(restored.message ?? t('Could not go back.', '没能恢复。'))
      return
    }
    setPipelinePreview(null)
    await loadPipelineModule(pipelineSpec.id)
    await handleMaterializePipeline(restored.pipeline)
  }, [handleMaterializePipeline, loadPipelineModule, pipelineSpec, request, t])

  const handleSaveOverride = useCallback(
    async (args: {
      row: DataWindowRow
      patches: Record<string, string>
      decision: 'PATCH_AND_ACCEPT' | 'REJECT_ROW' | 'REVERT'
    }) => {
      if (!pipelineSpec || !pipelinePreview) return
      setPipelineBusy(true)
      setStatusMessage('')
      try {
        const expectedOriginalValues: Record<string, string | null> = {}
        for (const col of Object.keys(args.patches)) {
          expectedOriginalValues[col] = args.row.originalCells?.[col] ?? null
        }
        const ovRes = (await request('pipeline-override-save', {
          pipelineId: pipelineSpec.id,
          rowAnchorKey: args.row.rowAnchorKey,
          nodeId: args.row.nodeId,
          keyDisplay: args.row.keyDisplay,
          keyValues: args.row.keyValues ?? {},
          expectedOriginalValues,
          cellPatches: args.patches,
          decision: args.decision,
          overridesRevision: pipelinePreview.overridesRevision ?? ''
        })) as unknown as { ok: boolean; message?: string; overridesRevision?: string }
        if (!ovRes.ok) {
          setStatusMessage(ovRes.message ?? t('Could not save override.', '保存失败。'))
          return
        }
        const reRun = (await request('pipeline-preview', {
          pipelineId: pipelineSpec.id,
          pipeline: pipelineSpec,
          nodeId: selectedNodeId ?? '',
          limit: 200
        })) as unknown as PipelinePreviewPayload
        if (reRun.ok) {
          setPipelinePreview(reRun)
          setStatusMessage(
            args.decision === 'PATCH_AND_ACCEPT'
              ? t(
                  `Override persisted and re-validated. Primary: ${reRun.counts?.primary ?? 0}, Error/Review: ${reRun.counts?.errorReview ?? 0}.`,
                  `已保存修改。可用 ${reRun.counts?.primary ?? 0} 行，待检查 ${reRun.counts?.errorReview ?? 0} 行。`
                )
              : args.decision === 'REJECT_ROW'
                ? t('Row marked as rejected in Filter buffer.', '已将该行标记为驳回并移入筛除区。')
                : t('Override reverted.', '已撤销该行人工覆写。')
          )
        }
      } finally {
        setPipelineBusy(false)
      }
    },
    [pipelinePreview, pipelineSpec, request, selectedNodeId, t]
  )

  useEffect(() => {
    if (!isActive || activeModule === 'ontology' || projectInfo?.ok || typeof window === 'undefined' || !window.dyontop) {
      return
    }
    let current = true
    void request('project-config').then((result) => {
      if (current && result.ok) setProjectInfo(result)
    })
    return () => {
      current = false
    }
  }, [activeModule, isActive, projectInfo?.ok, request])

  const sendCapsule = useCallback(
    async (capsule: WorkbenchContextCapsule, instruction: string): Promise<void> => {
      setAgentBusy(true)
      setStatusMessage('')
      try {
        const result = await sendCapsuleToSideBySideAgent({
          worktreeId,
          sourceGroupId: groupId,
          capsule,
          instruction
        })
        if (result.mode === 'copied-fallback') {
          setStatusMessage(
            t(
              'Context capsule copied to clipboard (open a chat tab to paste).',
              '内容已复制，请粘贴到聊天里。'
            )
          )
        } else if (result.mode === 'reused-split') {
          setStatusMessage(
            t(
              'Context capsule inserted into side-by-side Agent draft.',
              '已填到右侧聊天的输入框，检查后再发送。'
            )
          )
        } else {
          setStatusMessage(
            t(
              'Opened side-by-side Agent pane with context capsule draft.',
              '已在右侧打开聊天并填好内容，检查后再发送。'
            )
          )
        }
      } finally {
        setAgentBusy(false)
      }
    },
    [groupId, t, worktreeId]
  )

  const handleOpenSplitAgent = async (): Promise<void> => {
    await sendCapsule(
      {
        projectId,
        projectName,
        module: activeModule,
        kind: 'project',
        label: projectName,
        summary: {
          hasConfig: Boolean(projectInfo?.configured),
          hasLenses: Boolean(projectInfo?.config?.files?.lenses),
          sourceCount: sourceCount ?? undefined
        }
      },
      t(
        'Review the current project setup and propose the next high-value modeling or mapping step. Do not execute writes.',
        '请检视当前项目的本体与数据源状态，给出下一步建模或虚拟映射建议。请仅给出待审阅方案，勿执行写入。'
      )
    )
  }

  return (
    <section
      role="region"
      aria-label={`${projectName} · ${t('Dynamic ontology', '动态本体')}`}
      data-ontology-workbench-tab={projectId}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-border bg-card/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <img src={studioIcon} alt="" aria-hidden className="size-5 shrink-0" />
          <h2 className="truncate text-sm font-semibold">{projectName}</h2>
        </div>

        <nav
          aria-label={t('Workbench modules', '工作台模块')}
          className="flex flex-wrap items-center gap-1"
        >
          {MODULE_TABS.map(({ id, en, zh, icon: Icon }) => {
            const active = activeModule === id
            return (
              <button
                key={id}
                type="button"
                data-workbench-module={id}
                aria-pressed={active}
                onClick={() => setOntologyWorkbenchRoute(projectId, { module: id })}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-primary/60 bg-primary/10 text-foreground'
                    : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                <Icon size={13} aria-hidden />
                <span>{t(en, zh)}</span>
                {(id === 'ontology' && drafts?.ontology) || (id === 'actions' && drafts?.actionsDraft) ? (
                  <span className="size-1.5 rounded-full bg-amber-500" title={t('Has unpublished changes', '有未发布的修改')} />
                ) : null}
                {id === 'questions' && questionTrouble ? (
                  <span data-questions-trouble="" className="rounded bg-amber-500/15 px-1 text-xs tabular-nums text-amber-800 dark:text-amber-200" title={t('Answers that changed', '答案有变化的题')}>
                    {questionTrouble}
                  </span>
                ) : null}
                {id === 'sources' && sourceCount ? (
                  <span className="rounded bg-muted px-1 text-xs tabular-nums text-muted-foreground">
                    {sourceCount}
                  </span>
                ) : null}
              </button>
            )
          })}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 whitespace-nowrap"
            data-workbench-split-agent=""
            disabled={agentBusy}
            onClick={() => void handleOpenSplitAgent()}
          >
            <Columns2 size={14} />
            {t('Split with AI Agent', '并排打开聊天')}
          </Button>
        </div>
      </header>
      <OntologyPublishBar
        projectId={projectId}
        projectName={projectName}
        visible={isActive}
        className="rounded-none border-x-0 border-t-0 px-4"
        onAskAgent={(prompt) =>
          void sendCapsule(
            { projectId, projectName, module: activeModule, kind: 'project', label: projectName, summary: {} },
            prompt
          )
        }
      />
      {statusMessage ? (
        <div
          role="status"
          data-workbench-capsule-status=""
          className="border-b border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
        >
          {statusMessage}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeModule === 'sources' ? (
          <DataSourcesPanel
            projectId={projectId}
            projectName={projectName}
            request={request}
            chinese={chinese}
            onSendCapsule={sendCapsule}
            onCountChanged={setSourceCount}
            onOpenPipeline={(pipelineId, nodeId) => {
              setPipelinePreview(null)
              void loadPipelineModule(pipelineId).then(() => {
                if (nodeId) setSelectedNodeId(nodeId)
                setOntologyWorkbenchRoute(projectId, { module: 'pipeline' })
              })
            }}
            onShowOntology={(focusClass) => setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'modeler', focusClass })}
            onShowObjects={() => setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'graph' })}
          />
        ) : null}

        {activeModule === 'pipeline' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-pipeline-module="">
            <PipelineBuilderPane
              projectId={projectId}
              projectName={projectName}
              request={request}
              chinese={chinese}
              pipeline={pipelineSpec}
              pipelines={pipelines}
              revision={pipelineRevision}
              synthesized={pipelineSynthesized}
              hasDraft={pipelineHasDraft}
              hasPrevious={pipelineHasPrevious}
              onRestorePrevious={handleRestorePipeline}
              selectedNodeId={selectedNodeId}
              preview={pipelinePreview}
              busy={pipelineBusy}
              onSelectPipeline={(nextId) => {
                if (nextId !== activePipelineId) {
                  setPipelinePreview(null)
                  void loadPipelineModule(nextId)
                }
              }}
              onReloadPipelines={(nextId) => {
                setPipelinePreview(null)
                void loadPipelineModule(nextId)
              }}
              onSelectNode={(nextNodeId) => {
                setSelectedNodeId(nextNodeId)
                if (nextNodeId && pipelinePreview) {
                  void handleRunPipelinePreview(nextNodeId)
                }
              }}
              onChangePipeline={(nextSpec) => setPipelineSpec(nextSpec)}
              onSavePipeline={handleSavePipeline}
              onRunPreview={handleRunPipelinePreview}
              onMaterialize={handleMaterializePipeline}
              onDraftAccepted={(loaded, nextRev, apply) => {
                shownPipelineRef.current = JSON.stringify(loaded)
                setPipelineSpec(loaded)
                setPipelineRevision(nextRev)
                setPipelines((prev) => prev.map((item) => item.id === loaded.id ? { ...item, name: loaded.name } : item))
                setPipelineSynthesized(false)
                setPipelineHasDraft(false)
                void (apply ? handleMaterializePipeline(loaded) : handleRunPipelinePreview())
              }}
              onSendCapsule={sendCapsule}
              onImported={(res) => {
                setProjectInfo(res)
                setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'graph' })
              }}
            />
            <SemanticDataWindow
              projectId={projectId}
              projectName={projectName}
              chinese={chinese}
              preview={pipelinePreview}
              activeBuffer={dwBuffer}
              onSelectBuffer={setDwBuffer}
              busy={pipelineBusy}
              onSaveOverride={handleSaveOverride}
              onSendCapsule={sendCapsule}
            />
          </div>
        ) : null}

        {activeModule === 'ontology' ? (
          <OntologyWorkspace
            key={projectId}
            projectId={projectId}
            projectName={projectName}
            chinese={chinese}
            initialTab={innerTab === 'import' || innerTab === 'runtime' ? 'graph' : innerTab}
            openSeq={route?.seq}
            embedded
            onProjectLoaded={setProjectInfo}
            onSendCapsule={sendCapsule}
          />
        ) : null}

        {activeModule === 'questions' ? (
          <QuestionsPane
            projectId={projectId}
            projectName={projectName}
            request={request}
            chinese={chinese}
            visible={isActive}
            publishedSeq={publishedSeq}
            onSendCapsule={sendCapsule}
            onShowClass={(focusClass) => setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'modeler', focusClass })}
            onOpenQuery={() => setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'query' })}
            onTroubleChanged={setQuestionTrouble}
          />
        ) : null}

        {activeModule === 'actions' ? (
          <ActionsFunctionsPane
            projectId={projectId}
            projectName={projectName}
            request={request}
            chinese={chinese}
            onSendCapsule={sendCapsule}
            onConfigure={() =>
              setOntologyWorkbenchRoute(projectId, { module: 'ontology', innerTab: 'config' })
            }
          />
        ) : null}
      </div>
    </section>
  )
}
