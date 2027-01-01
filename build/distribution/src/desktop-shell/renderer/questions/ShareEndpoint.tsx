import { Check, Copy, Share2, Square } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useBilingualText } from '../common/use-bilingual-text'
import type { Request } from '../OntologyWorkspace'

/** Lets other ontologies and programs query this one. */
export function ShareEndpoint({ request, chinese }: { request: Request; chinese: boolean }): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [addresses, setAddresses] = useState<string[] | null>(null)
  const [network, setNetwork] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    const status = await request('runtime-status')
    if (!status.ok) return
    const own = status.sparql ? [`${status.sparql}/sparql`] : []
    setAddresses(status.sparqlAddresses?.length ? status.sparqlAddresses : own)
  }, [request])
  useEffect(() => void refresh(), [refresh])

  const run = async (operation: 'start-sparql' | 'stop-sparql'): Promise<void> => {
    setBusy(true)
    setFailure('')
    const done = await request(operation, operation === 'start-sparql' ? { network } : {})
    if (!done.ok) setFailure(done.message ?? t('Could not change the service.', '没能完成。'))
    await refresh()
    setBusy(false)
  }

  const running = (addresses?.length ?? 0) > 0
  return (
    <section data-share-endpoint={running ? 'on' : 'off'} className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto space-y-0.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Share2 size={14} aria-hidden />{t('Let others query this ontology', '开放给别人查询')}</h3>
          <p className="text-xs text-muted-foreground">
            {running
              ? t('Add this address as a SPARQL endpoint in another dynamic ontology. It restarts by itself when you publish.', '在另一个动态本体的“数据源”里添加这个地址就能连上。发布后会自动更新。')
              : t('Opens a standard SPARQL address. Reading only.', '开一个标准的 SPARQL 地址，只能读，不能改。')}
          </p>
        </div>
        {running ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run('stop-sparql')}><Square size={13} />{t('Stop', '停止')}</Button>
        ) : (
          <>
            <label className="flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={network} onChange={(event) => setNetwork(event.target.checked)} />
              {t('Other computers may connect (no password)', '允许其他电脑连接（没有密码）')}
            </label>
            <Button type="button" size="sm" data-share-start="" disabled={busy || addresses === null} onClick={() => void run('start-sparql')}>
              {busy ? t('Starting…', '正在打开…') : t('Open', '打开')}
            </Button>
          </>
        )}
      </div>
      {(addresses ?? []).map((address) => (
        <div key={address} className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-1.5">
          <code data-share-address="" className="min-w-0 flex-1 truncate text-xs">{address}</code>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            onClick={() => void navigator.clipboard?.writeText(address).then(() => setCopied(address))}
          >
            {copied === address ? <Check size={13} /> : <Copy size={13} />}
            {copied === address ? t('Copied', '已复制') : t('Copy', '复制')}
          </Button>
        </div>
      ))}
      {running ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t('Fetch all triples from this address', '从这个地址取走全部三元组')}</summary>
          <code className="mt-1.5 block overflow-x-auto whitespace-pre rounded-lg bg-muted/60 px-3 py-2">{`curl -H 'Accept: application/n-triples' --data-urlencode 'query=CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }' ${addresses?.[0]} -o triples.nt`}</code>
        </details>
      ) : null}
      {failure ? <p role="alert" className="text-xs text-destructive">{failure}</p> : null}
    </section>
  )
}
