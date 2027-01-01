import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBilingualText } from '../common/use-bilingual-text'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Database,
  EyeOff,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { JdbcConnectionForm, type JdbcFormValue } from '../common/JdbcConnectionForm'
import { ProjectFilePicker } from '../common/ProjectFilePicker'
import type { Request } from '../OntologyWorkspace'
import type { WorkbenchContextCapsule } from '../context-bus/workbench-context-bus'
import { SampleRowsTable, shortName } from './SampleRowsTable'
import { SourceUsageCard, SourceUsageMark, type SourceUsageReport } from './SourceUsageCard'

export type SourceCategory = 'vkg-jdbc' | 'structured-file' | 'kg-source' | 'unstructured-doc'
export type SecretRefKind = 'session' | 'env'

function slugifySourceId(input: string, fallback = 'source'): string {
  const cleaned = (input || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 60)
  return cleaned || fallback
}

export type SourceSecretRef = {
  kind: SecretRefKind
  alias: string
}

export type DataSourceEntry = {
  id: string
  label: string
  /** What the data is, written by the agent or person who registered it. */
  description?: string
  category: SourceCategory
  adapter: string
  enabled: boolean
  autoDiscovered: boolean
  pushdownCapable: boolean
  origin: string
  status: string
  hasSessionSecret?: boolean
  config: Record<string, unknown>
  secretRef: SourceSecretRef | null
}

type SourceHealthResult = {
  ok: boolean
  status?: string
  latencyMs?: number
  summary?: string
  pushdownCapable?: boolean
  metrics?: Record<string, unknown>
  message?: string
}

type SourceCatalogResult = {
  ok: boolean
  sourceId?: string
  category?: SourceCategory
  adapter?: string
  pushdownCapable?: boolean
  summary?: string
  items?: Record<string, unknown>[]
  metrics?: Record<string, unknown>
  message?: string
}

type SourceSampleResult = {
  ok: boolean
  sourceId?: string
  category?: SourceCategory
  columns?: string[]
  rows?: unknown[][]
  totalRows?: number
  truncated?: boolean
  quality?: Record<string, unknown>[]
  message?: string
}

type SourceListing = {
  ok: boolean
  manifestExists?: boolean
  revision?: string
  ignoredPaths?: string[]
  counts?: Record<SourceCategory, number>
  sources?: DataSourceEntry[]
  message?: string
}

/** How often to look for sources an agent has added or described while this page is open. */
const LIST_POLL_MS = 5000
const USAGE_POLL_MS = 15000

/** Files in the project can be opened right away; database servers and remote endpoints wait for a click. */
function opensDirectly(source: DataSourceEntry): boolean {
  return source.category === 'vkg-jdbc'
    ? String(source.config.jdbcUrl ?? '').startsWith('jdbc:duckdb:')
    : typeof source.config.path === 'string'
}

function sourceName(source: DataSourceEntry, chinese: boolean): string {
  const generated = source.id === 'auto-vkg-primary' && ['Workspace JDBC', 'Project database'].includes(source.label)
  return generated ? (chinese ? '项目数据库' : 'Project database') : source.label
}

function manifestEntry(item: DataSourceEntry): Record<string, unknown> {
  return {
    id: item.id,
    label: item.label,
    description: item.description ?? '',
    category: item.category,
    adapter: item.adapter,
    enabled: item.enabled !== false,
    status: item.status,
    config: item.config,
    secretRef: item.secretRef
  }
}

const CATEGORIES: readonly {
  id: 'all' | SourceCategory
  en: string
  zh: string
}[] = [
  { id: 'all', en: 'All Sources', zh: '全部' },
  { id: 'vkg-jdbc', en: 'Databases', zh: '数据库' },
  { id: 'structured-file', en: 'Tables', zh: '表格文件' },
  { id: 'kg-source', en: 'Graphs', zh: '图谱' },
  { id: 'unstructured-doc', en: 'Documents', zh: '文档' }
]

const ADAPTER_OPTIONS: Record<SourceCategory, readonly { value: string; en: string; zh: string }[]> = {
  'vkg-jdbc': [{ value: 'jdbc', en: 'JDBC Relational Database', zh: 'JDBC 关系数据库' }],
  'structured-file': [{ value: 'duckdb-file', en: 'DuckDB CSV / Parquet / JSON', zh: 'DuckDB CSV / Parquet / JSON' }],
  'kg-source': [
    { value: 'rdf-file', en: 'Local RDF / Turtle / OWL', zh: '本地 RDF / Turtle / OWL' },
    { value: 'sparql-http', en: 'SPARQL endpoint or another dynamic ontology', zh: 'SPARQL 端点，或另一个动态本体' },
    { value: 'neo4j-http', en: 'Neo4j (preview only)', zh: 'Neo4j（只能预览）' }
  ],
  'unstructured-doc': [{ value: 'document-text', en: 'PDF / DOCX / Markdown / TXT', zh: 'PDF / DOCX / Markdown / TXT' }]
}

function categoryIcon(category: SourceCategory): React.ComponentType<{ size?: number; className?: string }> {
  if (category === 'vkg-jdbc') return Database
  if (category === 'structured-file') return FileSpreadsheet
  if (category === 'kg-source') return Network
  return FileText
}

/** One color per kind of data, used for its icon, its group and its label. */
const CATEGORY_TONE: Record<SourceCategory, string> = {
  'vkg-jdbc': 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  'structured-file': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'kg-source': 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  'unstructured-doc': 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
}

/** Where the data is, short enough for the list: a file name, or the address of a server. */
function sourcePlace(source: DataSourceEntry): string {
  const { path, jdbcUrl, endpointUrl, endpoint } = source.config
  const place = String(path ?? jdbcUrl ?? endpointUrl ?? endpoint ?? '')
  const file = path ? place : place.startsWith('jdbc:duckdb:') ? place.slice('jdbc:duckdb:'.length) : ''
  return file ? (file.split('/').pop() ?? file) : place.replace(/^jdbc:/, '')
}

function categoryLabel(category: SourceCategory, chinese: boolean): string {
  const found = CATEGORIES.find((item) => item.id === category)
  return found ? (chinese ? found.zh : found.en) : category
}

function formatStatValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—'
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—'
    return Number.isInteger(val) ? String(val) : val.toFixed(2)
  }
  return String(val)
}

function parseNullPercent(item: Record<string, unknown>): number {
  const raw = item.null_percentage ?? item.nullPercentage ?? 0
  const n = typeof raw === 'number' ? raw : Number.parseFloat(String(raw))
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
}

function summarizeSourceForCapsule(
  source: DataSourceEntry,
  health?: SourceHealthResult,
  catalog?: SourceCatalogResult,
  sample?: SourceSampleResult
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (source.description) out.description = source.description
  if (source.config.path) out.path = String(source.config.path)
  if (source.config.jdbcUrl) out.jdbcUrl = String(source.config.jdbcUrl)
  if (source.config.endpointUrl) out.endpointUrl = String(source.config.endpointUrl)
  if (source.config.endpoint) out.endpointUrl = String(source.config.endpoint)
  out.pushdownCapable = source.pushdownCapable
  if (health) {
    out.healthStatus = health.status ?? (health.ok ? 'healthy' : 'error')
    if (health.latencyMs !== undefined) out.latencyMs = health.latencyMs
  }
  if (catalog?.ok) {
    if (catalog.summary) out.catalogSummary = catalog.summary
    if (catalog.metrics) out.metrics = catalog.metrics
    if (catalog.items && catalog.items.length > 0) {
      out.itemNames = catalog.items
        .slice(0, 12)
        .map((item) => String(item.columnName ?? item.column ?? item.name ?? item.table ?? item.iri ?? item.location ?? item.anchor ?? ''))
        .filter(Boolean)
    }
  }
  if (sample?.ok) {
    out.totalRows = sample.totalRows
    if (sample.columns && sample.columns.length > 0) {
      out.columns = sample.columns.slice(0, 16)
    }
  }
  return out
}

export function DataSourcesPanel({
  projectId,
  projectName,
  request,
  chinese,
  onSendCapsule,
  onCountChanged,
  onOpenPipeline,
  onShowOntology,
  onShowObjects
}: {
  projectId: string
  projectName: string
  request: Request
  chinese: boolean
  onSendCapsule: (capsule: WorkbenchContextCapsule, instruction: string) => Promise<void>
  onCountChanged?: (count: number) => void
  onOpenPipeline: (pipelineId?: string, nodeId?: string) => void
  onShowOntology: (classIri?: string) => void
  onShowObjects: () => void
}): React.JSX.Element {
  const t = useBilingualText(chinese)
  const [usage, setUsage] = useState<SourceUsageReport['sources']>()
  const [usageSeq, setUsageSeq] = useState(0)
  const [sources, setSources] = useState<DataSourceEntry[]>([])
  const [ignoredPaths, setIgnoredPaths] = useState<string[]>([])
  const [ignoredOpen, setIgnoredOpen] = useState(false)
  const [counts, setCounts] = useState<Record<SourceCategory, number>>({
    'vkg-jdbc': 0,
    'structured-file': 0,
    'kg-source': 0,
    'unstructured-doc': 0
  })
  const [revision, setRevision] = useState('')
  const [filter, setFilter] = useState<'all' | SourceCategory>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedTable, setSelectedTable] = useState('')
  const [loading, setLoading] = useState(false)
  const [profiling, setProfiling] = useState(false)
  const [listedAt, setListedAt] = useState(0)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const listingRef = useRef('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [healthById, setHealthById] = useState<Record<string, SourceHealthResult>>({})
  const [catalogById, setCatalogById] = useState<Record<string, SourceCatalogResult>>({})
  const [sampleById, setSampleById] = useState<Record<string, SourceSampleResult>>({})
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null)
  const [formId, setFormId] = useState('')
  const [formLabel, setFormLabel] = useState('')
  const [formDescription, setFormDescription] = useState('')
  const [formCategory, setFormCategory] = useState<SourceCategory>('structured-file')
  const [formAdapter, setFormAdapter] = useState('duckdb-file')
  const [formPath, setFormPath] = useState('')
  const [formJdbcUrl, setFormJdbcUrl] = useState('')
  const [formJdbcDriver, setFormJdbcDriver] = useState('')
  const [formEndpoint, setFormEndpoint] = useState('')
  const [formUsername, setFormUsername] = useState('')
  const [formSecretKind, setFormSecretKind] = useState<SecretRefKind>('session')
  const [formSecretAlias, setFormSecretAlias] = useState('')
  const [formSessionSecret, setFormSessionSecret] = useState('')
  const [formRemember, setFormRemember] = useState(true)
  const [formIdManual, setFormIdManual] = useState(false)
  const [formAdvancedOpen, setFormAdvancedOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const panelRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const [isWidePane, setIsWidePane] = useState(false)

  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    const update = (): void => {
      setIsWidePane(el.getBoundingClientRect().width >= 700)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const applyListing = useCallback(
    (res: SourceListing) => {
      const nextSources = res.sources ?? []
      listingRef.current = JSON.stringify([res.revision, nextSources])
      setSources(nextSources)
      setIgnoredPaths(res.ignoredPaths ?? [])
      setRevision(res.revision ?? '')
      if (res.counts) setCounts(res.counts)
      onCountChanged?.(nextSources.length)
      setSelectedId((prev) =>
        prev && nextSources.some((item) => item.id === prev) ? prev : null
      )
      setListedAt((prev) => prev + 1)
    },
    [onCountChanged]
  )

  const loadSources = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = (await request('sources-list' as never)) as unknown as SourceListing
      if (!res.ok) {
        setError(res.message ?? t('Could not list data sources.', '无法读取数据源清单。'))
        return
      }
      applyListing(res)
    } finally {
      setLoading(false)
    }
  }, [applyListing, request, t])

  useEffect(() => {
    void loadSources()
  }, [loadSources])

  // An agent may add or describe data while this page is open.
  useEffect(() => {
    let busy = false
    const timer = setInterval(() => {
      if (busy || saving || editorOpen || document.hidden || !panelRef.current?.offsetParent) return
      busy = true
      const before = listingRef.current
      void (request('sources-list' as never) as unknown as Promise<SourceListing>)
        .then((res) => {
          if (!res.ok || listingRef.current !== before) return
          if (JSON.stringify([res.revision, res.sources ?? []]) !== before) applyListing(res)
        })
        .catch(() => {})
        .finally(() => {
          busy = false
        })
    }, LIST_POLL_MS)
    return () => clearInterval(timer)
  }, [applyListing, editorOpen, request, saving])

  // Publishing, or an agent's work, changes how data is used. The service answers from memory until a file changes.
  useEffect(() => {
    let current = true
    const read = (): void => {
      void (request('source-usage') as unknown as Promise<SourceUsageReport>)
        .then((report) => {
          if (current && report.ok) setUsage(report.sources)
        })
        .catch(() => {})
    }
    if (listedAt > 0) read()
    const timer = setInterval(() => {
      if (!document.hidden && panelRef.current?.offsetParent) read()
    }, USAGE_POLL_MS)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [listedAt, request, usageSeq])

  const filteredSources = useMemo(
    () =>
      CATEGORIES.filter(({ id }) => id !== 'all' && (filter === 'all' || filter === id)).flatMap(({ id }) =>
        sources.filter((item) => item.category === id)
      ),
    [filter, sources]
  )

  const selected = useMemo(
    () => filteredSources.find((item) => item.id === selectedId) ?? filteredSources[0] ?? null,
    [filteredSources, selectedId]
  )

  const selectedHealth = selected ? healthById[selected.id] : undefined
  const selectedCatalog = selected ? catalogById[selected.id] : undefined
  const selectedSample = selected ? sampleById[selected.id] : undefined
  const failedRead = [selectedSample, selectedCatalog].find((result) => result && !result.ok)
  const selectedUnreadable = failedRead ? (failedRead.message ?? '') : null

  // Show what is inside a file as soon as it is selected. The service only reads it again after it changed.
  const openId = selected && opensDirectly(selected) ? selected.id : null
  const openTables = selected?.category === 'vkg-jdbc'
  useEffect(() => {
    if (!openId) return
    let current = true
    setOpeningId(openId)
    const read = async <T,>(operation: string, input: object, keep: (value: T) => void): Promise<T> => {
      const value = (await request(operation as never, { sourceId: openId, ...input }).catch((reason: unknown) => ({
        ok: false,
        message: reason instanceof Error ? reason.message : String(reason)
      }))) as unknown as T
      if (current) keep(value)
      return value
    }
    const readSample = (table?: string): Promise<SourceSampleResult> =>
      read('source-sample', { limit: 25, ...(table ? { table } : {}) }, (value) =>
        setSampleById((prev) => ({ ...prev, [openId]: value }))
      )
    const readCatalog = (): Promise<SourceCatalogResult> =>
      read('source-catalog', {}, (value) => setCatalogById((prev) => ({ ...prev, [openId]: value })))
    const readTables = async (): Promise<void> => {
      const catalog = await readCatalog()
      const table = catalog.items?.[0]?.name ?? catalog.items?.[0]?.table
      if (!current || typeof table !== 'string') return
      setSelectedTable(table)
      await readSample(table)
    }
    void (openTables ? readTables() : Promise.all([readSample(), readCatalog()])).finally(() => {
      if (current) setOpeningId(null)
    })
    return () => {
      current = false
    }
  }, [listedAt, openId, openTables, request])

  async function runProfile(source: DataSourceEntry, tableOverride?: string): Promise<void> {
    setProfiling(true)
    setError('')
    setNotice('')
    try {
      const targetTable = tableOverride ?? selectedTable
      const probeRes = (await request('source-probe' as never, { sourceId: source.id })) as unknown as SourceHealthResult
      setHealthById((prev) => ({ ...prev, [source.id]: probeRes }))

      const catalogRes = (await request('source-catalog' as never, { sourceId: source.id, fresh: true })) as unknown as SourceCatalogResult
      setCatalogById((prev) => ({ ...prev, [source.id]: catalogRes }))

      let sampleTable = targetTable
      if (!sampleTable && source.category === 'vkg-jdbc' && catalogRes.items?.length) {
        const firstTable = catalogRes.items[0]?.name ?? catalogRes.items[0]?.table
        if (typeof firstTable === 'string') {
          sampleTable = firstTable
          setSelectedTable(firstTable)
        }
      }
      const sampleRes = (await request('source-sample' as never, {
        sourceId: source.id,
        limit: 25,
        fresh: true,
        ...(sampleTable ? { table: sampleTable } : {})
      })) as unknown as SourceSampleResult
      setSampleById((prev) => ({ ...prev, [source.id]: sampleRes }))
      if (!probeRes.ok && probeRes.message) {
        setError(probeRes.message)
      } else if (!catalogRes.ok && catalogRes.message) {
        setError(catalogRes.message)
      } else {
        setNotice(
          t(
            `Profile completed for ${source.label}.`,
            `「${source.label}」检查完成。`
          )
        )
      }
    } finally {
      setProfiling(false)
    }
  }

  function openAddDialog(): void {
    setEditingOriginalId(null)
    setFormId('')
    setFormLabel('')
    setFormDescription('')
    setFormCategory('structured-file')
    setFormAdapter('duckdb-file')
    setFormPath('')
    setFormJdbcUrl('')
    setFormJdbcDriver('')
    setFormEndpoint('')
    setFormUsername('')
    setFormSecretKind('session')
    setFormSecretAlias('')
    setFormSessionSecret('')
    setFormIdManual(false)
    setFormAdvancedOpen(false)
    setFormError('')
    setEditorOpen(true)
  }

  function openEditDialog(source: DataSourceEntry): void {
    const isAuto = source.autoDiscovered
    setEditingOriginalId(isAuto ? null : source.id)
    const derivedAutoId = isAuto
      ? slugifySourceId(String(source.config.path ?? source.label).replace(/\.[^.]+$/, ''), 'data-source')
      : source.id
    setFormId(derivedAutoId)
    setFormLabel(source.label)
    setFormDescription(source.description ?? '')
    setFormCategory(source.category)
    setFormAdapter(source.adapter)
    setFormPath(String(source.config.path ?? ''))
    setFormJdbcUrl(String(source.config.jdbcUrl ?? ''))
    setFormJdbcDriver(String(source.config.driver ?? ''))
    setFormEndpoint(String(source.config.endpointUrl ?? source.config.endpoint ?? ''))
    setFormUsername(String(source.config.username ?? ''))
    const safeKind: SecretRefKind = source.secretRef?.kind === 'env' ? 'env' : 'session'
    setFormSecretKind(safeKind)
    setFormSecretAlias(source.secretRef?.alias ?? '')
    setFormSessionSecret('')
    setFormIdManual(!isAuto)
    setFormAdvancedOpen(false)
    setFormError('')
    setEditorOpen(true)
  }

  async function saveManifestState(
    nextSources: DataSourceEntry[],
    nextIgnored: string[],
    successMsg?: string
  ): Promise<boolean> {
    const manifestSources = nextSources
      .filter((item) => !item.autoDiscovered)
      .map(manifestEntry)
    const res = (await request('sources-save' as never, {
      revision,
      manifest: { schemaVersion: 1, sources: manifestSources, ignoredPaths: nextIgnored }
    })) as unknown as SourceListing
    if (!res.ok) {
      setError(res.message ?? t('Could not update dyontop-sources.json.', '更新 dyontop-sources.json 失败。'))
      return false
    }
    applyListing(res)
    if (successMsg) setNotice(successMsg)
    return true
  }

  async function toggleSourceEnabled(source: DataSourceEntry, enabled: boolean): Promise<void> {
    if (source.autoDiscovered) {
      const rel = String(source.config.path ?? '').trim()
      if (!enabled && rel) {
        await muteAutoDiscovered(rel)
      }
      return
    }
    const nextList = sources.map((item) => (item.id === source.id ? { ...item, enabled } : item))
    await saveManifestState(
      nextList,
      ignoredPaths,
      enabled ? t(`Enabled ${source.label}.`, `已启用「${source.label}」。`) : t(`Disabled ${source.label}.`, `已停用「${source.label}」。`)
    )
  }

  async function muteAutoDiscovered(relPath: string): Promise<void> {
    if (!relPath) return
    const nextIgnored = [...new Set([...ignoredPaths, relPath])].sort()
    await saveManifestState(
      sources,
      nextIgnored,
      t(`Ignored auto-discovered file: ${relPath}`, `已忽略自动发现文件：${relPath}`)
    )
  }

  async function unmuteIgnoredPath(relPath: string): Promise<void> {
    const nextIgnored = ignoredPaths.filter((p) => p !== relPath)
    await saveManifestState(
      sources,
      nextIgnored,
      t(`Restored auto-discovered file: ${relPath}`, `已恢复自动发现文件：${relPath}`)
    )
  }

  async function saveSourceForm(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setFormError('')
    setSaving(true)
    try {
      const config: Record<string, unknown> = {}
      if (formAdapter === 'duckdb-file' || formAdapter === 'rdf-file' || formAdapter === 'document-text') {
        if (!formPath.trim()) {
          setFormError(t('Enter a project-relative file path.', '请填写项目内相对文件路径。'))
          return
        }
        config.path = formPath.trim()
      } else if (formAdapter === 'jdbc') {
        if (!formJdbcUrl.trim()) {
          setFormError(t('Enter a JDBC URL.', '请填写 JDBC 连接串。'))
          return
        }
        config.jdbcUrl = formJdbcUrl.trim()
        if (formJdbcDriver.trim()) config.driver = formJdbcDriver.trim()
        if (formUsername.trim()) config.username = formUsername.trim()
      } else {
        if (!formEndpoint.trim()) {
          setFormError(t('Enter an HTTP/HTTPS endpoint URL.', '请填写端点地址。'))
          return
        }
        config.endpointUrl = formEndpoint.trim()
        if (formUsername.trim()) config.username = formUsername.trim()
      }

      const effectiveId = formId.trim() || slugifySourceId(formLabel || formPath || formJdbcUrl, 'source')
      const server = formAdapter === 'jdbc' && /^jdbc:(?:postgresql|mysql|mariadb|sqlserver|oracle)/i.test(formJdbcUrl.trim())
      const trimmedAlias = formSecretAlias.trim() || (formSessionSecret || server ? effectiveId : '')
      const secretRef = trimmedAlias ? { kind: formSecretKind, alias: trimmedAlias } : null
      const entry = {
        id: effectiveId,
        label: formLabel.trim() || effectiveId,
        description: formDescription.trim(),
        category: formCategory,
        adapter: formAdapter,
        enabled: true,
        status: 'untested',
        config,
        secretRef
      }

      const existingManifest = sources
        .filter((item) => !item.autoDiscovered && item.id !== editingOriginalId && item.id !== entry.id)
        .map(manifestEntry)

      const res = (await request('sources-save' as never, {
        revision,
        manifest: { schemaVersion: 1, sources: [...existingManifest, entry], ignoredPaths }
      })) as unknown as SourceListing
      if (!res.ok) {
        setFormError(res.message ?? t('Could not save data source.', '保存数据源失败。'))
        return
      }

      if (trimmedAlias && formSecretKind === 'session' && formSessionSecret) {
        const secretRes = (await request('source-secret' as never, {
          alias: trimmedAlias,
          secret: formSessionSecret,
          remember: formRemember
        })) as unknown as { ok: boolean; message?: string }
        if (!secretRes.ok) {
          setFormError(secretRes.message ?? t('Source saved, but session secret failed.', '数据源已保存，但会话凭据写入失败。'))
          return
        }
      }

      applyListing(res)
      setSelectedId(entry.id)
      setFormSessionSecret('')
      setEditorOpen(false)
      setNotice(
        t(
          'Saved to dyontop-sources.json (without plaintext credentials).',
          '已写入 dyontop-sources.json（未存储任何明文凭据）。'
        )
      )
      if (formAdapter === 'jdbc' || formAdapter === 'sparql-http') void runProfile({ ...entry, autoDiscovered: false } as unknown as DataSourceEntry, '')
    } finally {
      setSaving(false)
    }
  }

  async function removeManifestSource(source: DataSourceEntry): Promise<void> {
    if (source.autoDiscovered) return
    const remaining = sources
      .filter((item) => !item.autoDiscovered && item.id !== source.id)
      .map(manifestEntry)
    const res = (await request('sources-save' as never, {
      revision,
      manifest: { schemaVersion: 1, sources: remaining, ignoredPaths }
    })) as unknown as SourceListing
    if (!res.ok) {
      setError(res.message ?? t('Could not remove data source.', '移除数据源失败。'))
      return
    }
    if (source.secretRef?.kind === 'session') void request('source-secret' as never, { alias: source.secretRef.alias, secret: null })
    applyListing(res)
  }

  function connectInstruction(source: DataSourceEntry): string {
    const name = sourceName(source, chinese)
    const start = t(
      `Connect "${name}" to the ontology. First look at the current state with workspace_ontology_inspect(view="mappings"), workspace_sources_list and workspace_source_catalog, and tell me which class it fits and what identifies one object. `,
      `请把「${name}」接到本体上。先用 workspace_ontology_inspect(view="mappings")、workspace_sources_list 和 workspace_source_catalog 看清现状，告诉我它适合哪个类、靠什么唯一标识一个对象。`
    )
    const way = source.category === 'structured-file'
      ? t(
          'Then stage a pipeline with workspace_pipeline_propose: this source, a project-filter rule with keyColumns and nonNullColumns, and an output with targetClassIri, iriTemplate and propertyMappings (column, propertyIri, datatype). Applying it in Studio loads the rows and prepares the mapping, so do not write a load script.',
          '然后用 workspace_pipeline_propose 暂存一条加工流程：以这份数据为起点，加一步 project-filter 规则（写清 keyColumns 和 nonNullColumns），再加输出（targetClassIri、iriTemplate，以及 propertyMappings 里的 column、propertyIri、datatype）。我在 Studio 里点应用时会自动导入数据并生成映射，所以不用写导入脚本。'
        )
      : source.category === 'vkg-jdbc'
        ? t(
            'Then stage the mapping with workspace_ontology_propose. Read its tables where they are with the sqlPrefix of this source (FROM <sqlPrefix>table); do not export or copy them. If objects of this kind already come from another source, build the same IRI so that they become one.',
            '然后用 workspace_ontology_propose 暂存映射草稿。用这份数据的 sqlPrefix 直接读原表（FROM <sqlPrefix>表名），不要导出或复制数据。如果别的数据源里已有同类对象，要生成相同的 IRI，让它们合成一个。'
          )
        : t(
            'Then stage a pipeline with workspace_pipeline_propose that extracts the facts we need, keeps their source, and lets me review them.',
            '然后用 workspace_pipeline_propose 暂存一条加工流程：抽取需要的事实、保留出处，并留给我核对。'
          )
    return start + way + t(' Do not publish, and do not change business data.', '不要发布，也不要改动业务数据。')
  }

  async function sendSourceAgentAction(
    action: 'describe' | 'structure' | 'mapping' | 'risk',
    source: DataSourceEntry
  ): Promise<void> {
    const capsule: WorkbenchContextCapsule = {
      projectId,
      projectName,
      module: 'sources',
      kind: selectedCatalog?.ok ? 'profile' : 'source',
      sourceId: source.id,
      label: source.label,
      category: source.category,
      adapter: source.adapter,
      ...(selectedTable ? { table: selectedTable } : {}),
      summary: summarizeSourceForCapsule(source, selectedHealth, selectedCatalog, selectedSample)
    }
    const instruction =
      action === 'describe'
        ? t(
            `Write the introduction of "${source.label}". Look at its real content with workspace_source_catalog and workspace_source_sample first. Then set description on its entry in dyontop-sources.json (register it there first if it has no entry): 2-4 plain sentences saying what the data is, where it comes from, what one row or section stands for, and what to watch out for. Do the same for the other entries in that file without a description. Do not register README files or the project's own files such as the ontology, mapping, Actions and functions. Change nothing else.`,
            `请给「${sourceName(source, true)}」写一段介绍。先用 workspace_source_catalog 和 workspace_source_sample 看过真实内容，再写到 dyontop-sources.json 里这份数据的 description 字段（这份没登记过就先登记）。用两到四句大白话说清楚：这是什么数据、从哪来、一行（或一段）代表什么、使用时要注意什么。文件里其他已登记但没有 description 的数据也一起补上。不要登记 README，也不要登记本体、映射、动作、函数这些项目自己的文件。别的内容不要改。`
          )
        : action === 'structure'
        ? t(
            'Explain the schema structure, column completeness, cardinality, and key data quality findings for this source. Call workspace_source_catalog or workspace_source_sample (falling back to workspace_sources_list if sourceId changes) for additional detail.',
            '请解读该数据源的结构、字段完整度、基数分布与关键质量特征。如需补充细节，请调用 workspace_source_catalog 或 workspace_source_sample（若 sourceId 变更，先调用 workspace_sources_list）。'
          )
        : action === 'mapping'
          ? connectInstruction(source)
          : t(
              'Call workspace_source_catalog, workspace_source_sample, and workspace_pipeline_inspect (if a pipeline references this source) to audit primary key uniqueness gaps, null-percentage hazards, type mismatches, and cross-source join risks.',
              '请调用 workspace_source_catalog 与 workspace_source_sample（如已接入管道则一并调用 workspace_pipeline_inspect），排查主键唯一性隐患、高空值率字段、类型不一致以及跨源连接风险，并输出治理建议。'
            )
    await onSendCapsule(capsule, instruction)
  }

  return (
    <div ref={panelRef} data-data-sources-panel="" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('Source categories', '数据源分类')}>
          {CATEGORIES.map(({ id, en, zh }) => {
            const Icon = id === 'all' ? null : categoryIcon(id)
            const count = id === 'all' ? sources.length : (counts[id] ?? 0)
            const active = filter === id
            return (
              <button
                key={id}
                type="button"
                data-source-filter={id}
                aria-pressed={active}
                onClick={() => setFilter(id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-foreground hover:bg-accent'
                }`}
              >
                {Icon && id !== 'all' ? (
                  <Icon size={13} className={active ? undefined : CATEGORY_TONE[id].replace(/^\S+ /, '')} />
                ) : null}
                <span>{t(en, zh)}</span>
                <span className={`tabular-nums text-xs ${active ? 'opacity-90' : 'text-muted-foreground'}`}>
                  {count}
                </span>
              </button>
            )
          })}
        </div>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void loadSources()}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            {t('Refresh', '刷新')}
          </Button>
          <Button type="button" size="sm" onClick={openAddDialog}>
            <Plus size={14} />
            {t('Add Data Source', '添加数据')}
          </Button>
        </div>
      </div>

      {(error || notice) && (
        <div className="border-b border-border px-4 py-2 text-xs">
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : (
            <p role="status" className="text-muted-foreground">
              {notice}
            </p>
          )}
        </div>
      )}

      <div
        className={`grid min-h-0 flex-1 ${
          isWidePane
            ? 'grid-cols-[232px_minmax(0,1fr)] overflow-hidden'
            : 'grid-cols-1 overflow-y-auto'
        }`}
      >
        <aside
          className={`min-w-0 space-y-2 border-border bg-card/40 p-3 ${
            isWidePane
              ? 'overflow-y-auto border-r'
              : 'max-h-60 overflow-y-auto border-b'
          }`}
        >
          {filteredSources.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              {sources.length === 0
                ? t('No data yet. Add a database or upload a file.', '还没有数据。点右上角添加数据库或上传文件。')
                : t('Nothing of this kind.', '这一类还没有数据。')}
            </p>
          ) : (
            <ul className="space-y-1.5" role="list">
              {filteredSources.map((src, index) => {
                const startsGroup = src.category !== filteredSources[index - 1]?.category
                const Icon = categoryIcon(src.category)
                const isSelected = selected?.id === src.id
                const health = healthById[src.id]
                return (
                  <li key={src.id}>
                    {startsGroup ? (
                      <p
                        data-source-group={src.category}
                        className={`px-1 pb-1.5 text-xs font-medium text-muted-foreground ${index > 0 ? 'pt-2.5' : ''}`}
                      >
                        {categoryLabel(src.category, chinese)}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      data-source-item={src.id}
                      title={String(src.config.path ?? src.config.jdbcUrl ?? src.config.endpointUrl ?? src.config.endpoint ?? '')}
                      onClick={() => {
                        setSelectedId(src.id)
                        setSelectedTable('')
                      }}
                      className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                        isSelected
                          ? 'border-primary/60 bg-accent/60'
                          : 'border-border bg-card hover:bg-accent/40'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className={`flex size-8 shrink-0 items-center justify-center rounded-md ${CATEGORY_TONE[src.category]}`}>
                          <Icon size={16} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {sourceName(src, chinese)}
                            </span>
                            {health && !health.ok ? (
                              <span
                                className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive"
                              >
                                {t('Error', '异常')}
                              </span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p className="truncate text-xs text-muted-foreground">{sourcePlace(src) || src.adapter}</p>
                            {usage?.[src.id] ? <SourceUsageMark state={usage[src.id].state} chinese={chinese} /> : null}
                          </div>
                        </div>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {ignoredPaths.length > 0 && (
            <Collapsible open={ignoredOpen} onOpenChange={setIgnoredOpen} className="mt-2 border-t border-border pt-2">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex w-full items-center gap-1 px-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  {ignoredOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                  {t(`Ignored files (${ignoredPaths.length})`, `已忽略文件 (${ignoredPaths.length})`)}
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-1.5 space-y-1">
                {ignoredPaths.map((rel) => (
                  <div key={rel} className="flex items-center justify-between gap-1 rounded border bg-muted/30 px-2 py-1 text-xs">
                    <span className="truncate font-mono text-muted-foreground" title={rel}>{rel}</span>
                    <button
                      type="button"
                      className="shrink-0 text-primary hover:underline"
                      onClick={() => void unmuteIgnoredPath(rel)}
                      title={t('Restore auto-discovered file', '恢复显示该文件')}
                    >
                      <RotateCcw className="size-3" />
                    </button>
                  </div>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )}
        </aside>

        <section className="min-w-0 space-y-4 overflow-y-auto p-3">
          {selected ? (
            <>
              <header className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-card p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words text-base font-semibold">{sourceName(selected, chinese)}</h3>
                    <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${CATEGORY_TONE[selected.category]}`}>
                      {categoryLabel(selected.category, chinese)}
                    </span>
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    {String(selected.config.path ?? selected.config.jdbcUrl ?? selected.config.endpointUrl ?? selected.config.endpoint ?? '')}
                  </p>
                  {selected.description ? (
                    <p data-source-description="" className="max-w-3xl whitespace-pre-line break-words pt-1 text-sm leading-relaxed">
                      {selected.description}
                    </p>
                  ) : (
                    <p data-source-description-missing="" className="flex flex-wrap items-center gap-x-2 pt-1 text-sm text-muted-foreground">
                      {t('No introduction yet.', '还没有介绍。')}
                      <button
                        type="button"
                        data-source-agent-action="describe"
                        className="text-primary underline underline-offset-2"
                        onClick={() => void sendSourceAgentAction('describe', selected)}
                      >
                        {t('Ask an agent to write one', '让智能体写一段')}
                      </button>
                    </p>
                  )}
                  {selected.secretRef && !selected.hasSessionSecret ? (
                    <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <KeyRound size={11} />
                      {t(`Needs the password "${selected.secretRef.alias}"`, `需要密码“${selected.secretRef.alias}”，点“编辑”填写`)}
                    </p>
                  ) : null}
                  {selectedHealth?.summary ? <p className="text-xs text-muted-foreground">{selectedHealth.summary}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!selected.autoDiscovered && (
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Switch
                        checked={selected.enabled !== false}
                        onCheckedChange={(checked) => void toggleSourceEnabled(selected, checked)}
                      />
                      {selected.enabled !== false ? t('Enabled', '已启用') : t('Disabled', '已停用')}
                    </label>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    data-source-probe-button=""
                    disabled={profiling}
                    onClick={() => void runProfile(selected)}
                  >
                    <Activity size={14} className={profiling ? 'animate-pulse' : undefined} />
                    {profiling ? t('Profiling…', '正在检查…') : t('Check data', '检查数据')}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => openEditDialog(selected)}>
                    {selected.autoDiscovered ? t('Set up', '设置') : t('Edit', '编辑')}
                  </Button>
                  {selected.autoDiscovered && Boolean(selected.config.path) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      title={t('Ignore auto-discovered file', '忽略此自动发现文件')}
                      onClick={() => void muteAutoDiscovered(String(selected.config.path))}
                    >
                      <EyeOff size={14} />
                    </Button>
                  )}
                  {!selected.autoDiscovered && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={t('Remove source', '移除数据源')}
                      onClick={() => void removeManifestSource(selected)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  )}
                </div>
              </header>

              <SourceUsageCard
                source={selected}
                name={sourceName(selected, chinese)}
                usage={usage?.[selected.id]}
                databaseId={sources.find((item) => item.id === 'auto-vkg-primary')?.id ?? sources.find((item) => item.category === 'vkg-jdbc')?.id}
                factsId={sources.find((item) => usage?.[item.id]?.paths.some((path) => path.kind === 'facts'))?.id}
                request={request}
                chinese={chinese}
                onSelectSource={(id) => {
                  setFilter('all')
                  setSelectedId(id)
                }}
                onAskAgent={(instruction) => void onSendCapsule(
                  { projectId, projectName, module: 'sources', kind: 'source', sourceId: selected.id, label: sourceName(selected, chinese), category: selected.category, adapter: selected.adapter, summary: summarizeSourceForCapsule(selected, selectedHealth, selectedCatalog, selectedSample) },
                  instruction
                )}
                onExtractionChanged={() => setUsageSeq((prev) => prev + 1)}
                onShowContent={() => contentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                onShowObjects={onShowObjects}
                onConnect={() => void sendSourceAgentAction('mapping', selected)}
                onOpenPipeline={onOpenPipeline}
                onShowOntology={onShowOntology}
              />

              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 p-3">
                <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  <Sparkles size={13} />
                  {t('Ask an agent to:', '让智能体：')}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-source-agent-action="structure"
                  onClick={() => void sendSourceAgentAction('structure', selected)}
                >
                  <Send size={13} />
                  {t('Ask Agent: Structure & Quality', '看懂这份数据')}
                </Button>
                {usage?.[selected.id]?.state === 'active' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-source-agent-action="mapping"
                  onClick={() => void sendSourceAgentAction('mapping', selected)}
                >
                  <Network size={13} />
                  {t('Change how it is connected', '调整接入方式')}
                </Button>
                ) : null}
                {selected.category === 'structured-file' || selected.category === 'vkg-jdbc' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-source-agent-action="risk"
                  onClick={() => void sendSourceAgentAction('risk', selected)}
                >
                  <ShieldAlert size={13} />
                  {t('Ask Agent: Audit Keys & Join Risks', '排查主键和关联问题')}
                </Button>
                ) : null}
              </div>

              <div ref={contentRef} aria-hidden className="!mt-0 scroll-mt-3" />

              {selected.category === 'structured-file' && (selectedCatalog?.ok || selectedSample?.ok) && (
                <div data-duckdb-profile-panel="" className="space-y-4">
                  {selectedSample?.columns && selectedSample.columns.length > 0 && (
                    <SampleRowsTable columns={selectedSample.columns} rows={selectedSample.rows ?? []} total={selectedSample.totalRows} chinese={chinese} />
                  )}
                  {selectedCatalog?.ok && (
                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold">
                        {t('How complete is each column', '每一列填得全不全')}
                      </h4>
                    </div>
                    {selectedCatalog?.items && selectedCatalog.items.length > 0 ? (
                      <>
                        <div className="mb-4 grid gap-2 sm:grid-cols-2">
                          {selectedCatalog.items.map((col, idx) => {
                            const nullPct = parseNullPercent(col)
                            const completePct = Math.max(0, Math.min(100, 100 - nullPct))
                            const colName = String(col.columnName ?? col.column ?? col.column_name ?? col.name ?? `col_${idx}`)
                            return (
                              <div key={colName} className="space-y-1 rounded-lg border border-border bg-muted/25 p-2.5">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span className="truncate font-mono font-medium">{colName}</span>
                                  <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                                    {completePct.toFixed(1)}% {t('filled', '有值')}
                                  </span>
                                </div>
                                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={`h-full rounded-full ${
                                      completePct >= 95
                                        ? 'bg-emerald-500'
                                        : completePct >= 75
                                          ? 'bg-amber-500'
                                          : 'bg-destructive'
                                    }`}
                                    style={{ width: `${completePct}%` }}
                                  />
                                </div>
                              </div>
                            )
                          })}
                        </div>
                        <details>
                          <summary data-source-stats-toggle="" className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                            {t('More statistics', '更多统计')}
                          </summary>
                        <div className="mt-2 overflow-x-auto rounded-lg border border-border">
                          <table className="w-full table-fixed text-left text-xs">
                            <thead className="bg-muted/70 text-xs text-muted-foreground">
                              <tr>
                                <th className="w-[18%] truncate px-1.5 py-1.5 font-medium">{t('Column', '列名')}</th>
                                <th className="w-[14%] truncate px-1.5 py-1.5 font-medium">{t('Type', '类型')}</th>
                                <th className="w-[9%] whitespace-nowrap px-1.5 py-1.5 font-medium">{t('null %', '空值 %')}</th>
                                <th className="w-[16%] whitespace-nowrap px-1.5 py-1.5 font-medium">{t('approx_unique', '不同的值')}</th>
                                <th className="w-[13%] truncate px-1.5 py-1.5 font-medium">{t('min', '最小')}</th>
                                <th className="w-[13%] truncate px-1.5 py-1.5 font-medium">{t('max', '最大')}</th>
                                <th className="w-[9%] truncate px-1.5 py-1.5 font-medium">{t('avg', '平均')}</th>
                                <th className="w-[8%] truncate px-1.5 py-1.5 font-medium">{t('q50', '中位数')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedCatalog.items.map((col, idx) => {
                                const colName = formatStatValue(col.columnName ?? col.column ?? col.column_name)
                                const colType = formatStatValue(col.columnType ?? col.type ?? col.column_type)
                                const minVal = formatStatValue(col.min)
                                const maxVal = formatStatValue(col.max)
                                const avgVal = formatStatValue(col.avg)
                                const q50Val = formatStatValue(col.q50)
                                return (
                                  <tr key={idx} className="border-t border-border/70 hover:bg-muted/40">
                                    <td className="truncate px-1.5 py-1.5 font-mono font-medium" title={colName}>{colName}</td>
                                    <td className="truncate px-1.5 py-1.5 font-mono text-muted-foreground" title={colType}>{colType}</td>
                                    <td className="whitespace-nowrap px-1.5 py-1.5 tabular-nums">{formatStatValue(col.nullPercentage ?? col.null_percentage)}%</td>
                                    <td className="whitespace-nowrap px-1.5 py-1.5 tabular-nums">{formatStatValue(col.approxUnique ?? col.approx_unique)}</td>
                                    <td className="truncate px-1.5 py-1.5 font-mono" title={minVal}>{minVal}</td>
                                    <td className="truncate px-1.5 py-1.5 font-mono" title={maxVal}>{maxVal}</td>
                                    <td className="truncate px-1.5 py-1.5 tabular-nums" title={avgVal}>{avgVal}</td>
                                    <td className="truncate px-1.5 py-1.5 tabular-nums" title={q50Val}>{q50Val}</td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                        </details>
                      </>
                    ) : null}
                  </div>
                  )}
                </div>
              )}

              {selected.category === 'vkg-jdbc' && (selectedCatalog?.ok || selectedSample?.ok) && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-border bg-card p-4">
                    <h4 className="mb-3 text-sm font-semibold">{t('Relational Tables, PK & FK', '有哪些表')}</h4>
                    <div className="space-y-2.5">
                      {(selectedCatalog?.items ?? []).map((table, idx) => {
                        const tableName = String(table.name ?? table.table ?? `table_${idx}`)
                        const pks = Array.isArray(table.primaryKey)
                          ? table.primaryKey.map(String)
                          : Array.isArray(table.primaryKeys)
                            ? table.primaryKeys.map(String)
                            : []
                        const fks = Array.isArray(table.foreignKeys) ? table.foreignKeys : []
                        const cols = Array.isArray(table.columns) ? (table.columns as Record<string, unknown>[]) : []
                        return (
                          <div key={tableName} className="rounded-lg border border-border p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono text-xs font-semibold">{tableName}</span>
                              <div className="flex items-center gap-1.5">
                                {pks.length > 0 && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-xs text-amber-700 dark:text-amber-300">
                                    PK: {pks.join(', ')}
                                  </span>
                                )}
                                {fks.length > 0 && (
                                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-xs text-violet-700 dark:text-violet-300">
                                    FK: {fks.length}
                                  </span>
                                )}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setSelectedTable(tableName)
                                    void runProfile(selected, tableName)
                                  }}
                                >
                                  {t('Sample', '采样')}
                                </Button>
                              </div>
                            </div>
                            {cols.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {cols.map((col, cIdx) => (
                                  <span key={cIdx} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                                    {String(col.name ?? '')}:{String(col.typeName ?? col.type ?? '')}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                  {selectedSample?.columns && selectedSample.columns.length > 0 && (
                    <SampleRowsTable columns={selectedSample.columns} rows={selectedSample.rows ?? []} total={selectedSample.truncated ? undefined : selectedSample.totalRows} title={selectedTable} chinese={chinese} />
                  )}
                </div>
              )}

              {selected.category === 'kg-source' && (selectedCatalog?.ok || selectedSample?.ok) && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-border bg-card p-4">
                    <h4 className="mb-2 text-sm font-semibold">{t('Knowledge Graph Summary', '有哪些类型和关系')}</h4>
                    <p className="mb-3 text-xs text-muted-foreground">
                      {selected.adapter === 'sparql-http' ? t('Counted over the whole endpoint. Everything is queried there when needed.', '这是整个端点里有的。数据留在对方那里，查询时再去问。') : t(`${formatStatValue(selectedCatalog?.metrics?.tripleCount)} statements`, `共 ${formatStatValue(selectedCatalog?.metrics?.tripleCount)} 条事实`)}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(selectedCatalog?.items ?? []).filter((item) => item.entryType !== 'namespace').map((item, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
                          <span className="truncate" title={String(item.iri ?? '')}>
                            <span className="text-muted-foreground">{item.entryType === 'class' ? t('Type', '类型') : t('Relation', '关系')} </span>
                            {shortName(String(item.iri ?? item.name ?? ''))}
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{item.count ? t(`${formatStatValue(item.count)}×`, `${formatStatValue(item.count)} 次`) : ''}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {selectedSample?.columns && selectedSample.columns.length > 0 && (
                    <SampleRowsTable
                      columns={[t('Subject', '对象'), t('Relation', '关系'), t('Value', '值')]}
                      rows={(selectedSample.rows ?? []).map((row) => row.slice(0, 3))}
                      total={selectedSample.totalRows}
                      chinese={chinese}
                      shortNames
                    />
                  )}
                </div>
              )}

              {selected.category === 'unstructured-doc' && (selectedCatalog?.ok || selectedSample?.ok) && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-sm font-semibold">{t('Document Corpus Anchors', '文档内容')}</h4>
                    </div>
                    <p className="mb-3 text-xs text-muted-foreground">
                      {t(
                        `${formatStatValue(selectedCatalog?.metrics?.sectionCount)} sections, ${formatStatValue(selectedCatalog?.metrics?.totalChars)} characters`,
                        `共 ${formatStatValue(selectedCatalog?.metrics?.sectionCount)} 段、${formatStatValue(selectedCatalog?.metrics?.totalChars)} 字`
                      )}
                    </p>
                    <div className="space-y-2">
                      {(selectedCatalog?.items ?? []).map((anchor, idx) => (
                        <div key={idx} className="rounded-lg border border-border bg-muted/25 p-2.5 text-xs">
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="font-mono font-medium">{String(anchor.location ?? anchor.anchor ?? anchor.section ?? `#${idx + 1}`)}</span>
                            <span className="text-xs text-muted-foreground">{anchor.chars !== undefined ? t(`${anchor.chars} characters`, `${anchor.chars} 字`) : String(anchor.kind ?? '')}</span>
                          </div>
                          <p className="break-words text-muted-foreground">{String(anchor.excerpt ?? anchor.text ?? '')}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {!selectedCatalog && !selectedSample && !selectedHealth && !profiling && (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                  {openingId === selected.id || opensDirectly(selected)
                    ? t('Opening the data…', '正在打开数据…')
                    : t('Click "Check data" to connect and list the tables.', '点“检查数据”，连上去看看有哪些表。')}
                </div>
              )}
              {selectedUnreadable !== null && !profiling && openingId !== selected.id && (
                <div role="alert" data-source-unreadable="" className="rounded-xl border border-destructive/40 p-4 text-sm">
                  <p className="font-medium text-destructive">{t('This data could not be opened', '这份数据打不开')}</p>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{selectedUnreadable}</p>
                </div>
              )}
            </>
          ) : sources.length === 0 && !loading ? (
            <div data-sources-empty="" className="space-y-4 rounded-xl border border-dashed border-border p-8 text-center text-sm">
              <div className="space-y-1">
                <p className="font-medium">{t('No data is connected yet', '还没有接入数据')}</p>
                <p className="text-muted-foreground">
                  {t(
                    'Your ontology, Actions and functions are safe. This page only lists the databases and files that fill them with real objects.',
                    '你的本体、动作和函数都在，这里只列出给它们提供真实数据的数据库和文件。'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={openAddDialog}>
                  <Plus size={14} />
                  {t('Add Data Source', '添加数据')}
                </Button>
                {onSendCapsule ? (
                  <Button type="button" size="sm" variant="outline" data-sources-ask-sample="" onClick={() => void onSendCapsule(
                    { projectId, projectName, module: 'sources', kind: 'project', label: projectName, summary: { sourceCount: 0 } },
                    t(
                      'This project has an ontology but no data. Look at the ontology and prepare a small set of sample CSV files in data/ that fits it. Register each file in dyontop-sources.json with a description that says in plain words what it is, then tell me what you created. Do not change existing files.',
                      '这个项目有本体但还没有数据。请先查看本体，在 data/ 目录里准备一小套对应的示例 CSV，并登记到 dyontop-sources.json，每份都用大白话写好 description（是什么数据、一行代表什么）。最后告诉我准备了什么。不要改动其他已有文件。'
                    )
                  )}>
                    <Sparkles size={14} />
                    {t('Ask an agent for sample data', '让智能体准备示例数据')}
                  </Button>
                ) : null}
                <Button type="button" size="sm" variant="ghost" onClick={() => onShowOntology()}>
                  {t('View ontology', '看本体')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              {t('Select a source on the left or register a new source.', '从左侧选择数据源，或登记一个新的数据源。')}
            </div>
          )}
        </section>
      </div>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingOriginalId ? t('Edit Data Source', '编辑数据源') : t('Register Data Source', '登记数据源')}</DialogTitle>
            <DialogDescription>
              {t(
                'Databases are read where they are and nothing is copied. Passwords never go into the project.',
                '数据库会直接连过去读，不复制数据。密码不会写进项目文件。'
              )}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(event) => void saveSourceForm(event)}>
            <label className="block space-y-1 text-xs">
              {t('Display label', '显示名称')}
              <Input
                required
                value={formLabel}
                onChange={(e) => {
                  const val = e.target.value
                  setFormLabel(val)
                  if (!formIdManual) {
                    setFormId(slugifySourceId(val, 'data-source'))
                  }
                }}
                placeholder={t('Pump telemetry CSV', '泵站遥测 CSV')}
              />
            </label>
            <label className="block space-y-1 text-xs">
              {t('Introduction (optional)', '介绍（可选）')}
              <textarea
                value={formDescription}
                rows={3}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder={t('What is this data, and what does one row stand for?', '这是什么数据，一行代表什么？')}
                className="w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
              <label className="block min-w-0 space-y-1 text-xs">
                {t('Category', '数据源分类')}
                <Select
                  value={formCategory}
                  onValueChange={(value) => {
                    const nextCat = value as SourceCategory
                    setFormCategory(nextCat)
                    setFormAdapter(ADAPTER_OPTIONS[nextCat][0].value)
                  }}
                >
                  <SelectTrigger className="w-full" aria-label={t('Category', '数据源分类')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.filter((c) => c.id !== 'all').map((c) => (
                      <SelectItem key={c.id} value={c.id}>{t(c.en, c.zh)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {/* The select reports an empty value while its options are replaced. */}
              {ADAPTER_OPTIONS[formCategory].length > 1 ? (
                <label className="block min-w-0 space-y-1 text-xs">
                  {t('Format', '格式')}
                  <Select value={formAdapter} onValueChange={(value) => { if (value) setFormAdapter(value) }}>
                    <SelectTrigger className="w-full min-w-0 [&>span]:truncate" aria-label={t('Format', '格式')}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ADAPTER_OPTIONS[formCategory].map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>{t(opt.en, opt.zh)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : null}
            </div>
            {(formAdapter === 'duckdb-file' || formAdapter === 'rdf-file' || formAdapter === 'document-text') && (
              <div className="space-y-1 text-xs">
                <span className="font-medium">{t('Project file (pick or upload)', '项目文件（选择或上传）')}</span>
                <ProjectFilePicker
                  projectId={projectId}
                  request={request}
                  value={formPath}
                  chinese={chinese}
                  role={formAdapter === 'rdf-file' ? 'ontology' : 'documents'}
                  extensions={
                    formAdapter === 'duckdb-file'
                      ? ['.csv', '.tsv', '.parquet', '.json', '.jsonl', '.ndjson']
                      : formAdapter === 'rdf-file'
                        ? ['.ttl', '.owl', '.rdf', '.nt', '.nq', '.trig', '.jsonld']
                        : ['.pdf', '.docx', '.md', '.txt']
                  }
                  onChange={(rel) => setFormPath(rel)}
                  onUploaded={(meta) => {
                    if (!formLabel && meta.suggestedLabel) {
                      setFormLabel(meta.suggestedLabel)
                      if (!formIdManual) setFormId(slugifySourceId(meta.suggestedLabel, 'data-source'))
                    }
                  }}
                />
              </div>
            )}
            {formAdapter === 'jdbc' && (
              <JdbcConnectionForm
                projectId={projectId}
                request={request}
                chinese={chinese}
                heldPassword={formSessionSecret}
                onPasswordChange={setFormSessionSecret}
                remember={formRemember}
                onRememberChange={setFormRemember}
                sourceIdForProbe={editingOriginalId || undefined}
                value={{
                  jdbcUrl: formJdbcUrl,
                  driver: formJdbcDriver,
                  username: formUsername,
                  extraProperties: {}
                } as JdbcFormValue}
                onChange={(next) => {
                  setFormJdbcUrl(next.jdbcUrl)
                  setFormJdbcDriver(next.driver)
                  setFormUsername(next.username)
                }}
              />
            )}
            {(formAdapter === 'sparql-http' || formAdapter === 'neo4j-http') && (
              <>
                <label className="block space-y-1 text-xs">
                  {t('Endpoint URL', '端点 URL')}
                  <Input required type="url" value={formEndpoint} onChange={(e) => setFormEndpoint(e.target.value)} placeholder="https://..." />
                </label>
                <label className="block space-y-1 text-xs">
                  {t('Username (optional)', '用户名（可选）')}
                  <Input value={formUsername} onChange={(e) => setFormUsername(e.target.value)} />
                </label>
              </>
            )}
            {formAdapter !== 'jdbc' && (formAdapter === 'sparql-http' || formAdapter === 'neo4j-http') && (
              <label className="block space-y-1 text-xs">
                {t('Password or token, if it needs one', '密码或令牌（需要时填）')}
                <Input
                  type="password"
                  autoComplete="off"
                  value={formSessionSecret}
                  onChange={(e) => setFormSessionSecret(e.target.value)}
                />
                <span className="flex items-center gap-1.5 pt-1 text-muted-foreground">
                  <input type="checkbox" checked={formRemember} onChange={(e) => setFormRemember(e.target.checked)} />
                  {t('Remember on this computer', '记在这台电脑上')}
                </span>
              </label>
            )}
            <Collapsible open={formAdvancedOpen} onOpenChange={setFormAdvancedOpen} className="border-t border-border pt-2">
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  {formAdvancedOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  {t('Advanced ID & Credentials', '高级标识与凭据')}
                  <Badge variant="outline" className="ml-1 font-mono text-xs">
                    {formId || 'auto'}
                  </Badge>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2.5 pt-2.5">
                <label className="block space-y-1 text-xs">
                  {t('Source ID (auto-derived)', '数据源 ID（自动生成）')}
                  <Input
                    value={formId}
                    onChange={(e) => {
                      setFormIdManual(true)
                      setFormId(e.target.value)
                    }}
                    placeholder="pump-telemetry"
                    className="font-mono text-xs"
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    {t('secretRef kind', '凭据引用类型')}
                    <Select value={formSecretKind} onValueChange={(v) => setFormSecretKind(v as SecretRefKind)}>
                      <SelectTrigger aria-label={t('secretRef kind', '凭据引用类型')}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="session">{t('Session memory', '会话内存')}</SelectItem>
                        <SelectItem value="env">{t('Environment variable', '环境变量')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="block space-y-1 text-xs">
                    {t('secretRef alias (optional)', '凭据别名（可选）')}
                    <Input value={formSecretAlias} onChange={(e) => setFormSecretAlias(e.target.value)} placeholder="prod-db-pass" className="font-mono text-xs" />
                  </label>
                </div>
              </CollapsibleContent>
            </Collapsible>
            {formError && <p role="alert" className="text-xs text-destructive">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditorOpen(false)}>
                {t('Cancel', '取消')}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? t('Saving…', '正在保存…') : t('Save Source', '保存数据源')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
