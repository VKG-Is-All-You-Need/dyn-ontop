import { Check, Copy, Download, FileOutput } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useBilingualText } from '../common/use-bilingual-text'
import type { Request } from '../OntologyWorkspace'

type Written = {
  ok: boolean
  message?: string
  path?: string
  triples?: number
  ontologyTriples?: number
  bytes?: number
  milliseconds?: number
  notIncluded?: string[]
}
type Status = { ok: boolean; message?: string; running?: boolean; startedAt?: number; finishedAt?: number; now?: number; result?: Written | null }
type Chunk = { ok: boolean; message?: string; data?: string; next?: number; size?: number }

const size = (bytes: number): string => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`)

/** Writes the whole graph to one file, for reasoners that can do more than Ontop. */
export function ExportTriples({ request, chinese }: { request: Request; chinese: boolean }): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [status, setStatus] = useState<Status | null>(null)
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState('ttl')
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)
  const [loaded, setLoaded] = useState<number | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const now = (await request('triples-status')) as unknown as Status
    if (now.ok) setStatus(now)
  }, [request])
  useEffect(() => void refresh(), [refresh])
  useEffect(() => {
    if (!status?.running) return
    const timer = window.setInterval(() => void refresh(), 1000)
    return () => window.clearInterval(timer)
  }, [refresh, status?.running])

  const start = async (): Promise<void> => {
    setFailure('')
    const begun = (await request('triples-start', { format })) as unknown as Status
    if (begun.ok) setStatus({ ...begun, now: begun.startedAt })
    else setFailure(begun.message ?? t('Could not start.', '没能开始。'))
  }

  const download = async (name: string): Promise<void> => {
    setFailure('')
    const parts: BlobPart[] = []
    for (let offset = 0; ; ) {
      const chunk = (await request('triples-read', { offset })) as unknown as Chunk
      if (!chunk.ok || chunk.next === undefined) {
        setFailure(chunk.message ?? t('The download stopped.', '下载中断了。'))
        setLoaded(null)
        return
      }
      parts.push(Uint8Array.from(atob(chunk.data ?? ''), (char) => char.charCodeAt(0)))
      if (chunk.next === offset || chunk.next >= (chunk.size ?? 0)) break
      offset = chunk.next
      setLoaded(Math.round((offset / (chunk.size || 1)) * 100))
    }
    setLoaded(null)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob(parts))
    link.download = name
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  }

  const done = status?.running ? null : status?.result
  const path = done?.path ?? ''
  const seconds = Math.max(0, Math.round(((status?.now ?? 0) - (status?.startedAt ?? 0)) / 1000))
  return (
    <>
      <Button type="button" size="sm" variant="outline" data-export-open="" onClick={() => setOpen(true)}>
        <FileOutput size={14} />{status?.running ? t(`Exporting… ${seconds} s`, `正在导出… ${seconds} 秒`) : t('Export all triples', '导出全部三元组')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg" data-export-triples={status?.running ? 'running' : done?.ok ? 'done' : 'idle'}>
          <DialogHeader>
            <DialogTitle>{t('Export all triples', '导出全部三元组')}</DialogTitle>
            <DialogDescription>
              {t('One file with the ontology and all data, for a reasoner or another RDF tool. It is a snapshot of this moment.', '把本体和全部数据写进一个文件，可以直接交给推理机或其他 RDF 工具。内容是导出那一刻的。')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <select
              aria-label={t('File format', '文件格式')}
              value={format}
              disabled={status?.running}
              onChange={(event) => setFormat(event.target.value)}
              className="h-8 flex-1 rounded-md border border-border bg-background px-2 text-sm"
            >
              <option value="ttl">{t('Turtle (.ttl), for most tools', 'Turtle（.ttl），大多数工具都认')}</option>
              <option value="nt">{t('N-Triples (.nt), one per line', 'N-Triples（.nt），一行一条')}</option>
              <option value="rdf">{t('RDF/XML (.rdf), for older tools', 'RDF/XML（.rdf），较老的工具用')}</option>
            </select>
            <Button type="button" size="sm" data-export-start="" disabled={status === null || status.running} onClick={() => void start()}>
              {status?.running ? t(`Exporting… ${seconds} s`, `正在导出… ${seconds} 秒`) : done?.ok ? t('Export again', '重新导出') : t('Export', '开始导出')}
            </Button>
          </div>
      {done?.ok ? (
        <div className="space-y-2 rounded-lg bg-muted/60 px-3 py-2 text-xs">
          <p data-export-result="">
            {t(
              `${(done.triples ?? 0).toLocaleString()} triples of data and ${done.ontologyTriples ?? 0} of the ontology, ${size(done.bytes ?? 0)}, written at ${new Date(status?.finishedAt ?? 0).toLocaleTimeString()}.`,
              `数据 ${(done.triples ?? 0).toLocaleString()} 条，本体定义 ${done.ontologyTriples ?? 0} 条，共 ${size(done.bytes ?? 0)}，${new Date(status?.finishedAt ?? 0).toLocaleTimeString()} 导出。`
            )}
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate">{path}</code>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void navigator.clipboard?.writeText(path).then(() => setCopied(true))}>
              {copied ? <Check size={13} /> : <Copy size={13} />}{t('Copy path', '复制路径')}
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={loaded !== null} onClick={() => void download(path.split('/').pop() ?? 'triples.ttl')}>
              <Download size={13} />{loaded === null ? t('Download', '下载') : `${loaded}%`}
            </Button>
          </div>
          {done.notIncluded?.length ? (
            <p className="text-amber-800 dark:text-amber-200">
              {t(`Not included: ${done.notIncluded.join(', ')}. Its data stays with the other ontology.`, `不包含：${done.notIncluded.join('、')}。它的数据在对方那里，需要的话从那边导出。`)}
            </p>
          ) : null}
        </div>
      ) : null}
      {failure || (done && !done.ok) ? <p role="alert" className="text-xs text-destructive">{failure || done?.message}</p> : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
