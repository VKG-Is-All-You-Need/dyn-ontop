import { Check, ChevronDown, CircleAlert, CircleCheck, CircleX, ListChecks, LoaderCircle, Plus, RotateCw, Sparkles, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useBilingualText } from '../common/use-bilingual-text'
import type { WorkbenchContextCapsule } from '../context-bus/workbench-context-bus'
import type { Request } from '../OntologyWorkspace'
import { shortName } from '../sources/SampleRowsTable'
import { QueryUsesCard } from './QueryUsesCard'
import type { Answer, AnswerCell, QuestionReport, QuestionResult, SavedQuestion } from './question-types'

const POLL_MS = 5000

const cellText = (cell: AnswerCell): string => (cell?.value === undefined ? '' : cell.kind === 'iri' ? shortName(cell.value) : cell.value)

function AnswerTable({ columns, groups }: { columns: string[]; groups: { rows: AnswerCell[][]; mark?: 'gone' | 'added' }[] }): React.JSX.Element {
  const tone = { gone: 'bg-destructive/10 text-destructive', added: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200' }
  const marked = groups.some((group) => group.mark)
  return (
    <div className="max-h-72 overflow-auto rounded-lg border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-muted text-muted-foreground">
          <tr>
            {marked ? <th className="w-8" /> : null}
            {columns.map((column) => <th key={column} className="whitespace-nowrap px-3 py-1.5 font-medium">{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {groups.flatMap((group, index) => group.rows.map((row, rowIndex) => (
            <tr key={`${index}-${rowIndex}`} data-answer-row={group.mark ?? ''} className={`border-t border-border/70 ${group.mark ? tone[group.mark] : ''}`}>
              {marked ? <td className="px-3 py-1.5 font-mono">{group.mark === 'gone' ? '−' : '+'}</td> : null}
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} title={cell?.value} className="max-w-72 truncate px-3 py-1.5">{cellText(cell)}</td>
              ))}
            </tr>
          )))}
        </tbody>
      </table>
    </div>
  )
}

export function QuestionsPane({
  projectId,
  projectName,
  request,
  chinese,
  visible,
  publishedSeq,
  onSendCapsule,
  onShowClass,
  onOpenQuery,
  onTroubleChanged
}: {
  projectId: string
  projectName: string
  request: Request
  chinese: boolean
  visible: boolean
  publishedSeq: number
  onSendCapsule: (capsule: WorkbenchContextCapsule, instruction: string) => Promise<void>
  onShowClass: (iri: string) => void
  onOpenQuery: () => void
  onTroubleChanged: (count: number) => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [saved, setSaved] = useState<SavedQuestion[] | null>(null)
  const [results, setResults] = useState<Record<string, QuestionResult>>({})
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState('')
  const [opened, setOpened] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [busyId, setBusyId] = useState('')
  const listed = useRef('')
  const latestRun = useRef(0)

  const list = useCallback(async (): Promise<number> => {
    const found = (await request('questions-list')) as unknown as { ok: boolean; questions?: SavedQuestion[] }
    if (!found.ok || !found.questions) return -1
    setSaved(found.questions)
    listed.current = JSON.stringify(found.questions)
    return found.questions.length
  }, [request])

  const run = useCallback(async (fresh = false): Promise<void> => {
    const turn = ++latestRun.current
    setRunning(true)
    setFailure('')
    const report = (await request('questions', fresh ? { fresh } : {})) as unknown as QuestionReport
    // A later run has started, and its answers replace these.
    if (turn !== latestRun.current) return
    setRunning(false)
    if (!report.ok || !report.questions) {
      setFailure(report.message ?? t('The questions could not be run.', '没能运行这些考题。'))
      return
    }
    setResults(Object.fromEntries(report.questions.map((item) => [item.id, item])))
    onTroubleChanged((report.changed ?? 0) + (report.failed ?? 0))
  }, [onTroubleChanged, request, t])

  useEffect(() => {
    if (!visible) return
    void list().then((count) => {
      if (count > 0) void run()
      else if (count === 0) onTroubleChanged(0)
    })
  }, [list, onTroubleChanged, publishedSeq, run, visible])

  // An agent can add questions while this page is open.
  useEffect(() => {
    if (!visible) return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      const before = listed.current
      void list().then((count) => {
        if (count > 0 && before !== listed.current) void run()
      })
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [list, run, visible])

  const change = async (id: string, proposal: Record<string, unknown>): Promise<void> => {
    setBusyId(id)
    const done = await request('question-save', { proposal })
    setBusyId('')
    setRemoving(null)
    if (!done.ok) {
      setFailure(done.message ?? t('Could not save.', '没能保存。'))
      return
    }
    if ((await list()) > 0) await run()
    else onTroubleChanged(0)
  }

  const ask = (instruction: string, question?: QuestionResult | SavedQuestion): void => {
    void onSendCapsule(
      {
        projectId, projectName, module: 'questions', kind: question ? 'query' : 'project', label: question?.question ?? projectName,
        summary: question
          ? { questionId: question.id, query: question.query, ...('status' in question ? { status: question.status, answer: question.answer, now: question.now, message: question.message } : {}) }
          : {}
      },
      instruction
    )
  }

  const askForQuestions = (): void => ask(t(
    'Write 5 test questions a business user would ask about this ontology, covering its main classes and relations. Check each query with workspace_query first, then save them with workspace_question_save and show me the answers.',
    '请按这个本体出 5 道业务人员会问的考题，覆盖主要的类和关系。每道先用 workspace_query 查一遍，再用 workspace_question_save 存下来，最后把问题和答案列给我看。'
  ))

  const counts = { same: 0, changed: 0, failed: 0 }
  for (const item of saved ?? []) if (results[item.id]) counts[results[item.id].status]++

  const answerText = (answer: Answer): string => {
    if (answer.value !== undefined) return answer.value ? t('Yes', '是') : t('No', '否')
    if (!answer.rowCount) return t('Nothing found', '没查到内容')
    const first = answer.rows?.[0] ?? []
    if (answer.rowCount === 1) return first.map(cellText).filter(Boolean).join(' · ') || t('1 row', '1 行')
    return t(`${answer.rowCount} rows`, `${answer.rowCount} 行`)
  }

  const answerView = (answer: Answer): React.JSX.Element => answer.value !== undefined || !answer.rowCount
    ? <p className="text-sm">{answerText(answer)}</p>
    : (
      <div className="space-y-1">
        <AnswerTable columns={answer.columns ?? []} groups={[{ rows: answer.rows ?? [] }]} />
        {answer.rowCount > (answer.rows?.length ?? 0) ? (
          <p className="text-xs text-muted-foreground">{t(`First ${answer.rows?.length} of ${answer.rowCount} rows`, `共 ${answer.rowCount} 行，先看前 ${answer.rows?.length} 行`)}</p>
        ) : null}
      </div>
    )

  const changedView = (item: QuestionResult): React.JSX.Element => {
    const rows = (item.goneCount ?? 0) + (item.addedCount ?? 0)
    if (rows > 0) {
      const shown = (item.gone?.length ?? 0) + (item.added?.length ?? 0)
      return (
        <div className="space-y-1">
          <AnswerTable columns={item.answer.columns ?? []} groups={[{ rows: item.gone ?? [], mark: 'gone' }, { rows: item.added ?? [], mark: 'added' }]} />
          <p className="text-xs text-muted-foreground">
            {t('− was in the saved answer, + is new', '− 原来有，+ 现在有')}
            {shown < rows ? t(`. ${shown} of ${rows} differences shown`, `。共 ${rows} 处不同，先看 ${shown} 处`) : ''}
          </p>
        </div>
      )
    }
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1"><p className="text-xs text-muted-foreground">{t('Before', '原来')}</p>{answerView(item.answer)}</div>
        <div className="min-w-0 space-y-1"><p className="text-xs text-muted-foreground">{t('Now', '现在')}</p>{item.now ? answerView(item.now) : null}</div>
      </div>
    )
  }

  const mark = (item: QuestionResult | undefined): React.JSX.Element => {
    if (!item) return <LoaderCircle size={16} className="shrink-0 animate-spin text-muted-foreground" aria-label={t('Running', '正在运行')} />
    if (item.status === 'failed') return <CircleX size={16} className="shrink-0 text-destructive" aria-label={t('Failed', '没跑成')} />
    if (item.status === 'changed') return <CircleAlert size={16} className="shrink-0 text-amber-600 dark:text-amber-400" aria-label={t('Changed', '答案变了')} />
    if (item.uses?.missing.length) return <CircleAlert size={16} className="shrink-0 text-amber-600 dark:text-amber-400" aria-label={t('Some data is missing', '缺数据')} />
    return <CircleCheck size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-label={t('Same', '答案没变')} />
  }

  return (
    <div data-questions="" className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-auto space-y-0.5">
            <h3 className="text-sm font-semibold">{t('Test questions', '考题')}</h3>
            <p data-questions-summary="" className="text-xs text-muted-foreground">
              {saved && saved.length > 0
                ? running
                  ? t(`Running ${saved.length} questions…`, `正在跑 ${saved.length} 道题…`)
                  : [
                      t(`${counts.same} unchanged`, `${counts.same} 道没变`),
                      ...(counts.changed ? [t(`${counts.changed} changed`, `${counts.changed} 道答案变了`)] : []),
                      ...(counts.failed ? [t(`${counts.failed} failed`, `${counts.failed} 道没跑成`)] : [])
                    ].join(t(', ', '，'))
                : t('Ask what the ontology should be able to answer. They run again after every publish.', '把本体应该答得上的问题存下来，每次发布后自动重跑。')}
            </p>
          </div>
          {saved && saved.length > 0 ? (
            <>
              <Button type="button" size="sm" variant="outline" data-questions-run="" disabled={running} onClick={() => void run(true)}>
                <RotateCw size={14} />
                {t('Run again', '全部重跑')}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={onOpenQuery}>
                <Plus size={14} />
                {t('Write one', '自己加一道')}
              </Button>
              <Button type="button" size="sm" data-questions-ask="" onClick={askForQuestions}>
                <Sparkles size={14} />
                {t('Let the agent add some', '让智能体出题')}
              </Button>
            </>
          ) : null}
        </div>

        {failure ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{failure}</p> : null}

        {saved && saved.length === 0 ? (
          <div data-questions-empty="" className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
            <ListChecks size={28} className="text-muted-foreground" aria-hidden />
            <p className="max-w-md text-sm">
              {t('No questions yet. The agent can write a few from your ontology, run them and save the answers.', '还没有考题。可以让智能体按你的本体出几道，它会自己查好并存下答案。')}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" size="sm" data-questions-ask="" onClick={askForQuestions}>
                <Sparkles size={14} />
                {t('Let the agent write some', '让智能体出题')}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={onOpenQuery}>
                <Plus size={14} />
                {t('Write one yourself', '自己加一道')}
              </Button>
            </div>
          </div>
        ) : null}

        <ul className="space-y-2">
          {(saved ?? []).map((question) => {
            const item = results[question.id]
            const open = opened === question.id
            const busy = busyId === question.id
            const lacking = item?.status === 'same' && (item.uses?.missing.length ?? 0) > 0
            return (
              <li key={question.id} data-question={item?.status ?? 'waiting'} className="overflow-hidden rounded-xl border border-border bg-card">
                <button
                  type="button"
                  aria-expanded={open}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40"
                  onClick={() => setOpened(open ? null : question.id)}
                >
                  {mark(item)}
                  <span className="min-w-0 flex-1 text-sm font-medium">{question.question}</span>
                  {item ? (
                    <span className={`max-w-[45%] truncate text-xs ${item.status === 'same' && !lacking ? 'text-muted-foreground' : item.status === 'failed' ? 'text-destructive' : 'text-amber-700 dark:text-amber-300'}`}>
                      {item.status === 'failed' ? t('Could not run', '没跑成') : item.status === 'changed' ? t('Answer changed', '答案变了') : lacking ? t('Some data is missing', '缺数据') : answerText(item.answer)}
                    </span>
                  ) : null}
                  <ChevronDown size={16} className={`shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
                </button>
                {open ? (
                  <div className="space-y-4 border-t border-border px-4 py-4">
                    {item ? (
                      item.status === 'failed'
                        ? <p className="break-words rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{item.message}</p>
                        : item.status === 'changed' ? changedView(item) : answerView(item.answer)
                    ) : null}
                    {item?.uses ? <QueryUsesCard uses={item.uses} chinese={chinese} onShowClass={onShowClass} /> : null}
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">SPARQL</p>
                      <pre data-question-query="" className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 text-xs leading-relaxed">{question.query}</pre>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {item?.status === 'changed' ? (
                        <Button type="button" size="sm" data-question-accept="" disabled={Boolean(busyId) || running} onClick={() => void change(question.id, { accept: [question.id] })}>
                          <Check size={14} />
                          {busy ? t('Saving…', '正在保存…') : t('The new answer is right', '新答案是对的')}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-question-fix=""
                        onClick={() => ask(t(
                          'The answer to this question is not right. Find out whether the query, the mapping or the data is wrong, fix it, and run the question again. What is wrong: ',
                          '这道题的答案不对。请查清是查询、映射还是数据的问题，改好后重跑这道题。不对的地方是：'
                        ), item ?? question)}
                      >
                        <Sparkles size={14} />
                        {t('Wrong, let the agent fix it', '答案不对，让智能体改')}
                      </Button>
                      <span className="ml-auto flex items-center gap-2">
                        {removing === question.id ? (
                          <>
                            <Button type="button" size="sm" variant="destructive" data-question-remove-confirm="" disabled={Boolean(busyId)} onClick={() => void change(question.id, { remove: [question.id] })}>
                              {t('Delete', '删除')}
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => setRemoving(null)}>{t('Keep', '留着')}</Button>
                          </>
                        ) : (
                          <Button type="button" size="sm" variant="outline" data-question-remove="" className="hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive" onClick={() => setRemoving(question.id)}>
                            <Trash2 size={14} />
                            {t('Delete', '删除')}
                          </Button>
                        )}
                      </span>
                    </div>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
