import { useCallback, useEffect, useId, useState } from 'react'
import { ArrowRight, Boxes, Database, Network, PlayCircle, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useIntlLocale } from '@/i18n/use-translate'
import { OntologyPublishBar } from '../common/OntologyPublishBar'
import { launchChatWithDraft } from '../context-bus/workbench-context-bus'
import { ONTOLOGY_PROMPT_GROUPS, pickGuideText } from '../ontology-guide-catalog'
import { openOntologyWorkbench, useOntologyProjectForWorktree } from '../ontology-ui-bridge'
import type { ProjectOverview, Result } from '../OntologyWorkspace'
import {
  ONTOLOGY_HOME_IDEAS,
  ONTOLOGY_HOME_STEPS,
  ontologyIdeaPrompt,
  type OntologyHomeStep
} from './ontology-home-catalog'

const STEP_ICON: Record<
  OntologyHomeStep['id'],
  React.ComponentType<{ size?: number; className?: string }>
> = {
  model: Boxes,
  data: Database,
  explore: Network,
  act: PlayCircle
}

type OntologyProjectHomeProps = {
  projectId: string
  worktreeId: string
  groupId: string
  isActive: boolean
}

export function OntologyProjectHome({
  projectId,
  worktreeId,
  groupId,
  isActive
}: OntologyProjectHomeProps): React.JSX.Element {
  const chinese = useIntlLocale().startsWith('zh')
  const t = (en: string, zh: string): string => (chinese ? zh : en)
  const ideaId = useId()
  const projectName = useOntologyProjectForWorktree(worktreeId)?.projectName ?? ''
  const [overview, setOverview] = useState<ProjectOverview | null>(null)
  const [idea, setIdea] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const readOverview = useCallback(async (): Promise<ProjectOverview | null> => {
    const result: Result | undefined = await window.dyontop
      ?.ontology('list-project-files', { projectId })
      .catch(() => undefined)
    return result?.ok ? (result.overview ?? null) : null
  }, [projectId])

  useEffect(() => {
    if (!isActive) {
      return
    }
    let current = true
    void readOverview().then((next) => {
      if (current) {
        setOverview(next)
      }
    })
    return () => {
      current = false
    }
  }, [isActive, readOverview])

  const openStep = (step: OntologyHomeStep): void =>
    openOntologyWorkbench({
      projectId,
      projectName,
      module: step.module,
      ...(step.tab ? { initialTab: step.tab } : {})
    })

  const openDraft = async (prompt: string, marker: string): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const result = await launchChatWithDraft({ worktreeId, groupId, prompt, marker })
      if (result.mode === 'copied-fallback') {
        setNotice(
          result.message === 'copied'
            ? {
                ok: true,
                text: t(
                  'No chat could be opened, so the prompt was copied. Paste it into your agent.',
                  '没能打开聊天，提示词已复制，可以粘贴到你的智能体中。'
                )
              }
            : { ok: false, text: t('Could not open a chat.', '无法打开聊天。') }
        )
      }
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  const createFiles = async (kind: 'blank' | 'maintenance'): Promise<void> => {
    setBusy(true)
    setNotice(null)
    try {
      const result = await window.dyontop?.ontology('create-starter-workspace', { projectId, kind })
      if (!result?.ok) {
        setNotice({
          ok: false,
          text: result?.message ?? t('Could not create the project files.', '无法生成项目文件。')
        })
        return
      }
      setOverview(await readOverview())
      openOntologyWorkbench({ projectId, projectName, initialTab: 'graph' })
    } finally {
      setBusy(false)
    }
  }

  const counts = overview
    ? [
        [t('Ontology', '本体'), overview.counts.ontology],
        [t('Mappings', '映射'), overview.counts.mappings],
        [t('Queries', '查询'), overview.counts.queries],
        [t('Documents', '资料'), overview.counts.documents]
      ]
    : []
  const needsFiles = overview !== null && !overview.manifest.exists

  return (
    <div
      data-ontology-project-home={projectId}
      role="region"
      aria-label={t('Project home', '项目首页')}
      className="scrollbar-sleek @container/ontology-home h-full overflow-y-auto bg-background text-foreground"
    >
      <div className="mx-auto max-w-3xl space-y-8 px-6 py-10">
        <header className="space-y-2">
          <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{projectName}</h1>
          <p className="text-sm text-muted-foreground">
            {t(
              'Model your business as objects, links and actions, on top of the data you already have.',
              '把业务整理成对象、关系和动作，直接用在已有的数据上。'
            )}
          </p>
          {counts.length > 0 && (
            <dl
              aria-label={t('Project files', '项目文件')}
              className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
            >
              <span aria-hidden>{t('Project files:', '项目文件：')}</span>
              {counts.map(([label, count]) => (
                <div key={label} className="flex gap-1">
                  <dt>{label}</dt>
                  <dd className="font-medium text-foreground">{count}</dd>
                </div>
              ))}
            </dl>
          )}
        </header>

        <OntologyPublishBar projectId={projectId} projectName={projectName} visible={isActive} />

        {needsFiles && (
          <section
            data-ontology-home-setup=""
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-4"
          >
            <p className="min-w-0 flex-1 basis-64 text-sm">
              {t(
                'This project has no ontology configuration yet. Create the starting files; existing files stay as they are.',
                '这个项目还没有动态本体配置。可以生成一套起始文件，已有文件不会改动。'
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void createFiles('blank')}>
                {t('Create project files', '生成项目文件')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void createFiles('maintenance')}
              >
                {t('Load the maintenance example', '加载设备维保示例')}
              </Button>
            </div>
          </section>
        )}

        <section className="space-y-3">
          <label htmlFor={ideaId} className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles size={15} aria-hidden />
            {t('Start from an idea', '从一个想法开始')}
          </label>
          <Textarea
            id={ideaId}
            value={idea}
            rows={3}
            onChange={(event) => setIdea(event.target.value)}
            placeholder={t(
              'Describe what you manage, what you want to know, and what people need to do.',
              '说说你要管理什么、想知道什么、需要做哪些操作。'
            )}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{t('Try:', '试试：')}</span>
            {ONTOLOGY_HOME_IDEAS.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                data-ontology-home-idea={item.id}
                onClick={() => setIdea(pickGuideText(item.brief, chinese))}
              >
                {pickGuideText(item.title, chinese)}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              className="ms-auto"
              disabled={busy || idea.trim() === ''}
              data-ontology-home-draft=""
              onClick={() => {
                const { prompt, marker } = ontologyIdeaPrompt(idea, chinese)
                void openDraft(prompt, marker)
              }}
            >
              {t('Draft with an agent', '让 AI 起草')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'Opens a chat with the prompt filled in. Nothing is sent until you press send. When the draft is ready, click Publish above the chat box.',
              '会打开聊天并填好提示词，由你确认后再发送。生成好以后，点输入框上方的“一键发布”就能用。'
            )}
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">{t('Build it step by step', '一步步搭建')}</h2>
          <ol className="grid gap-3 @xl/ontology-home:grid-cols-2">
            {ONTOLOGY_HOME_STEPS.map((step, index) => {
              const Icon = STEP_ICON[step.id]
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    data-ontology-home-step={step.id}
                    onClick={() => openStep(step)}
                    className="group flex h-full w-full items-start gap-3 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon size={18} className="mt-0.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block text-sm font-medium">
                        {index + 1}. {pickGuideText(step.title, chinese)}
                      </span>
                      <span className="block text-xs leading-5 text-muted-foreground">
                        {pickGuideText(step.description, chinese)}
                      </span>
                    </span>
                    <ArrowRight
                      size={14}
                      aria-hidden
                      className="mt-1 shrink-0 text-muted-foreground rtl:rotate-180"
                    />
                  </button>
                </li>
              )
            })}
          </ol>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">{t('Ask an agent about this project', '让 AI 协助这个项目')}</h2>
          <div className="flex flex-wrap gap-2">
            {ONTOLOGY_PROMPT_GROUPS.flatMap((group) => group.prompts).map((preset) => (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant="secondary"
                className="h-auto min-h-8 whitespace-normal py-1.5 text-left text-xs"
                disabled={busy}
                data-ontology-home-prompt={preset.id}
                onClick={() => {
                  const prompt = pickGuideText(preset.prompt, chinese)
                  void openDraft(prompt, prompt.slice(0, 40))
                }}
              >
                {pickGuideText(preset.title, chinese)}
              </Button>
            ))}
          </div>
        </section>

        {notice && (
          <p
            role={notice.ok ? 'status' : 'alert'}
            className={notice.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}
          >
            {notice.text}
          </p>
        )}
      </div>
    </div>
  )
}
