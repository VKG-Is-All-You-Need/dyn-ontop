import { AlertTriangle, Database, FunctionSquare, PlayCircle, Shapes } from 'lucide-react'
import { useBilingualText } from '../common/use-bilingual-text'
import type { QueryUses } from './question-types'

function Row({ icon: Icon, name, children }: { icon: typeof Database; name: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-start gap-3">
      <dt className="flex w-20 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground">
        <Icon size={13} aria-hidden />
        {name}
      </dt>
      <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</dd>
    </div>
  )
}

const chip = 'rounded-md border border-border bg-background px-2 py-0.5'

export function QueryUsesCard({
  uses,
  chinese,
  onShowClass
}: {
  uses: QueryUses
  chinese: boolean
  onShowClass?: (iri: string) => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  return (
    <div data-query-uses="" className="space-y-2 text-xs">
      {uses.missing.length > 0 ? (
        <p data-query-missing="" className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-200">
          <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
          {t('No data yet for: ', '还没有数据：')}
          {uses.missing.map((term) => term.label).join(t(', ', '、'))}
        </p>
      ) : null}
      <dl className="space-y-2">
        {uses.classes.length + uses.properties.length > 0 ? (
          <Row icon={Shapes} name={t('Ontology', '本体')}>
            {uses.classes.map((term) =>
              onShowClass && term.modeled ? (
                <button key={term.iri} type="button" title={term.iri} className={`${chip} font-medium hover:border-primary/60 hover:bg-primary/10`} onClick={() => onShowClass(term.iri)}>
                  {term.label}
                </button>
              ) : (
                <span key={term.iri} title={term.iri} className={`${chip} font-medium`}>{term.label}</span>
              )
            )}
            {uses.properties.length > 0 ? (
              <span className="text-muted-foreground">{uses.properties.map((term) => term.label).join(t(', ', '、'))}</span>
            ) : null}
          </Row>
        ) : null}
        <Row icon={Database} name={t('Data', '数据源')}>
          {uses.sources.length === 0 ? <span className="text-muted-foreground">{t('No data found', '没有相关数据')}</span> : null}
          {uses.sources.map((source) => (
            <span key={source.id} className={chip}>
              {source.label}
              {source.tables.length > 0 ? <span className="ml-1.5 font-mono text-muted-foreground">{source.tables.join(', ')}</span> : null}
            </span>
          ))}
        </Row>
        {uses.functions.length > 0 ? (
          <Row icon={FunctionSquare} name={t('Functions', '函数')}>
            {uses.functions.map((item) => (
              <span key={item.id} title={item.description} className={chip}>
                {item.label}
                {item.computes ? <span className="ml-1.5 text-muted-foreground">{t('computes ', '用来算 ')}{item.computes.label}</span> : null}
              </span>
            ))}
          </Row>
        ) : null}
        {uses.actions.length > 0 ? (
          <Row icon={PlayCircle} name={t('Actions', '可用动作')}>
            {uses.actions.map((action) => (
              <span key={`${action.iri}@${action.version}`} className={chip}>
                {action.label}
                {action.functions.length > 0 ? (
                  <span className="ml-1.5 text-muted-foreground" title={action.functions.map((item) => item.description).join('\n')}>
                    {t('checks ', '先检查 ')}{action.functions.map((item) => item.label).join(t(', ', '、'))}
                  </span>
                ) : null}
              </span>
            ))}
          </Row>
        ) : null}
      </dl>
    </div>
  )
}
