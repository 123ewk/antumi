import { isPinnedPluginEntry } from '@antumi/protocol'
import { t } from '../i18n'
import { statusText, type MarketRow } from '../plugin-market-view'
import { PluginAccessList } from './PluginAccessList'
import { PluginIconMark } from './PluginIconMark'
import { PluginRepositoryLink } from './PluginRepositoryLink'

// One market entry in full: what is known of it before anything is downloaded. No README is
// fetched; the access list is the one the index pins, and an unscanned entry has none.
export function PluginMarketDetail({ row, busy, installing, status, onInstall }: {
  row: MarketRow
  busy: boolean
  installing: boolean
  status: string | null
  onInstall: () => void
}) {
  const { entry } = row
  return <div className="plugin-market-detail">
    <div className="plugin-market-detail-head">
      <div className="plugin-market-detail-who">
        <span className="plugin-mark"><PluginIconMark icon={row.icon} /></span>
        <div>
        <h3 className="plugin-market-detail-name">{row.name}</h3>
        <p className="plugin-market-detail-meta">{t('PluginMarket.by', { author: row.author })} · {t('PluginMarket.repository')} <PluginRepositoryLink repository={entry.repository} /></p>
        </div>
      </div>
      <div className="plugin-market-detail-action">
        <button type="button" className="button primary" disabled={busy || row.installed} onClick={onInstall}>
          {row.installed ? t('PluginSettings.installed') : installing ? t('PluginSettings.processing') : t('PluginSettings.installPlugin')}
        </button>
      </div>
    </div>
    {status && <p className="settings-status" role="status" data-ok>{status}</p>}
    <p className="plugin-market-detail-description">{row.description}</p>
    <div className="plugin-card-marks">
      <span className="plugin-tag" data-scanned={row.status.kind === 'scanned' ? '' : undefined}>{statusText(row.status)}</span>
      {row.code !== null && <span className="plugin-tag">{row.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode')}</span>}
      {row.status.kind === 'scanned' && <span className="plugin-card-scan">{t('PluginMarket.scannedOn', { date: row.status.at })}</span>}
    </div>
    {row.kinds.length > 0 && <p className="plugin-market-detail-meta">{t('PluginMarket.contributes', { kinds: row.kinds.join(t('PluginAccess.listSeparator')) })}</p>}
    <section className="plugin-market-detail-access">
      <h4>{t('PluginMarket.accessHeading')}</h4>
      {isPinnedPluginEntry(entry) ? <PluginAccessList access={entry.access} /> : <p className="plugin-access-empty">{t('PluginMarket.noAccessList')}</p>}
    </section>
  </div>
}
