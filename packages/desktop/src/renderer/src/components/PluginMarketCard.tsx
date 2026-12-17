import { t } from '../i18n'
import { statusText, type MarketRow } from '../plugin-market-view'
import { PluginIconMark } from './PluginIconMark'

// One entry as the grid shows it. Everything on it is a fact about the entry; nothing ranks it.
export function PluginMarketCard({ row, onOpen }: { row: MarketRow; onOpen: () => void }) {
  return <button type="button" className="plugin-card" onClick={onOpen}>
    <span className="plugin-mark"><PluginIconMark icon={row.icon} /></span>
    <span className="plugin-card-body">
    <span className="plugin-card-head">
      <span className="plugin-card-name">{row.name}</span>
      {row.installed && <span className="plugin-tag plugin-card-installed">{t('PluginSettings.installed')}</span>}
    </span>
    <span className="plugin-card-author">{t('PluginMarket.by', { author: row.author })}</span>
    <span className="plugin-card-marks">
      <span className="plugin-tag" data-scanned={row.status.kind === 'scanned' ? '' : undefined}>{statusText(row.status)}</span>
      {row.code !== null && <span className="plugin-tag">{row.code ? t('PluginAccess.hasCode') : t('PluginAccess.noCode')}</span>}
      {row.kinds.map((kind) => <span className="plugin-tag" key={kind}>{kind}</span>)}
    </span>
    <span className="plugin-card-description">{row.description}</span>
    {row.status.kind === 'scanned' && <span className="plugin-card-scan">{t('PluginMarket.scannedOn', { date: row.status.at })}</span>}
    </span>
  </button>
}
