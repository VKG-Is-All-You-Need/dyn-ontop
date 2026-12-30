import { useCallback } from 'react'

export type BilingualText = (en: string, zh: string) => string

/** Stable while the language is unchanged, so a loader that reports errors with it does not run again on every render. */
export function useBilingualText(chinese: boolean): BilingualText {
  return useCallback((en: string, zh: string): string => (chinese ? zh : en), [chinese])
}
