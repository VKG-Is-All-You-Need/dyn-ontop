import { useState } from 'react'
import { CheckCircle2, Rocket, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openOntologyWorkbench } from '../ontology-ui-bridge'
import {
  clearPublishOutcome,
  discardOntologyDrafts,
  publishOntologyDrafts,
  undoOntologyPublish,
  useOntologyDrafts,
  type PublishOutcome
} from './use-ontology-drafts'

type Translate = (en: string, zh: string) => string

function contents(
  item: { ontology?: boolean; classes: number; functions: number; actions: number },
  t: Translate
): string {
  const parts = [
    item.classes > 0
      ? t(`${item.classes} classes`, `${item.classes} 个类`)
      : item.ontology
        ? t('ontology changes', '本体修改')
        : '',
    item.actions > 0 ? t(`${item.actions} actions`, `${item.actions} 个动作`) : '',
    item.functions > 0 ? t(`${item.functions} functions`, `${item.functions} 个函数`) : ''
  ].filter(Boolean)
  return parts.join(t(', ', '、')) || t('changes', '修改')
}

/** Say what went wrong and what to do, instead of repeating the engine's codes. */
function failureText(outcome: Extract<PublishOutcome, { kind: 'failed' }>, t: Translate): string {
  switch (outcome.code) {
    case 'BASE_CONFLICT':
      return t(
        'The same file was changed after this draft was made. Ask the agent to stage it again.',
        '草稿生成后，同一个文件又被改过。让智能体按最新内容重新生成一次即可。'
      )
    case 'STALE_DRAFT_REVISION':
      return t('The draft was just updated. Please publish again.', '草稿刚刚更新过，请再点一次发布。')
    case 'TEST_SUITE_FAILED':
      return t('Some Action tests did not pass, so nothing was published.', '有动作测试没通过，所以没有发布。')
    case 'CHANGED_SINCE':
      return t('Files were edited after publishing, so it can no longer be undone.', '发布后文件又被改过，不能再撤销了。')
    case 'NEW_DRAFT':
      return t('A newer draft is waiting. Publish or discard it first.', '又有新的草稿了，请先发布或丢弃它。')
    default:
      return t('Nothing was changed.', '没有发布成功，项目保持原样。')
  }
}

/**
 * The one place to publish. It appears wherever the user is once an agent or an editor has staged something,
 * and publishes the ontology, functions and Actions together.
 */
export function OntologyPublishBar({
  projectId,
  projectName,
  visible = true,
  className,
  onAskAgent
}: {
  projectId: string
  projectName: string
  visible?: boolean
  className?: string
  onAskAgent?: (prompt: string) => void
}): React.JSX.Element | null {
  const chinese = useIntlLocale().startsWith('zh')
  const t: Translate = (en, zh) => (chinese ? zh : en)
  const { drafts, outcome, busy } = useOntologyDrafts(projectId, visible)
  const staged = Boolean(drafts?.revision)
  const [discarding, setDiscarding] = useState(false)

  const look = (target: 'ontology' | 'actions'): void =>
    openOntologyWorkbench({
      projectId,
      projectName,
      module: target,
      ...(target === 'ontology' ? { initialTab: 'modeler' as const } : {})
    })

  if (!staged && !outcome) {
    return null
  }

  const failed = outcome?.kind === 'failed' ? outcome : null
  return (
    <div
      data-ontology-publish-bar={failed ? 'failed' : staged ? 'staged' : outcome?.kind}
      role={failed ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm',
        failed
          ? 'border-destructive/40 bg-destructive/10'
          : staged
            ? 'border-amber-500/45 bg-amber-500/10'
            : 'border-emerald-600/40 bg-emerald-500/10',
        className
      )}
    >
      {failed ? (
        <TriangleAlert size={16} aria-hidden className="shrink-0 text-destructive" />
      ) : staged ? (
        <Rocket size={16} aria-hidden className="shrink-0 text-amber-700 dark:text-amber-300" />
      ) : (
        <CheckCircle2 size={16} aria-hidden className="shrink-0 text-emerald-700 dark:text-emerald-300" />
      )}
      <div className="min-w-0 flex-1 basis-48">
        {failed ? (
          <>
            <p>{failureText(failed, t)}</p>
            {failed.message && !failed.code.match(/BASE_CONFLICT|STALE|CHANGED_SINCE|NEW_DRAFT/) ? (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t('Reason', '查看原因')}</summary>
                <p className="mt-1 break-words">{failed.message}</p>
              </details>
            ) : null}
          </>
        ) : staged && drafts ? (
          <p>
            {t('Ready to publish: ', '待发布：')}
            <span className="font-medium">{contents(drafts, t)}</span>
          </p>
        ) : outcome?.kind === 'published' ? (
          <p>
            {t('Published: ', '已发布：')}
            <span className="font-medium">{contents(outcome, t)}</span>
            {outcome.sampleRemoved ? t('. The template example was removed.', '。模板自带的示例已清掉。') : ''}
          </p>
        ) : (
          <p>{t('Undone. The draft is back.', '已撤销，草稿还在。')}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {staged && drafts ? (
          <>
            {failed && onAskAgent ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-ontology-publish-fix=""
                onClick={() =>
                  onAskAgent(
                    t(
                      `Publishing the staged draft failed: ${failed.message} Inspect the project, fix the draft with the propose tools, and tell me when it is ready.`,
                      `发布草稿时失败：${failed.message} 请检查项目现状，用 propose 工具修好草稿，完成后告诉我。`
                    )
                  )
                }
              >
                {t('Ask the agent to fix it', '让智能体修好')}
              </Button>
            ) : null}
            {discarding ? (
              <>
                <span className="text-xs">{t('Discard this draft for good?', '丢弃后找不回来，确定吗？')}</span>
                <Button type="button" size="sm" variant="destructive" disabled={busy} data-ontology-publish-discard-confirm="" onClick={() => { setDiscarding(false); void discardOntologyDrafts(projectId) }}>
                  {t('Discard', '丢弃')}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setDiscarding(false)}>{t('Keep', '留着')}</Button>
              </>
            ) : (
              <Button type="button" size="sm" variant="ghost" disabled={busy} data-ontology-publish-discard="" onClick={() => setDiscarding(true)}>
                {t('Discard', '丢弃')}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" data-ontology-publish-look="" onClick={() => look(drafts.ontology ? 'ontology' : 'actions')}>
              {t('Take a look', '先看看')}
            </Button>
            <Button type="button" size="sm" disabled={busy} data-ontology-publish="" onClick={() => void publishOntologyDrafts(projectId)}>
              {busy ? t('Publishing…', '正在发布…') : t('Publish', '一键发布')}
            </Button>
          </>
        ) : (
          <>
            {outcome?.kind === 'published' ? (
              <>
                {drafts?.canUndo ? (
                  <Button type="button" size="sm" variant="ghost" disabled={busy} data-ontology-publish-undo="" onClick={() => void undoOntologyPublish(projectId)}>
                    {t('Undo', '撤销')}
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="outline" onClick={() => look('ontology')}>
                  {t('View ontology', '看本体')}
                </Button>
                {outcome.actions + outcome.functions > 0 ? (
                  <Button type="button" size="sm" variant="outline" data-ontology-publish-actions="" onClick={() => look('actions')}>
                    {t('View actions', '看动作和函数')}
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('Dismiss', '关闭提示')} onClick={() => clearPublishOutcome(projectId)}>
              <X size={14} />
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
