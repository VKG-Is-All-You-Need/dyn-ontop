import { Check, RotateCcw, Sparkles, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useBilingualText } from '../common/use-bilingual-text'
import { ReviewModeSwitch } from '../common/ReviewModeSwitch'
import type { Request } from '../OntologyWorkspace'
import { ExtractedFacts, type Candidate } from './ExtractedFacts'

type Extraction = {
  ok: boolean
  message?: string
  state?: 'none' | 'found'
  /** Verified facts are added without waiting for the user. */
  automatic?: boolean
  by?: 'agent' | 'rules'
  at?: string
  note?: string
  documentChanged?: boolean
  candidates?: Candidate[]
  total?: number
  waiting?: number
  approved?: number
  rejected?: number
  applied?: number
  overridesRevision?: string
}

/** An agent can submit facts while this is open. */
const POLL_MS = 5000

/** The facts found in a document, kept in the project, and the user's decision about each of them. */
export function ExtractionPanel({
  pipelineId,
  accepted,
  request,
  chinese,
  onAskAgent,
  onChanged
}: {
  pipelineId: string
  /** False while the pipeline itself is a draft; its facts can be reviewed but not added. */
  accepted: boolean
  request: Request
  chinese: boolean
  onAskAgent: (instruction: string) => void
  onChanged: () => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [found, setFound] = useState<Extraction | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const read = useCallback(async (): Promise<Extraction> => {
    const result = (await request('pipeline-extraction', { pipelineId })) as unknown as Extraction
    setFound(result)
    return result
  }, [pipelineId, request])

  useEffect(() => {
    void read()
    const timer = setInterval(() => {
      if (!document.hidden && !busy) void read()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [busy, read])

  // A message is about the result it was shown with.
  useEffect(() => {
    if (found?.by === 'agent') setMessage('')
  }, [found?.at, found?.by])

  async function run(action: () => Promise<string>): Promise<void> {
    setBusy(true)
    setMessage('')
    try {
      setMessage(await action())
      await read()
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const findWithRules = (): Promise<void> => run(async () => {
    const result = (await request('pipeline-extract', { pipelineId })) as unknown as Extraction
    if (!result.ok) return result.message ?? t('Could not read the document.', '没能读取文档。')
    return result.total ? '' : t('The built-in rules found nothing. They only know sentences like "A belongs to B".', '内置规则只认得“甲 属于 乙”这类句子，复杂的文档请让智能体来抽。')
  })

  async function saveDecision(item: Candidate, decision: 'PATCH_AND_ACCEPT' | 'REJECT_ROW' | 'REVERT', revision: string): Promise<{ ok: boolean; overridesRevision?: string; message?: string }> {
    return (await request('pipeline-override-save', {
      pipelineId,
      rowAnchorKey: item.anchorKey,
      nodeId: 'human-review',
      keyDisplay: item.item,
      cellPatches: {},
      decision,
      overridesRevision: revision
    })) as unknown as { ok: boolean; overridesRevision?: string; message?: string }
  }

  const decide = (items: Candidate[], decision: 'PATCH_AND_ACCEPT' | 'REJECT_ROW' | 'REVERT'): Promise<void> => run(async () => {
    let revision = found?.overridesRevision ?? ''
    for (const item of items) {
      const result = await saveDecision(item, decision, revision)
      if (!result.ok) return result.message ?? t('Could not save the decision.', '没能保存。')
      revision = result.overridesRevision ?? ''
    }
    return ''
  })

  const remove = (item: Candidate): Promise<void> => run(async () => {
    const result = (await request('pipeline-extraction-remove', { pipelineId, choiceId: item.id })) as unknown as { ok: boolean; message?: string }
    return result.ok ? '' : (result.message ?? t('Could not remove it.', '没能撤掉。'))
  })

  /** Take back a rejection; without a review the fact is added again at once. */
  const bringBack = (item: Candidate): Promise<void> => run(async () => {
    const result = await saveDecision(item, 'REVERT', found?.overridesRevision ?? '')
    if (!result.ok) return result.message ?? t('Could not save the decision.', '没能保存。')
    if (found?.automatic && accepted) await request('pipeline-materialize', { pipelineId, scope: 'facts' })
    return ''
  })

  const apply = (): Promise<void> => run(async () => {
    const result = (await request('pipeline-materialize', { pipelineId, scope: 'facts' })) as unknown as { ok: boolean; factsUpdated?: boolean; message?: string }
    return result.ok && result.factsUpdated
      ? t('Added to the project facts. Queries can use them now.', '已写入项目事实，现在就能查到。')
      : (result.message ?? t('Nothing was added.', '没有写入任何内容。'))
  })

  const askAgent = (): void => onAskAgent(t(
    `Find facts in the documents of pipeline "${pipelineId}". First see the classes and properties with workspace_ontology_inspect(view="tbox"), then read every section with workspace_source_sample. Submit what the text really states with workspace_pipeline_extract, each entry with an exact quote. If nothing fits the ontology, submit only a note that says why in plain words. Do not edit the facts file yourself.`,
    `请从加工流程「${pipelineId}」的文档里找出事实。先用 workspace_ontology_inspect(view="tbox") 看有哪些类和属性，再用 workspace_source_sample 把每一段读完。然后用 workspace_pipeline_extract 提交原文确实写到的内容，每条都附上一字不差的原文。如果没有符合本体的内容，就只提交 note，用大白话说明原因。不要自己改事实文件。`
  ))

  if (!found) return <p className="text-xs text-muted-foreground">{t('Opening…', '正在打开…')}</p>
  if (!found.ok) return <p role="alert" className="text-xs text-destructive">{found.message}</p>

  const items = found.candidates ?? []
  const waiting = items.filter((item) => item.state === 'waiting')
  const automatic = Boolean(found.automatic)
  const ready = (found.approved ?? 0) + (automatic ? waiting.length : 0)
  const count = (kind: Candidate['kind']): number => items.filter((item) => item.kind === kind).length
  const when = found.at ? new Date(found.at).toLocaleString(chinese ? 'zh-CN' : 'en') : ''
  const who = found.by === 'agent' ? t('an agent', '智能体') : t('built-in rules', '内置规则')

  const danger = 'hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive'
  /** What the user can do with one entry. An added entry needs no label; that is the normal case. */
  function controls(item: Candidate, whole = false): React.JSX.Element {
    if (item.state === 'waiting' && !automatic) {
      return (
        <>
          <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" data-extraction-approve="" disabled={busy} onClick={() => void decide([item], 'PATCH_AND_ACCEPT')}>
            <Check size={12} />
            {t('Approve', '通过')}
          </Button>
          <Button type="button" size="icon" variant="outline" className={`size-6 ${danger}`} title={t('Reject', '驳回')} aria-label={t('Reject', '驳回')} data-extraction-reject="" disabled={busy} onClick={() => void decide([item], 'REJECT_ROW')}>
            <X size={12} />
          </Button>
        </>
      )
    }
    if (item.state === 'applied' || (item.state === 'waiting' && automatic)) {
      const applied = item.state === 'applied'
      return (
        <>
          {applied ? null : <span className="text-xs text-muted-foreground">{t('Not added yet', '还没写入')}</span>}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={`h-6 gap-1 px-2 text-xs ${danger}`}
            title={item.kind === 'object' ? t('Its values and relations are removed too', '它的属性和关系会一起撤掉') : undefined}
            data-extraction-remove=""
            disabled={busy}
            onClick={() => void (applied ? remove(item) : decide([item], 'REJECT_ROW'))}
          >
            <Trash2 size={12} />
            {!applied ? t('Leave out', '不要') : whole ? t('Remove this object', '撤掉整个对象') : t('Remove', '撤掉')}
          </Button>
        </>
      )
    }
    return (
      <>
        <span className="text-xs text-muted-foreground">
          {item.state === 'approved' ? t('Approved', '已通过') : automatic ? t('Removed', '已撤掉') : t('Rejected', '已驳回')}
        </span>
        <Button type="button" size="sm" variant="outline" className="h-6 gap-1 px-2 text-xs" data-extraction-restore="" disabled={busy} onClick={() => void bringBack(item)}>
          <RotateCcw size={12} />
          {item.state === 'rejected' ? t('Put back', '放回') : t('Decide again', '重新决定')}
        </Button>
      </>
    )
  }

  return (
    <div data-extraction={found.state} className="space-y-3">
      {found.state === 'none' ? (
        <p className="text-sm">{t('Nothing has been extracted from this document yet.', '这份文档还没有抽取过。')}</p>
      ) : (
        <div className="space-y-1">
          <p className="text-sm">
            {items.length > 0
              ? t(
                  `Found ${items.length} fact(s) by ${who}, ${when}: ${count('object')} object(s), ${count('value')} value(s), ${count('relation')} relation(s).`,
                  `${who}在 ${when} 找到 ${items.length} 条：${count('object')} 个对象、${count('value')} 个属性值、${count('relation')} 条关系。结果已保存。`
                )
              : t(`Extracted by ${who}, ${when}. Nothing fits the ontology.`, `${who}在 ${when} 抽取过，没有找到符合本体的事实。`)}
          </p>
          {items.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {automatic
                ? t(
                    `${found.applied} added${ready ? ` · ${ready} not added yet` : ''}${found.rejected ? ` · ${found.rejected} removed` : ''}. Every quote was checked against the text. Remove anything that is wrong.`,
                    `已写入 ${found.applied} 条${ready ? `，还有 ${ready} 条没写入` : ''}${found.rejected ? `，已撤掉 ${found.rejected} 条` : ''}。原文都核实过，发现不对的点“撤掉”就行。`
                  )
                : t(
                    `${found.waiting} to review · ${found.approved} approved · ${found.rejected} rejected · ${found.applied} added`,
                    `待核对 ${found.waiting} · 已通过 ${found.approved} · 已驳回 ${found.rejected} · 已写入 ${found.applied}`
                  )}
            </p>
          ) : null}
          {found.note ? <p className="whitespace-pre-line text-xs text-muted-foreground">{found.note}</p> : null}
          {found.documentChanged ? (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              {t('The document changed after this. Extract again to use the new text.', '之后文档又改过，建议重新抽取。')}
            </p>
          ) : null}
        </div>
      )}

      {items.length > 0 ? (
        <ExtractedFacts items={items} chinese={chinese} controls={controls} />
      ) : null}

      {ready > 0 && !accepted ? (
        <p className="text-xs text-muted-foreground">{t('Use this pipeline first, then add the facts.', '先采用这条流程，才能写入这些事实。')}</p>
      ) : null}
      {message ? <p role="status" className="text-xs">{message}</p> : null}

      <div className="flex flex-wrap gap-2">
        {ready > 0 && accepted ? (
          <Button type="button" size="sm" className="h-7 text-xs" data-extraction-apply="" disabled={busy} onClick={() => void apply()}>
            {t(`Add ${ready}`, `写入 ${ready} 条`)}
          </Button>
        ) : null}
        {waiting.length > 1 && !automatic ? (
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-extraction-approve-all="" disabled={busy} onClick={() => void decide(waiting, 'PATCH_AND_ACCEPT')}>
            {t('Approve all', '全部通过')}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant={items.length > 0 ? 'ghost' : 'default'} className="h-7 text-xs" data-extraction-ask="" disabled={busy} onClick={askAgent}>
          <Sparkles size={12} />
          {found.state === 'none' ? t('Ask an agent to extract', '让智能体抽取') : t('Ask an agent to extract again', '让智能体重新抽取')}
        </Button>
        {found.state === 'none' ? (
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" data-extraction-rules="" disabled={busy} onClick={() => void findWithRules()}>
            {busy ? t('Reading…', '正在读取…') : t('Try the built-in rules', '用内置规则试一下')}
          </Button>
        ) : null}
      </div>
      <ReviewModeSwitch request={request} chinese={chinese} onChanged={() => void read()} />
    </div>
  )
}
