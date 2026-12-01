import { useState } from 'react'
import type { AutoInvestigationRun, SourceRunStop } from '@antumi/protocol'
import { perform } from '../core-store'
import { t } from '../i18n'
import { sourceRunStopText } from '../source-run-stop'

// A run core stopped because its issue changed: why, and the one way on that keeps it automatic.
export function SourceRunStopNotice({ runId, stop, message, onContinued }: { runId: string; stop: SourceRunStop; message: string | null; onContinued?: (run: AutoInvestigationRun) => void }) {
  const [busy, setBusy] = useState(false)
  const proceed = async () => {
    if (busy) return
    setBusy(true)
    try {
      const run = await perform((rpc) => rpc.call('sources.continueAutoInvestigation', { id: runId }))
      if (run) onContinued?.(run)
    } finally { setBusy(false) }
  }
  return <div className="source-run-stop" role="status">
    <span>{sourceRunStopText(stop, message)}</span>
    {busy ? <span className="muted">{t('SourceRunStop.continuing')}</span>
      : <button type="button" className="button" data-tooltip={t('SourceRunStop.continueHint')} onClick={() => void proceed()}>{t('SourceRunStop.continue')}</button>}
  </div>
}
