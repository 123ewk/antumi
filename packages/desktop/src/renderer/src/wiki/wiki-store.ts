import { create } from 'zustand'
import {
  DEFAULT_WIKI_GLOBAL_SETTINGS,
  normalizeWikiRepoKey,
  type AgentKind,
  type RpcConnection,
  type WikiAutoMaintain,
  type WikiAutoThresholds,
  type WikiDensity,
  type WikiDraft,
  type WikiGlobalSettings,
  type WikiIndexResult,
  type WikiJobState,
  type WikiLintReport,
  type WikiModelChoice,
  type WikiPageId,
  type WikiProjectSettings,
  type WikiReadResult,
  type WikiStats,
  type WikiWritePolicy
} from '@antumi/protocol'
import { perform, showWikiPanel, useCore } from '../core-store'

type WikiStoreState = {
  settings: WikiGlobalSettings
  projects: WikiProjectSettings[]
  availableAgents: AgentKind[]
  loaded: boolean
  jobs: Record<string, WikiJobState>
  // Selected project inside the dock WikiPanel; null follows the active conversation/task project.
  pickedProjectPath: string | null
  // Global version bumped when global settings or all projects change.
  version: number
  // Per-repo counters so background updates in project B never reload project A's panel.
  repoVersions: Record<string, number>
  repoDraftsVersions: Record<string, number>
}

const rpcVersions = new WeakMap<RpcConnection, number>()
const syncInFlightByRpc = new WeakMap<RpcConnection, Promise<void>>()

export const useWikiStore = create<WikiStoreState>(() => ({
  settings: DEFAULT_WIKI_GLOBAL_SETTINGS,
  projects: [],
  availableAgents: [],
  loaded: false,
  jobs: {},
  pickedProjectPath: null,
  version: 0,
  repoVersions: {},
  repoDraftsVersions: {}
}))

export function useWikiSupported(): boolean {
  return useCore((s) => s.rpc?.features.includes('project-wiki') ?? false)
}

export function useWikiEnabled(): boolean {
  const supported = useWikiSupported()
  const enabled = useCore((s) => s.chatSettings?.wikiEnabled ?? false)
  return supported && enabled
}

export function findWikiProject(projects: readonly WikiProjectSettings[], projectPath: string | null | undefined): WikiProjectSettings | null {
  if (!projectPath) return null
  const key = normalizeWikiRepoKey(projectPath)
  return projects.find((item) => item.repoKey === key || normalizeWikiRepoKey(item.projectPath) === key) ?? null
}

export function resetWikiStore(): void {
  useWikiStore.setState({
    settings: DEFAULT_WIKI_GLOBAL_SETTINGS,
    projects: [],
    availableAgents: [],
    loaded: false,
    jobs: {},
    pickedProjectPath: null,
    version: 0,
    repoVersions: {},
    repoDraftsVersions: {}
  })
}

export async function syncWikiFromCore(rpc: RpcConnection, enabled: boolean, changedRepoKey?: string | null): Promise<void> {
  if (!rpc.features.includes('project-wiki')) return
  if (!enabled) {
    useWikiStore.setState({ projects: [], availableAgents: [], loaded: false, jobs: {}, pickedProjectPath: null })
    return
  }
  const existing = syncInFlightByRpc.get(rpc)
  if (existing && changedRepoKey !== undefined) {
    await existing
  }
  const expected = rpcVersions.get(rpc) ?? 0
  const task = (async () => {
    try {
      const [settings, projects, availableAgents] = await Promise.all([
        rpc.call('wiki.settings', {}),
        rpc.call('wiki.listProjects', {}),
        rpc.call('wiki.availableAgents', {}).catch((): AgentKind[] => [])
      ])
      if (useCore.getState().rpc !== rpc) return
      if ((rpcVersions.get(rpc) ?? 0) !== expected) return
      useWikiStore.setState((s) => ({
        settings,
        projects,
        availableAgents,
        loaded: true,
        ...(changedRepoKey === null || changedRepoKey === undefined
          ? { version: s.version + 1 }
          : { repoVersions: { ...s.repoVersions, [changedRepoKey]: (s.repoVersions[changedRepoKey] ?? 0) + 1 } })
      }))
    } catch {
      // Non-critical startup sync; settings or panel will retry on open.
    }
  })()
  syncInFlightByRpc.set(rpc, task)
  try {
    await task
  } finally {
    if (syncInFlightByRpc.get(rpc) === task) syncInFlightByRpc.delete(rpc)
  }
}

export function handleWikiChanged(rpc: RpcConnection, repoKey: string | null = null): void {
  rpcVersions.set(rpc, (rpcVersions.get(rpc) ?? 0) + 1)
  const enabled = useCore.getState().chatSettings?.wikiEnabled ?? false
  if (!enabled) return
  void syncWikiFromCore(rpc, true, repoKey)
}

export function handleWikiDraftsChanged(rpc: RpcConnection, repoKey: string): void {
  rpcVersions.set(rpc, (rpcVersions.get(rpc) ?? 0) + 1)
  useWikiStore.setState((s) => ({
    repoDraftsVersions: { ...s.repoDraftsVersions, [repoKey]: (s.repoDraftsVersions[repoKey] ?? 0) + 1 }
  }))
  const enabled = useCore.getState().chatSettings?.wikiEnabled ?? false
  if (enabled) void syncWikiFromCore(rpc, true, repoKey)
}

export function handleWikiJobChanged(state: WikiJobState): void {
  useWikiStore.setState((s) => ({
    jobs: { ...s.jobs, [state.repoKey]: state }
  }))
}

export function openProjectWikiPanel(projectPath: string | null): void {
  useWikiStore.setState({ pickedProjectPath: projectPath })
  showWikiPanel()
}

export function pickWikiProject(projectPath: string | null): void {
  useWikiStore.setState({ pickedProjectPath: projectPath })
}

export async function updateWikiGlobalSettings(
  patch: Omit<Partial<WikiGlobalSettings>, 'autoThresholds'> & { autoThresholds?: Partial<WikiAutoThresholds> }
): Promise<WikiGlobalSettings | null> {
  const next = await perform((rpc) => rpc.call('wiki.updateSettings', patch))
  if (next) useWikiStore.setState((s) => ({ settings: next, version: s.version + 1 }))
  return next ?? null
}

export async function setWikiProjectConfig(input: {
  projectPath: string
  enabled?: boolean
  model?: WikiModelChoice | null
  density?: WikiDensity | null
  writePolicy?: WikiWritePolicy | null
  autoMaintain?: WikiAutoMaintain | null
  clearError?: boolean
}): Promise<WikiProjectSettings | null> {
  const saved = await perform((rpc) => rpc.call('wiki.setProject', input))
  if (saved) {
    useWikiStore.setState((s) => {
      const rest = s.projects.filter((each) => each.repoKey !== saved.repoKey)
      return {
        projects: [saved, ...rest],
        loaded: true,
        repoVersions: { ...s.repoVersions, [saved.repoKey]: (s.repoVersions[saved.repoKey] ?? 0) + 1 }
      }
    })
  }
  return saved ?? null
}

export async function fetchWikiJobState(projectPath: string): Promise<WikiJobState | null> {
  const state = await perform((rpc) => rpc.call('wiki.jobState', { projectPath }))
  if (state) {
    useWikiStore.setState((s) => ({ jobs: { ...s.jobs, [state.repoKey]: state } }))
  }
  return state ?? null
}

export async function fetchWikiIndex(projectPath: string): Promise<WikiIndexResult | null> {
  return (await perform((rpc) => rpc.call('wiki.index', { projectPath }))) ?? null
}

export async function fetchWikiPage(projectPath: string, pageId: WikiPageId): Promise<WikiReadResult | null> {
  return (await perform((rpc) => rpc.call('wiki.readPage', { projectPath, pageId, includeIllustration: true, recordRead: false }))) ?? null
}

export async function saveWikiPageManual(params: {
  projectPath: string
  pageId: WikiPageId
  title: string
  summary: string
  sources: string[]
  density?: WikiDensity
  markdown: string
}): Promise<WikiReadResult | null> {
  return (await perform((rpc) => rpc.call('wiki.savePageManual', params))) ?? null
}

export async function fetchWikiDrafts(projectPath: string): Promise<WikiDraft[]> {
  return (await perform((rpc) => rpc.call('wiki.listDrafts', { projectPath, status: 'pending' }))) ?? []
}

export async function acceptWikiDraft(params: {
  draftId: string
  editedMarkdown?: string
  editedTitle?: string
  editedSummary?: string
}): Promise<WikiReadResult | null> {
  return (await perform((rpc) => rpc.call('wiki.acceptDraft', params))) ?? null
}

export async function rejectWikiDraft(draftId: string): Promise<boolean> {
  const res = await perform((rpc) => rpc.call('wiki.rejectDraft', { draftId }))
  return Boolean(res?.ok)
}

export async function refreshWikiProject(params: {
  projectPath: string
  pageId?: WikiPageId
  draftId?: string
  condense?: boolean
  currentMarkdown?: string
  moduleDir?: string
  files?: string[]
}): Promise<{ draftIds: string[]; updatedPageIds: WikiPageId[] } | null> {
  return (await perform((rpc) => rpc.call('wiki.refresh', params))) ?? null
}

export async function captureToWiki(params: {
  projectPath: string
  conversationId?: string
  discussionId?: string
  title?: string
}): Promise<{ draftId: string | null; targetPageId: WikiPageId } | null> {
  return (await perform((rpc) => rpc.call('wiki.captureConversation', params))) ?? null
}

export async function runWikiLint(projectPath: string): Promise<WikiLintReport | null> {
  return (await perform((rpc) => rpc.call('wiki.lint', { projectPath }))) ?? null
}

export async function fetchWikiStats(projectPath: string): Promise<WikiStats | null> {
  return (await perform((rpc) => rpc.call('wiki.stats', { projectPath }))) ?? null
}

export async function exportWikiProject(projectPath: string, destinationDir?: string) {
  return (await perform((rpc) => rpc.call('wiki.export', { projectPath, ...(destinationDir ? { destinationDir } : {}) }))) ?? null
}

export async function clearWikiProject(projectPath: string): Promise<boolean> {
  const res = await perform((rpc) => rpc.call('wiki.clearProject', { projectPath }))
  return Boolean(res?.ok)
}
