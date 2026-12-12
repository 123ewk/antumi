import { isPinnedPluginEntry, type PluginInfo, type PluginMarketEntry } from '@antumi/protocol'
import { getLocale, t } from './i18n'

// Kinds as the index spells them (the manifest's contributes keys). One this version does not know
// is left out of the list rather than shown as a raw key.
const KIND_TEXT: Record<string, () => string> = {
  sources: () => t('PluginMarket.kindSources'),
  pages: () => t('PluginMarket.kindPages'),
  skills: () => t('PluginMarket.kindSkills'),
  chatCommands: () => t('PluginMarket.kindChatCommands'),
  mcpServers: () => t('PluginMarket.kindMcpServers'),
  pets: () => t('PluginMarket.kindPets')
}

export function contributesLabels(kinds: readonly string[]): string[] {
  return kinds.flatMap((kind) => {
    const label = Object.hasOwn(KIND_TEXT, kind) ? KIND_TEXT[kind] : undefined
    return label ? [label()] : []
  })
}

// Scanned means this exact version was scanned on that day; an unpinned entry never was.
export type MarketStatus = { kind: 'scanned'; version: string; at: string } | { kind: 'unscanned' }

export function marketStatus(entry: PluginMarketEntry): MarketStatus {
  return isPinnedPluginEntry(entry) ? { kind: 'scanned', version: entry.version, at: entry.scanned.at } : { kind: 'unscanned' }
}

export function statusText(status: MarketStatus): string {
  return status.kind === 'scanned' ? t('PluginMarket.scanned', { version: status.version }) : t('PluginMarket.unscanned')
}

export type MarketRow = {
  id: string
  name: string
  author: string
  description: string
  kinds: string[]
  status: MarketStatus
  installed: boolean
  entry: PluginMarketEntry
}

const entryAuthor = (entry: PluginMarketEntry): string => isPinnedPluginEntry(entry) ? entry.author : entry.repository.split('/')[0] ?? entry.repository

// Sorted by name and nothing else: the market does not rank. A query matches name, description
// (in the interface language) and author.
export function marketRows(entries: readonly PluginMarketEntry[], installedIds: ReadonlySet<string>, query = ''): MarketRow[] {
  const en = getLocale() === 'en'
  const needle = query.trim().toLocaleLowerCase()
  return entries
    .map((entry): MarketRow => ({
      id: entry.id, name: entry.name, author: entryAuthor(entry), description: en ? entry.descriptionEn : entry.description,
      kinds: isPinnedPluginEntry(entry) ? contributesLabels(entry.contributes) : [], status: marketStatus(entry), installed: installedIds.has(entry.id), entry
    }))
    .filter((row) => !needle || [row.name, row.description, row.author].some((text) => text.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => a.name.localeCompare(b.name, getLocale()) || a.id.localeCompare(b.id))
}

// Searching only helps once the list is longer than a glance.
export const MARKET_SEARCH_FROM = 6
export const showMarketSearch = (count: number): boolean => count > MARKET_SEARCH_FROM

// An installed plugin's mark: scanned when it runs the market's scanned release, else unscanned,
// whatever it holds, as the install dialog said. One loaded from its author's directory is the
// author's own and is marked as in development instead.
export function installedStatus(plugin: Pick<PluginInfo, 'scanned' | 'dev'>): MarketStatus | null {
  if (plugin.scanned) return { kind: 'scanned', version: plugin.scanned.version, at: plugin.scanned.at }
  return plugin.dev ? null : { kind: 'unscanned' }
}

export function flagReason(plugin: Pick<PluginInfo, 'flagged'>): string | null {
  if (!plugin.flagged) return null
  return getLocale() === 'en' ? plugin.flagged.reasonEn : plugin.flagged.reason
}
