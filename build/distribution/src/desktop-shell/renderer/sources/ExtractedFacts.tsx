import { ChevronRight } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { useBilingualText } from '../common/use-bilingual-text'

export type Candidate = {
  id: string
  anchorKey: string
  state: 'waiting' | 'approved' | 'rejected' | 'applied'
  kind: 'object' | 'relation' | 'value'
  item: string
  /** Name of the class or property in the ontology. */
  meaning: string
  /** What the ontology says about that class or property. */
  explanation?: string
  /** The object this entry is about. */
  subject: string
  subjectName: string
  /** Empty for an object; its class is in `meaning`. */
  value: string
  quote: string
  file: string
  location: string
}

type Layout = 'objects' | 'triples'

/** The original sentence with the part this entry was read from marked. */
function Quote({ item, chinese }: { item: Candidate; chinese: boolean }): React.JSX.Element {
  const part = item.kind === 'object' ? item.subjectName : item.value
  const at = part ? item.quote.indexOf(part) : -1
  const lines = /^Lines (\d+)[–-](\d+)$/.exec(item.location)
  const place = lines && chinese ? `第 ${lines[1] === lines[2] ? lines[1] : `${lines[1]}–${lines[2]}`} 行` : item.location
  return (
    <blockquote data-extraction-quote="" className="border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">
      “{at < 0 ? item.quote : (
        <>
          {item.quote.slice(0, at)}
          <mark className="rounded-sm bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-400/25">{part}</mark>
          {item.quote.slice(at + part.length)}
        </>
      )}”
      <span className="block">{[item.file, place].filter(Boolean).join(' · ')}</span>
    </blockquote>
  )
}

/** Extracted facts as one small table per object, or as a flat list of triples. */
export function ExtractedFacts({
  items,
  chinese,
  controls
}: {
  items: Candidate[]
  chinese: boolean
  /** `whole` is set in the heading of an object, where the button stands for everything below it. */
  controls: (item: Candidate, whole?: boolean) => React.JSX.Element
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [layout, setLayout] = useState<Layout>('objects')
  const [open, setOpen] = useState('')
  const list = useRef<HTMLDivElement>(null)

  const groups = new Map<string, Candidate[]>()
  for (const item of items) groups.set(item.subject, [...(groups.get(item.subject) ?? []), item])

  // Only "Remove" is shown while everything is added; other states need room for a label or a second button.
  const controlsWidth = items.every((item) => item.state === 'applied') ? 'w-24' : 'w-40'

  const toggle = (id: string): void => setOpen((current) => (current === id ? '' : id))
  const faded = (item: Candidate): string => (item.state === 'rejected' ? 'line-through opacity-60' : '')

  /** The name opens the original sentence, so the same action works with the keyboard. */
  const name = (item: Candidate, text: string, className: string): React.JSX.Element => (
    <button type="button" data-extraction-open="" aria-expanded={open === item.id} title={t('Show the original text', '看原文')} className={`group/name inline-flex max-w-full items-start gap-1 text-left ${className} ${faded(item)}`} onClick={() => toggle(item.id)}>
      <ChevronRight size={13} className={`mt-0.5 shrink-0 text-muted-foreground transition-transform group-hover/name:text-foreground ${open === item.id ? 'rotate-90' : ''}`} />
      <span className="min-w-0 break-words group-hover/name:underline">{text}</span>
    </button>
  )

  const value = (item: Candidate): React.JSX.Element => {
    const target = item.kind === 'relation' ? items.find((other) => other.kind === 'object' && other.subjectName === item.value) : undefined
    return target && layout === 'objects' ? (
      <button
        type="button"
        data-extraction-jump=""
        title={t('Go to this object', '跳到这个对象')}
        className={`break-words text-left text-primary hover:underline ${faded(item)}`}
        onClick={() => {
          for (const node of list.current?.querySelectorAll<HTMLElement>('[data-extraction-group]') ?? []) {
            if (node.dataset.extractionGroup === target.subject) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
          }
        }}
      >
        → {item.value}
      </button>
    ) : (
      <span className={`break-words ${faded(item)}`}>{item.kind === 'object' ? item.meaning : item.value}</span>
    )
  }

  const quoteRow = (item: Candidate, columns: number): React.JSX.Element | null =>
    open === item.id ? (
      <tr>
        <td colSpan={columns} className="px-3 pb-2 pt-0.5">
          <Quote item={item} chinese={chinese} />
        </td>
      </tr>
    ) : null

  const action = (item: Candidate): React.JSX.Element => (
    <td className="w-px whitespace-nowrap py-1 pl-2 pr-3 align-top">
      <div className="flex items-center justify-end gap-1">{controls(item)}</div>
    </td>
  )

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border p-0.5">
          {(['objects', 'triples'] as const).map((id) => (
            <button
              key={id}
              type="button"
              data-extraction-layout={id}
              aria-pressed={layout === id}
              onClick={() => setLayout(id)}
              className={`rounded px-2 py-0.5 text-xs ${layout === id ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {id === 'objects' ? t('By object', '按对象看') : t('Triples', '三元组')}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{t('Open a name to see the original text.', '点名称前的箭头看原文。')}</span>
      </div>

      <div ref={list} className="max-h-[32rem] space-y-2 overflow-y-auto">
        {layout === 'objects' ? [...groups].map(([subject, entries]) => {
          const head = entries.find((item) => item.kind === 'object')
          const rows = entries.filter((item) => item !== head)
          return (
            <section key={subject} data-extraction-group={subject} className="overflow-hidden rounded-md border border-border">
              <div data-extraction-item={head?.state} className="flex items-start justify-between gap-2 bg-muted/50 px-3 py-1.5">
                <div className="min-w-0">
                  {head ? name(head, head.subjectName, 'text-sm font-semibold') : <span className="text-sm font-semibold">{entries[0].subjectName}</span>}
                  {head ? <span className="ml-2 text-xs text-muted-foreground" title={head.explanation}>{head.meaning}</span> : null}
                </div>
                {head ? <div className="flex shrink-0 items-center gap-1">{controls(head, true)}</div> : null}
              </div>
              {head && open === head.id ? <div className="px-3 py-2"><Quote item={head} chinese={chinese} /></div> : null}
              {rows.length > 0 ? (
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-2/5" />
                    <col />
                    <col className={controlsWidth} />
                  </colgroup>
                  <tbody>
                    {rows.map((item) => (
                      <Fragment key={item.id}>
                        <tr data-extraction-item={item.state} className="border-t border-border/70 hover:bg-muted/30">
                          <td className="px-3 py-1.5 align-top">
                            {name(item, item.kind === 'object' ? t('Also named as', '同时是') : item.meaning, 'break-words')}
                            {item.explanation && item.kind !== 'object' ? <span className="block truncate pl-[17px] text-muted-foreground" title={item.explanation}>{item.explanation}</span> : null}
                          </td>
                          <td className="px-3 py-1.5 align-top font-medium">{value(item)}</td>
                          {action(item)}
                        </tr>
                        {quoteRow(item, 3)}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </section>
          )
        }) : (
          <table data-extraction-triples="" className="w-full table-fixed text-left text-xs">
            <colgroup>
              <col className="w-[28%]" />
              <col className="w-[26%]" />
              <col />
              <col className={controlsWidth} />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 font-medium">{t('Subject', '主语')}</th>
                <th className="px-3 py-1.5 font-medium">{t('Predicate', '谓语')}</th>
                <th className="px-3 py-1.5 font-medium">{t('Object', '宾语')}</th>
                <th className="sr-only">{t('Decision', '处理')}</th>
              </tr>
            </thead>
            <tbody>
              {[...groups.values()].flat().map((item) => (
                <Fragment key={item.id}>
                  <tr data-extraction-item={item.state} className="border-t border-border/70 hover:bg-muted/30">
                    <td className="break-words px-3 py-1.5 align-top">{name(item, item.subjectName, '')}</td>
                    <td className="break-words px-3 py-1.5 align-top text-muted-foreground" title={item.kind === 'object' ? undefined : item.explanation}>
                      {item.kind === 'object' ? t('is a', '类型是') : item.meaning}
                    </td>
                    <td className="px-3 py-1.5 align-top font-medium">{value(item)}</td>
                    {action(item)}
                  </tr>
                  {quoteRow(item, 4)}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
