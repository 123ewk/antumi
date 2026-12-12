import type { PluginAccess, PluginAccessGrant, PluginAccessScope, PluginContribution, PluginContributionKind, PluginSkipped } from '@antumi/protocol'
import { getLocale, t, type MessageKey } from './i18n'

// Typed against the protocol's list, so a scope added there fails the build until it has wording.
const SCOPE_TEXT = {
  'tasks:read': 'PluginAccess.scopeTasksRead',
  'tasks:write': 'PluginAccess.scopeTasksWrite',
  'conversations:read': 'PluginAccess.scopeConversationsRead',
  'conversations:content': 'PluginAccess.scopeConversationsContent',
  'conversations:send': 'PluginAccess.scopeConversationsSend',
  'workspace:read': 'PluginAccess.scopeWorkspaceRead',
  'sources:read': 'PluginAccess.scopeSourcesRead',
  'agents:read': 'PluginAccess.scopeAgentsRead',
  'usage:read': 'PluginAccess.scopeUsageRead',
  'routines:run': 'PluginAccess.scopeRoutinesRun',
  'model:quick': 'PluginAccess.scopeModelQuick',
  'notify': 'PluginAccess.scopeNotify'
} as const satisfies Record<PluginAccessScope, MessageKey>

export function scopeText(scope: PluginAccessScope): string {
  return t(SCOPE_TEXT[scope])
}

export type AccessLine = { id: string; text: string; why?: string }
// antumi is enforced by core; declared is the plugin's own word, which Antumi does not hold it to.
export type AccessView = { antumi: AccessLine[]; declared: AccessLine[] }

function reason(grant: PluginAccessGrant): string | undefined {
  return (getLocale() === 'en' ? grant.translations?.en.why : undefined) ?? grant.why
}

export function accessView(access: PluginAccess): AccessView {
  return {
    antumi: access.antumi.map((grant) => {
      const why = reason(grant)
      return { id: grant.scope, text: scopeText(grant.scope), ...(why ? { why } : {}) }
    }),
    declared: [
      ...access.network.map((origin) => ({ id: `network:${origin}`, text: t('PluginAccess.site', { origin }) })),
      ...(access.networkFromSettings ? [{ id: 'network-settings', text: t('PluginAccess.siteFromSettings') }] : []),
      ...access.files.map((file) => ({ id: `file:${file.mode}:${file.path}`, text: t(file.mode === 'write' ? 'PluginAccess.fileWrite' : 'PluginAccess.fileRead', { path: file.path }) })),
      ...access.processes.map((name) => ({ id: `process:${name}`, text: t('PluginAccess.process', { name }) }))
    ]
  }
}

// One line for a collapsed row. No list at all is not the same as an empty one: a plugin that never
// declared one may reach anything.
export function accessSummary(access: PluginAccess | undefined): string {
  if (!access) return t('PluginAccess.missing')
  const antumi = access.antumi.length === 0 ? t('PluginAccess.antumiNone') : t('PluginAccess.antumiCount', { count: access.antumi.length })
  const parts = [
    access.network.length > 0 ? t('PluginAccess.siteCount', { count: access.network.length }) : '',
    access.networkFromSettings ? t('PluginAccess.siteFromSettingsShort') : '',
    access.files.length > 0 ? t('PluginAccess.fileCount', { count: access.files.length }) : '',
    access.processes.length > 0 ? t('PluginAccess.processCount', { count: access.processes.length }) : ''
  ].filter(Boolean)
  return `${antumi} · ${parts.length === 0 ? t('PluginAccess.declaredNone') : t('PluginAccess.declaredSome', { parts: parts.join(t('PluginAccess.listSeparator')) })}`
}

const KIND_TEXT = {
  skill: 'PluginAccess.kindSkill',
  chatCommand: 'PluginAccess.kindChatCommand',
  mcpServer: 'PluginAccess.kindMcpServer',
  pet: 'PluginAccess.kindPet'
} as const satisfies Record<PluginContributionKind, MessageKey>

export type ContributionRow = { id: string; kind: string; name: string; skipped?: string }

// A skill or a pet is declared by its package path, which is not what a person calls it. A skill's
// name is its folder's; `known` supplies a pet's own name when the library has it.
export function contributionRows(contributions: readonly PluginContribution[], skipped: readonly PluginSkipped[] = [], known?: (item: PluginContribution) => string | undefined): ContributionRow[] {
  return contributions.map((item) => {
    const why = skipped.find((entry) => entry.kind === item.kind && entry.name === item.name)?.reason
    const name = item.kind === 'skill' || item.kind === 'pet' ? known?.(item) ?? item.name.split('/').filter(Boolean).pop() ?? item.name : item.name
    return { id: `${item.kind}:${item.name}`, kind: t(KIND_TEXT[item.kind]), name, ...(why !== undefined ? { skipped: why } : {}) }
  })
}
