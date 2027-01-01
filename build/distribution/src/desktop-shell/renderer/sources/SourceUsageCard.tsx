import { ArrowRight, ChevronDown, Sparkles } from 'lucide-react'
import { Fragment, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useBilingualText } from '../common/use-bilingual-text'
import type { DataSourceEntry, SourceCategory } from './DataSourcesPanel'
import type { Request } from '../OntologyWorkspace'
import { UsageStageDetail } from './UsageStageDetail'

export type UsageStep = {
  type: string
  label: string
  mappings?: string[]
  sql?: string
  nodeId?: string
  config?: Record<string, unknown>
}

export type UsagePath = {
  kind: 'endpoint' | 'database' | 'mapping' | 'load' | 'facts' | 'copied' | 'cited' | 'pipeline'
  state: 'active' | 'pending'
  steps: UsageStep[]
  classes: { iri: string; label: string; modeled: boolean }[]
  note?: string
  facts?: number
  total?: number
  examples?: string[][]
  pipelineId?: string
  pipelineName?: string
}

export type SourceUsage = {
  state: 'active' | 'pending' | 'unused'
  paths: UsagePath[]
  unmappedTables?: string[]
}

export type SourceUsageReport = {
  ok: boolean
  sources?: Record<string, SourceUsage>
}

const STATE_TONE = {
  active: { dot: 'bg-emerald-500', badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300', en: 'In use', zh: '已接入' },
  pending: { dot: 'bg-amber-500', badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', en: 'Not in effect', zh: '未生效' },
  unused: { dot: 'bg-muted-foreground/50', badge: 'bg-muted text-muted-foreground', en: 'Not connected', zh: '未接入' }
} as const

export function SourceUsageMark({ state, chinese }: { state: SourceUsage['state']; chinese: boolean }): React.JSX.Element {
  const tone = STATE_TONE[state]
  return (
    <span data-source-usage-mark={state} className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <span className={`size-1.5 rounded-full ${tone.dot}`} />
      {chinese ? tone.zh : tone.en}
    </span>
  )
}

const HOW_TO: Record<SourceCategory, readonly (readonly [string, string])[]> = {
  'structured-file': [
    ['Prepare a pipeline: which class a row stands for, what identifies it, which rows to keep', '准备一条加工流程：一行对应哪个类、靠哪几列区分、要留下哪些行'],
    ['Click Use and apply. The rows go into the project database', '点“采用并应用到本体”，数据会放进项目数据库'],
    ['Publish to make it take effect', '点“一键发布”，就能查到了']
  ],
  'vkg-jdbc': [
    ['Choose the class one row of a table stands for', '选好表里一行对应哪个类'],
    ['Match the columns to properties and relations', '把列对应到属性和关系'],
    ['Publish to make it take effect', '发布后生效']
  ],
  'kg-source': [
    ['Pick the facts you need', '挑出需要的事实'],
    ['Match them to the classes and relations of the ontology', '对应到本体里的类和关系'],
    ['Confirm, and they are added to the project facts', '你确认后写进项目事实']
  ],
  'unstructured-doc': [
    ['Extract facts from the text, each with its source', '从原文里抽取事实，每条都带出处'],
    ['Check them one by one', '你逐条核对'],
    ['Approved facts are added to the project facts', '通过的写进项目事实']
  ]
}

const fileName = (path: string): string => path.split('/').pop() ?? path

export function SourceUsageCard({
  source,
  name,
  usage,
  databaseId,
  factsId,
  request,
  chinese,
  onSelectSource,
  onAskAgent,
  onExtractionChanged,
  onShowContent,
  onShowObjects,
  onConnect,
  onOpenPipeline,
  onShowOntology
}: {
  source: DataSourceEntry
  name: string
  usage: SourceUsage | undefined
  databaseId: string | undefined
  factsId: string | undefined
  request: Request
  chinese: boolean
  onSelectSource: (sourceId: string) => void
  onAskAgent: (instruction: string) => void
  onExtractionChanged: () => void
  onShowContent: () => void
  onShowObjects: () => void
  onConnect: () => void
  onOpenPipeline: (pipelineId?: string, nodeId?: string) => void
  onShowOntology: (classIri?: string) => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  // The opened stage, as "path:step". The classes come after the last step.
  const [opened, setOpened] = useState<string | null>(null)
  useEffect(() => setOpened(null), [source.id])

  const stepText = (step: UsageStep): { kind: string; label: string; title: string } => {
    if (step.type === 'mapping') {
      const names = step.mappings ?? []
      return { kind: t('Mapping', '映射'), label: t(`${names.length} rule(s)`, `${names.length} 条规则`), title: names.join('\n') }
    }
    const kinds: Record<string, string> = {
      script: t('Load script', '导入脚本'),
      table: t('Database table', '数据库表'),
      facts: t('Project facts', '项目事实'),
      'rule-transform': t('Clean', '清洗'),
      'llm-extract': t('Extract', '抽取'),
      'human-review': t('Review', '人工核对'),
      'ontology-output': t('Output', '输出')
    }
    const label = step.type === 'script' || step.type === 'facts' ? fileName(step.label) : step.label
    return { kind: kinds[step.type] ?? step.type, label, title: step.label }
  }

  const pathTitle = (path: UsagePath): string => {
    switch (path.kind) {
      case 'endpoint': return t('Asked directly at each query, together with the project', '查询时直接去问它，和项目里的数据一起回答')
      case 'load': return t('Loaded into the project database, then mapped', '先导入项目数据库，再映射到本体')
      case 'database': return t('Table mapped to the ontology', '表映射到本体')
      case 'mapping': return t('Mapped to the ontology', '直接映射到本体')
      case 'facts': return t(`Read directly: ${path.facts} fact(s)`, `直接读入，共 ${path.facts} 条事实`)
      case 'copied': return t(`${path.facts} of its ${path.total} statements are in the project facts`, `${path.total} 条里有 ${path.facts} 条已写进项目事实`)
      case 'cited': return t(`${path.facts} project fact(s) name it as their source`, `项目里有 ${path.facts} 条事实以它为出处`)
      case 'pipeline': return t(`Pipeline "${path.pipelineName}"`, `加工流程「${path.pipelineName}」`)
    }
  }

  // Reviewed facts are written when a pipeline is applied; cleaned tables still need a table and a mapping.
  const reviewed = source.category === 'kg-source' || source.category === 'unstructured-doc'
  const noteText = (path: UsagePath): string => {
    switch (path.note) {
      case 'pipeline-draft': return reviewed
        ? t('This pipeline is still a draft. Use it first, then extract and review its facts here.', '这条流程还是草稿。先采用，再回到这里抽取和核对。')
        : t('This pipeline is still a draft. Use and apply it, then publish.', '这条流程还是草稿。点“采用并应用到本体”，再一键发布，就会生效。')
      case 'pipeline-not-applied': return reviewed
        ? t('The pipeline is saved. Review the facts it finds and click Apply to ontology to add them.', '流程已保存。核对它找到的事实，再点“应用到本体”，才会写入。')
        : t('The pipeline is saved but not applied. Open it and click Apply to ontology.', '流程已保存，还没应用。打开它，点“应用到本体”。')
      case 'extract-not-run': return t('Nothing has been extracted from this document yet. Click Extract to start.', '这份文档还没有抽取过。点上面的“抽取”开始。')
      case 'extract-review': return t('Facts were found but not added yet. Click Extract to see them.', '已经找到一些事实，还没写入。点上面的“抽取”查看。')
      case 'extract-apply': return t('You approved some facts that are not added yet. Click Review to add them.', '有核对通过的事实还没写入。点上面的“人工核对”，再点写入。')
      case 'extract-empty': return t('It was extracted, but there is nothing to add. Click Extract for the reason.', '抽取过，但没有可写入的事实。点上面的“抽取”看原因。')
      case 'pipeline-publish': return t('Everything is ready. Click Publish at the top to make it take effect.', '都准备好了，点上方“一键发布”就生效。')
      case 'pipeline-outdated': return t('The file or the pipeline changed after it was applied. Apply it again to use the new content.', '应用之后，文件或流程又改过。再点一次“应用到本体”，就会用上新内容。')
      case 'not-loaded': return t('The script has not been run, so the database has no such table yet.', '脚本还没运行过，数据库里还没有这张表。')
      case 'not-mapped': return t('The table is in the database, but no mapping uses it yet.', '数据已经在数据库里，但还没有映射用到它。')
      case 'table-missing': return t('The mapping reads this table, but the database does not have it.', '映射要读这张表，但数据库里没有。')
      case 'file-newer': return t('The file changed after the database did. Load it again to use the new content.', '文件比数据库更新，要重新导入才会用上新内容。')
      default:
        return path.classes.length === 0 && path.kind !== 'endpoint' && path.kind !== 'cited' && path.state === 'active'
          ? t('Can be queried, but does not belong to any class of the ontology yet.', '能查询到，但还没有归到本体的任何一个类。')
          : ''
    }
  }

  if (!usage) {
    return (
      <div data-source-usage="loading" className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
        {t('Checking how this data is used…', '正在查看接入情况…')}
      </div>
    )
  }

  const toggle = (path: number, step: number): void => {
    const key = `${path}:${step}`
    setOpened((current) => (current === key ? null : key))
  }
  const tone = STATE_TONE[usage.state]
  const summary = {
    active: t('The ontology already uses this data. This is the way it takes. Click any part for details.', '本体已经用上了这份数据，它是这样进来的。点任意一块看详情。'),
    pending: t('Some steps are done, but queries cannot see this data yet.', '已经做了一部分，但现在还查不到这份数据。'),
    unused: t('Nothing uses this data yet, so the ontology and queries cannot see it.', '现在没有任何地方用到它，本体和查询里都看不到。')
  }[usage.state]

  return (
    <div data-source-usage={usage.state} className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-semibold">{t('Connection', '接入情况')}</h4>
          <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${tone.badge}`}>{chinese ? tone.zh : tone.en}</span>
        </div>
        <p className="text-sm text-muted-foreground">{summary}</p>
      </div>

      {usage.paths.map((path, index) => {
        const note = noteText(path)
        return (
          <div key={index} data-source-usage-path={path.kind} className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-medium">
                <span className={`size-1.5 shrink-0 rounded-full ${STATE_TONE[path.state].dot}`} />
                {pathTitle(path)}
              </span>
              {path.pipelineId ? (
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-source-open-pipeline={path.pipelineId} onClick={() => onOpenPipeline(path.pipelineId)}>
                  {path.note === 'pipeline-draft' ? t('Review the draft', '去看草稿') : t('Open pipeline', '打开流程')}
                </Button>
              ) : null}
            </div>
            <ol className="flex flex-wrap items-stretch gap-1.5">
              <Stage kind={t('This data', '这份数据')} label={name} title={t('Show its content below', '看下面的内容')} onClick={onShowContent} />
              {path.steps.map((step, stepIndex) => {
                const text = stepText(step)
                return (
                  <Fragment key={stepIndex}>
                    <Arrow />
                    <Stage kind={text.kind} label={text.label} title={text.title} open={opened === `${index}:${stepIndex}`} onClick={() => toggle(index, stepIndex)} />
                  </Fragment>
                )
              })}
              {path.classes.length > 0 ? (
                <>
                  <Arrow />
                  <Stage
                    kind={t('Classes', '本体的类')}
                    label={path.classes.map(({ label, modeled }) => modeled ? label : t(`${label} (not in the ontology)`, `${label}（本体里还没有）`)).join(t(', ', '、'))}
                    title={path.classes.map(({ iri }) => iri).join('\n')}
                    strong
                    open={opened === `${index}:${path.steps.length}`}
                    onClick={() => toggle(index, path.steps.length)}
                  />
                </>
              ) : null}
            </ol>
            {opened?.startsWith(`${index}:`) ? (
              <UsageStageDetail
                path={path}
                step={path.steps[Number(opened.split(':')[1])]}
                databaseId={databaseId}
                factsId={factsId}
                currentId={source.id}
                request={request}
                chinese={chinese}
                onSelectSource={onSelectSource}
                onAskAgent={onAskAgent}
                onExtractionChanged={onExtractionChanged}
                onOpenPipeline={onOpenPipeline}
                onShowOntology={onShowOntology}
                onShowObjects={onShowObjects}
              />
            ) : null}
            {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
          </div>
        )
      })}

      {usage.unmappedTables?.length ? (
        <p className="text-xs text-muted-foreground">
          {t('Tables not used yet: ', '还没用上的表：')}
          {usage.unmappedTables.join(t(', ', '、'))}
        </p>
      ) : null}

      {usage.state !== 'active' ? (
        <div className="space-y-3">
          {usage.state === 'unused' ? (
            <div className="space-y-1.5">
              <p className="text-xs font-medium">{t('How to connect it', '怎么接入')}</p>
              <ol className="space-y-1 text-sm text-muted-foreground">
                {HOW_TO[source.category].map(([en, zh], index) => (
                  <li key={en} className="flex gap-2">
                    <span className="tabular-nums">{index + 1}.</span>
                    {t(en, zh)}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" data-source-agent-action="mapping" onClick={onConnect}>
              <Sparkles size={13} />
              {usage.state === 'unused' ? t('Ask an agent to connect it', '让智能体接入') : t('Ask an agent to finish it', '让智能体接着做完')}
            </Button>
            {source.category !== 'vkg-jdbc' ? (
              <Button type="button" size="sm" variant="outline" onClick={() => onOpenPipeline()}>
                {t('Build the pipeline myself', '自己搭加工流程')}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" onClick={() => onShowOntology()}>
                {t('Map it myself on the model page', '去模型页自己映射')}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Arrow(): React.JSX.Element {
  return (
    <li aria-hidden className="flex items-center text-muted-foreground">
      <ArrowRight size={14} />
    </li>
  )
}

function Stage({
  kind,
  label,
  title,
  strong = false,
  open,
  onClick
}: {
  kind: string
  label: string
  title?: string
  strong?: boolean
  /** Left out for a stage that does not open anything here. */
  open?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <li className="min-w-0 max-w-64">
      <button
        type="button"
        data-usage-stage={kind}
        title={title}
        aria-expanded={open}
        onClick={onClick}
        className={`h-full w-full cursor-pointer rounded-md border px-2.5 py-1.5 text-left transition-colors hover:border-primary/60 hover:bg-accent ${
          open ? 'border-primary bg-accent' : strong ? 'border-primary/50 bg-primary/5' : 'border-border bg-card'
        }`}
      >
        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          {kind}
          {open === undefined ? null : <ChevronDown size={12} className={open ? 'rotate-180' : undefined} />}
        </span>
        <span className="block break-words text-xs font-medium">{label}</span>
      </button>
    </li>
  )
}
