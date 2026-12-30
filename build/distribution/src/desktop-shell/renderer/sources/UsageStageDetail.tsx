import { ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useBilingualText } from '../common/use-bilingual-text'
import type { ConceptGraphScene, TriplesMapSummary } from '../modeler/modeler-types'
import type { Request } from '../OntologyWorkspace'
import { ExtractionPanel } from './ExtractionPanel'
import { SampleRowsTable, shortName } from './SampleRowsTable'
import type { UsagePath, UsageStep } from './SourceUsageCard'

type Rows = { ok: boolean; columns?: string[]; rows?: unknown[][]; totalRows?: number; truncated?: boolean; message?: string }
type Binding = { column: string; property: string }

/** The report lists at most this many facts. */
const MAX_EXAMPLES = 8

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

/** What one stage on the way into the ontology contains, and where to change it. */
export function UsageStageDetail({
  path,
  step,
  databaseId,
  factsId,
  currentId,
  request,
  chinese,
  onSelectSource,
  onAskAgent,
  onExtractionChanged,
  onOpenPipeline,
  onShowOntology,
  onShowObjects
}: {
  path: UsagePath
  /** Undefined for the classes at the end. */
  step: UsageStep | undefined
  databaseId: string | undefined
  factsId: string | undefined
  currentId: string
  request: Request
  chinese: boolean
  onSelectSource: (sourceId: string) => void
  onAskAgent: (instruction: string) => void
  onExtractionChanged: () => void
  onOpenPipeline: (pipelineId?: string, nodeId?: string) => void
  onShowOntology: (classIri?: string) => void
  onShowObjects: () => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  const table = step?.type === 'table' ? step.label : ''
  const needsModel = !step || step.type === 'mapping'
  const [rows, setRows] = useState<Rows | null>(null)
  const [scene, setScene] = useState<ConceptGraphScene | null>(null)

  useEffect(() => {
    if (!table || !databaseId) return
    let current = true
    setRows(null)
    void (request('source-sample', { sourceId: databaseId, table, limit: 10 }) as unknown as Promise<Rows>)
      .catch((reason: unknown) => ({ ok: false, message: String(reason) }))
      .then((result) => {
        if (current) setRows(result)
      })
    return () => {
      current = false
    }
  }, [databaseId, request, table])

  useEffect(() => {
    if (!needsModel) return
    let current = true
    void (request('modeler-scene') as unknown as Promise<ConceptGraphScene>).then((result) => {
      if (current && result.ok) setScene(result)
    })
    return () => {
      current = false
    }
  }, [needsModel, request])

  const propertyName = (iri: string): string =>
    [...(scene?.dataProperties ?? []), ...(scene?.objectProperties ?? [])].find((item) => item.iri === iri)?.label ?? shortName(iri)
  const className = (iri: string): string => path.classes.find((item) => item.iri === iri)?.label ?? shortName(iri)
  const bindingsOf = (mapping: TriplesMapSummary): Binding[] =>
    mapping.propertyBindings.map((item) => ({
      column: item.column || shortName(item.targetIriTemplate),
      property: propertyName(item.propertyIri)
    }))
  const loading = <p className="text-xs text-muted-foreground">{t('Opening…', '正在打开…')}</p>

  let content: React.ReactNode = null
  let actions: React.ReactNode = null

  if (!step) {
    content = (
      <ul className="space-y-2">
        {path.classes.map(({ iri, label, modeled }) => {
          const node = scene?.nodes.find((item) => item.iri === iri)
          return (
            <li key={iri} className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium">{label}</p>
                {node?.attributes.length ? (
                  <p className="break-words text-xs text-muted-foreground">
                    {t('Properties: ', '属性：')}
                    {node.attributes.map((item) => item.label).join(t(', ', '、'))}
                  </p>
                ) : null}
              </div>
              {modeled ? (
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-usage-open-class={iri} onClick={() => onShowOntology(iri)}>
                  {t('Show in the model', '在模型里看')}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">{t('Not in the ontology yet', '本体里还没有')}</span>
              )}
            </li>
          )
        })}
      </ul>
    )
    actions = path.state === 'active' ? (
      <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-usage-open-objects="" onClick={onShowObjects}>
        {t('See the objects', '看具体的对象')}
      </Button>
    ) : null
  } else if (step.type === 'table') {
    content = !databaseId ? null : !rows ? loading : rows.ok && rows.columns?.length ? (
      <SampleRowsTable
        columns={rows.columns}
        rows={rows.rows ?? []}
        total={rows.truncated ? undefined : rows.totalRows}
        title={table}
        chinese={chinese}
      />
    ) : (
      <p className="text-xs text-muted-foreground">
        {t('The content cannot be shown. ', '暂时看不到内容。')}
        {rows.message ?? ''}
      </p>
    )
    actions = databaseId && databaseId !== currentId ? (
      <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => onSelectSource(databaseId)}>
        {t('Open the project database', '打开项目数据库')}
      </Button>
    ) : null
  } else if (step.type === 'mapping') {
    const mappings = (scene?.mappings ?? []).filter((item) => step.mappings?.includes(item.mappingId))
    content = !scene ? loading : (
      <ul className="space-y-3">
        {mappings.map((mapping) => (
          <li key={mapping.mappingId} data-usage-mapping={mapping.mappingId} className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                {t('Each row stands for one ', '每一行对应一个 ')}
                <span className="font-medium">{mapping.classIris.map(className).join(t(', ', '、'))}</span>
              </p>
              {mapping.classIris[0] ? (
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => onShowOntology(mapping.classIris[0])}>
                  {t('Change on the model page', '去模型页修改')}
                </Button>
              ) : null}
            </div>
            <Bindings items={bindingsOf(mapping)} />
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer hover:text-foreground">{t('Show the query', '看查询语句')}</summary>
              <Code text={mapping.sourceSql} />
            </details>
          </li>
        ))}
        {mappings.length === 0 ? <li className="text-xs text-muted-foreground">{t('These rules were changed. Refresh the page.', '这些规则刚改过，请刷新页面。')}</li> : null}
      </ul>
    )
  } else if (step.type === 'script') {
    content = (
      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">
          {t(`This statement in ${step.label} loads the file:`, `${step.label} 里的这句负责把文件导进数据库：`)}
        </p>
        <Code text={step.sql ?? ''} />
      </div>
    )
  } else if (step.type === 'facts') {
    content = path.examples?.length ? (
      <SampleRowsTable
        columns={[t('Subject', '对象'), t('Relation', '关系'), t('Value', '值')]}
        rows={path.examples}
        total={path.examples.length < MAX_EXAMPLES ? path.examples.length : undefined}
        title={t('Related facts', '相关的事实')}
        chinese={chinese}
        shortNames
      />
    ) : null
    actions = factsId && factsId !== currentId ? (
      <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => onSelectSource(factsId)}>
        {t('Open the project facts', '打开项目事实')}
      </Button>
    ) : null
  } else if ((step.type === 'llm-extract' || step.type === 'human-review') && path.pipelineId) {
    content = (
      <ExtractionPanel
        pipelineId={path.pipelineId}
        accepted={path.note !== 'pipeline-draft'}
        request={request}
        chinese={chinese}
        onAskAgent={onAskAgent}
        onChanged={onExtractionChanged}
      />
    )
  } else {
    const config = step.config ?? {}
    const bindings = (Array.isArray(config.propertyMappings) ? (config.propertyMappings as Record<string, unknown>[]) : []).map((item) => ({
      column: textOf(item.column),
      property: shortName(textOf(item.propertyIri))
    }))
    const facts: [string, string][] = [
      [t('Keep rows where', '只留下'), textOf(config.filterExpression)],
      [t('Identified by', '靠这几列区分每一行'), listOf(config.keyColumns).join(t(', ', '、'))],
      [t('Must have a value', '不能为空'), listOf(config.nonNullColumns).join(t(', ', '、'))],
      [t('Address of each object', '每个对象的网址'), textOf(config.iriTemplate)]
    ]
    const known = facts.filter(([, value]) => value)
    content = (
      <div className="space-y-2">
        {known.length > 0 ? (
          <dl className="space-y-1 text-xs">
            {known.map(([name, value]) => (
              <div key={name} className="flex flex-wrap gap-x-2">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="break-all font-mono">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {bindings.length > 0 ? <Bindings items={bindings} /> : null}
        {known.length === 0 && bindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {step.type === 'ontology-output' && path.pipelineId && path.note?.startsWith('extract')
              ? t('Approved facts are added to the project facts together with their source.', '核对通过的事实会连同出处一起写进项目事实。')
              : t('This step has no extra settings.', '这一步没有额外设置。')}
          </p>
        ) : null}
      </div>
    )
    actions = (
      <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-usage-open-step={step.nodeId} onClick={() => onOpenPipeline(path.pipelineId, step.nodeId)}>
        {t('Open this step', '打开这一步')}
      </Button>
    )
  }

  return (
    <div data-usage-detail={step?.type ?? 'classes'} className="space-y-2.5 rounded-md border border-border bg-card p-3">
      {content}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  )
}

function Bindings({ items }: { items: Binding[] }): React.JSX.Element | null {
  if (items.length === 0) return null
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((item, index) => (
        <li key={index} className="inline-flex items-center gap-1.5 rounded border border-border bg-muted/30 px-2 py-1 text-xs">
          <span className="font-mono text-muted-foreground">{item.column}</span>
          <ArrowRight size={11} className="text-muted-foreground" />
          <span className="font-medium">{item.property}</span>
        </li>
      ))}
    </ul>
  )
}

function Code({ text }: { text: string }): React.JSX.Element {
  return <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2.5 font-mono text-xs text-foreground">{text}</pre>
}
