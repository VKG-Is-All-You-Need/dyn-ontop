import { useEffect, useSyncExternalStore } from 'react'

export type OntologyDrafts = {
  ontology: boolean
  actionsDraft: boolean
  classes: number
  functions: number
  actions: number
  /** Empty when nothing is staged. Changes whenever a draft does. */
  revision: string
  canUndo: boolean
}

export type OntologyDraftsState = {
  drafts: OntologyDrafts | null
  /** Grows with each publish or undo, so open pages know to read the project again. */
  publishedSeq: number
  outcome: PublishOutcome | null
  busy: boolean
}

export type PublishOutcome =
  | { kind: 'published'; classes: number; functions: number; actions: number; sampleRemoved: boolean }
  | { kind: 'undone' }
  | { kind: 'failed'; code: string; message: string }

const POLL_MS = 3000
const EMPTY: OntologyDraftsState = { drafts: null, publishedSeq: 0, outcome: null, busy: false }
const states = new Map<string, OntologyDraftsState>()
const listeners = new Map<string, Set<() => void>>()
const watchers = new Map<string, { count: number; timer: number }>()

function update(projectId: string, change: Partial<OntologyDraftsState>): void {
  states.set(projectId, { ...(states.get(projectId) ?? EMPTY), ...change })
  for (const listener of listeners.get(projectId) ?? []) {
    listener()
  }
}

async function call(
  projectId: string,
  operation: 'drafts-status' | 'drafts-publish' | 'drafts-undo' | 'drafts-discard',
  input: Record<string, unknown> = {}
): Promise<Record<string, unknown> & { ok: boolean; message?: string; code?: string }> {
  try {
    return (await window.dyontop!.ontology(operation, { ...input, projectId })) as never
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function refreshOntologyDrafts(projectId: string): Promise<void> {
  const result = await call(projectId, 'drafts-status')
  if (!result.ok) {
    return
  }
  const next = result as unknown as OntologyDrafts
  const previous = states.get(projectId)
  const same = previous?.drafts?.revision === next.revision && previous.drafts.canUndo === next.canUndo
  if (same) {
    return
  }
  // Newly staged work replaces the message about the previous publish.
  const staged = next.revision !== '' && previous?.drafts?.revision !== next.revision
  update(projectId, { drafts: next, ...(staged && !previous?.busy ? { outcome: null } : {}) })
}

/** One click: publish everything that is staged. */
export async function publishOntologyDrafts(projectId: string): Promise<void> {
  const current = states.get(projectId) ?? EMPTY
  if (current.busy || !current.drafts?.revision) {
    return
  }
  update(projectId, { busy: true, outcome: null })
  const result = await call(projectId, 'drafts-publish', { revision: current.drafts.revision })
  await refreshOntologyDrafts(projectId)
  const seq = (states.get(projectId) ?? EMPTY).publishedSeq
  update(projectId, {
    busy: false,
    publishedSeq: result.ok ? seq + 1 : seq,
    outcome: result.ok
      ? {
          kind: 'published',
          classes: Number(result.classes ?? 0),
          functions: Number(result.functions ?? 0),
          actions: Number(result.actions ?? 0),
          sampleRemoved: result.sampleRemoved === true
        }
      : { kind: 'failed', code: result.code ?? '', message: result.message ?? '' }
  })
}

export async function undoOntologyPublish(projectId: string): Promise<void> {
  update(projectId, { busy: true })
  const result = await call(projectId, 'drafts-undo')
  await refreshOntologyDrafts(projectId)
  const seq = (states.get(projectId) ?? EMPTY).publishedSeq
  update(projectId, {
    busy: false,
    publishedSeq: result.ok ? seq + 1 : seq,
    outcome: result.ok ? { kind: 'undone' } : { kind: 'failed', code: result.code ?? '', message: result.message ?? '' }
  })
}

export async function discardOntologyDrafts(projectId: string): Promise<void> {
  update(projectId, { busy: true })
  const result = await call(projectId, 'drafts-discard')
  await refreshOntologyDrafts(projectId)
  const seq = (states.get(projectId) ?? EMPTY).publishedSeq
  update(projectId, {
    busy: false,
    publishedSeq: seq + 1,
    outcome: result.ok ? null : { kind: 'failed', code: result.code ?? '', message: result.message ?? '' }
  })
}

export function clearPublishOutcome(projectId: string): void {
  update(projectId, { outcome: null })
}

/** Staged drafts of a project. Several places show them, so they share one poll while any is on screen. */
export function useOntologyDrafts(projectId: string | null, visible = true): OntologyDraftsState {
  useEffect(() => {
    if (!projectId || !visible || typeof window === 'undefined' || !window.dyontop) {
      return
    }
    const tick = (): void => {
      if (document.visibilityState !== 'hidden' && !(states.get(projectId) ?? EMPTY).busy) {
        void refreshOntologyDrafts(projectId)
      }
    }
    const watcher = watchers.get(projectId)
    if (watcher) {
      watcher.count += 1
    } else {
      watchers.set(projectId, { count: 1, timer: window.setInterval(tick, POLL_MS) })
    }
    tick()
    return () => {
      const current = watchers.get(projectId)
      if (current && --current.count === 0) {
        window.clearInterval(current.timer)
        watchers.delete(projectId)
      }
    }
  }, [projectId, visible])

  return useSyncExternalStore(
    (listener) => {
      if (!projectId) {
        return () => {}
      }
      const set = listeners.get(projectId) ?? new Set()
      listeners.set(projectId, set)
      set.add(listener)
      return () => {
        set.delete(listener)
      }
    },
    () => (projectId ? (states.get(projectId) ?? EMPTY) : EMPTY)
  )
}
