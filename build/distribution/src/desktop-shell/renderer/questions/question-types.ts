export type AnswerCell = { value?: string; kind?: string } | null

export type Answer = {
  /** Only for yes/no questions. */
  value?: boolean
  columns?: string[]
  rows?: AnswerCell[][]
  rowCount?: number
}

type Term = { iri: string; label: string; modeled: boolean }
type FunctionUse = { id: string; label: string; description: string; computes?: Term }

/** What a query has to do with the rest of the project. */
export type QueryUses = {
  classes: Term[]
  properties: Term[]
  sources: { id: string; label: string; category: string; tables: string[] }[]
  functions: FunctionUse[]
  actions: { iri: string; label: string; version: string; functions: FunctionUse[] }[]
  /** Classes and properties the query asks for that have no data. */
  missing: Term[]
}

export type SavedQuestion = { id: string; question: string; query: string }

export type QuestionResult = SavedQuestion & {
  status: 'same' | 'changed' | 'failed'
  answer: Answer
  now?: Answer
  gone?: AnswerCell[][]
  goneCount?: number
  added?: AnswerCell[][]
  addedCount?: number
  message?: string
  uses?: QueryUses
}

export type QuestionReport = { ok: boolean; message?: string; questions?: QuestionResult[]; same?: number; changed?: number; failed?: number }
