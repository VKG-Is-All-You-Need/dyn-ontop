import { useEffect, useState } from 'react'
import { House } from 'lucide-react'
import { useIntlLocale } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  ONTOLOGY_HOME_ENTITY_PREFIX,
  openOntologyHome,
  useOntologyProjectForWorktree
} from '../ontology-ui-bridge'
import { OntologyProjectHome } from './OntologyProjectHome'

const EMPTY_PANE_DELAY_MS = 250

/** The home's fixed place at the start of the tab strip; its own pinned tab takes over while open. */
export function OntologyHomeStripButton({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const chinese = useIntlLocale().startsWith('zh')
  const project = useOntologyProjectForWorktree(worktreeId)
  const isFirstGroup = useAppStore(
    (state) => (state.groupsByWorktree[worktreeId]?.[0]?.id ?? groupId) === groupId
  )
  const isOpen = useAppStore((state) =>
    (state.unifiedTabsByWorktree[worktreeId] ?? []).some((tab) =>
      tab.entityId.startsWith(ONTOLOGY_HOME_ENTITY_PREFIX)
    )
  )
  if (!project || !isFirstGroup || isOpen) {
    return null
  }
  return (
    <button
      type="button"
      data-ontology-home-button=""
      title={chinese ? '项目首页' : 'Project home'}
      onClick={() => openOntologyHome({ projectId: project.projectId, worktreeId })}
      className="flex shrink-0 items-center gap-1.5 self-stretch border-e border-border px-3 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <House size={14} aria-hidden />
      {chinese ? '首页' : 'Home'}
    </button>
  )
}

/** Fills a workspace that has no tabs. The wait keeps it from flashing while a new tab is opening. */
export function OntologyHomeEmptyPane({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const project = useOntologyProjectForWorktree(worktreeId)
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), EMPTY_PANE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [])
  return project && settled ? (
    <OntologyProjectHome
      projectId={project.projectId}
      worktreeId={worktreeId}
      groupId={groupId}
      isActive
    />
  ) : null
}
