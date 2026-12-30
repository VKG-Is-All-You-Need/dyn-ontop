import { useEffect, useState } from 'react'
import { useBilingualText } from './use-bilingual-text'
import type { Request } from '../OntologyWorkspace'

/** Whether results of an agent are used right away or wait for the user, for the whole project. */
export function ReviewModeSwitch({
  request,
  chinese,
  onChanged
}: {
  request: Request
  chinese: boolean
  onChanged?: () => void
}): React.JSX.Element | null {
  const t = useBilingualText(chinese)
  const [confirmEach, setConfirmEach] = useState<boolean | null>(null)

  useEffect(() => {
    let current = true
    void (request('review-mode') as unknown as Promise<{ ok: boolean; confirmEach?: boolean }>).then((result) => {
      if (current && result.ok) setConfirmEach(Boolean(result.confirmEach))
    })
    return () => {
      current = false
    }
  }, [request])

  if (confirmEach === null) return null

  async function change(next: boolean): Promise<void> {
    const result = (await request('review-mode', { confirmEach: next })) as unknown as { ok: boolean; confirmEach?: boolean }
    if (!result.ok) return
    setConfirmEach(Boolean(result.confirmEach))
    onChanged?.()
  }

  return (
    <p className="text-xs text-muted-foreground">
      {confirmEach
        ? t('Results of agents wait for you to confirm them. ', '智能体的结果要你确认后才用。')
        : t('Results of agents are used right away. ', '智能体的结果默认通过。')}
      <button type="button" data-review-mode={confirmEach ? 'confirm' : 'automatic'} className="underline underline-offset-2 hover:text-foreground" onClick={() => void change(!confirmEach)}>
        {confirmEach ? t('Use them right away', '改为默认通过') : t('Let me confirm first', '改为先让我确认')}
      </button>
    </p>
  )
}
