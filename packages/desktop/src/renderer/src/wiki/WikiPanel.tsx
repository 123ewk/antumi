import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ensureWikiFileCodeSpans, normalizeWikiRepoKey, wikiTargetCharsFor, type WikiAutoMaintain, type WikiCategory, type WikiDensity, type WikiDraft, type WikiIndexEntry, type WikiIndexResult, type WikiLastError, type WikiLintReport, type WikiPageId, type WikiReadResult, type WikiStats, type WikiWritePolicy } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { setWikiMaximized, showError, toggleWikiPanel, useCore, useWikiContextRoots } from '../core-store'
import { canPickFolder, canRevealFile, pickFolder, revealFile } from '../desktop-bridge'
import { t } from '../i18n'
import { ChatMarkdown, ChatRoots } from '../components/ChatMarkdown'
import { ChatPicker, type PickerOption } from '../components/ChatPicker'
import { projectName } from '../components/ProjectPicker'
import { Segmented, Toggle } from '../components/SettingsControls'
import { BookIcon, CloseIcon, FolderIcon, MaximizeIcon, PencilIcon, RefreshIcon, RestoreIcon } from '../components/icons'
import { WikiModelPicker } from './WikiModelPicker'
import {
  acceptWikiDraft,
  captureToWiki,
  clearWikiProject,
  exportWikiProject,
  fetchWikiDrafts,
  fetchWikiIndex,
  fetchWikiJobState,
  fetchWikiPage,
  fetchWikiStats,
  findWikiProject,
  pickWikiProject,
  refreshWikiProject,
  rejectWikiDraft,
  runWikiLint,
  saveWikiPageManual,
  setWikiProjectConfig,
  useWikiStore
} from './wiki-store'
import './wiki.css'

type WikiTab = 'docs' | 'drafts' | 'stats' | 'settings'
const FOLLOW = '__follow__'
const INDEX_VIEW = '__index__' as const

function statusLabel(status: WikiIndexEntry['status']): string {
  if (status === 'fresh') return t('ProjectWiki.statusFresh')
  if (status === 'stale') return t('ProjectWiki.statusStale')
  if (status === 'archived') return t('ProjectWiki.statusArchived')
  return t('ProjectWiki.statusEmpty')
}

function joinRepoPath(projectPath: string, rel: string): string {
  const sep = projectPath.includes('\\') ? '\\' : '/'
  return `${projectPath.replace(/[\\/]+$/, '')}${sep}${rel.replace(/\//g, sep)}`
}

function readTimeLabel(at: number): string {
  return new Date(at).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function WikiPanel() {
  const maximized = useCore((s) => s.wikiMaximized)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const selectedDiscussionId = useCore((s) => s.selectedDiscussionId)
  const contextRoots = useWikiContextRoots()
  const settings = useWikiStore((s) => s.settings)
  const projects = useWikiStore((s) => s.projects)
  const pickedProjectPath = useWikiStore((s) => s.pickedProjectPath)
  const globalVersion = useWikiStore((s) => s.version)
  const jobs = useWikiStore((s) => s.jobs)

  const enabledProjects = useMemo(() => projects.filter((each) => each.enabled), [projects])
  const contextPrimary = contextRoots[0] ?? null
  const activeProject = useMemo(() => {
    if (pickedProjectPath) return findWikiProject(projects, pickedProjectPath)
    for (const root of contextRoots) {
      const match = findWikiProject(enabledProjects, root)
      if (match) return match
    }
    return enabledProjects[0] ?? null
  }, [contextRoots, enabledProjects, pickedProjectPath, projects])

  const activeRepoKey = activeProject?.repoKey ?? null
  const repoVersion = useWikiStore((s) => (activeRepoKey ? (s.repoVersions[activeRepoKey] ?? 0) : 0))
  const draftsVersion = useWikiStore((s) => (activeRepoKey ? (s.repoDraftsVersions[activeRepoKey] ?? 0) : 0))
  const version = globalVersion + repoVersion

  const activeProjectPath = activeProject?.projectPath ?? pickedProjectPath ?? contextPrimary
  const activeRepoKeyRef = useRef<string | null>(activeRepoKey)
  activeRepoKeyRef.current = activeRepoKey
  const indexReqRef = useRef(0)
  const activeJob = activeProject ? jobs[activeProject.repoKey] ?? null : null
  const displayError: WikiLastError | null = useMemo(() => {
    if (activeJob?.running) return null
    if (activeJob?.lastErrorDetail) return activeJob.lastErrorDetail
    if (activeJob?.lastError) {
      return { category: 'model-failed', message: activeJob.lastError, action: activeJob.action, at: Date.now() }
    }
    return activeProject?.lastError ?? null
  }, [activeJob, activeProject])
  const errorSuggestsModelSwitch = displayError !== null && (
    displayError.category === 'model-unsupported' ||
    displayError.category === 'tool-blocked' ||
    displayError.category === 'timeout' ||
    displayError.category === 'invalid-output' ||
    displayError.category === 'model-failed'
  )

  const [tab, setTab] = useState<WikiTab>('docs')
  const [indexData, setIndexData] = useState<WikiIndexResult | null>(null)
  const [selectedPageId, setSelectedPageId] = useState<WikiPageId | typeof INDEX_VIEW | null>(INDEX_VIEW)
  const [pageData, setPageData] = useState<WikiReadResult | null>(null)
  const [drafts, setDrafts] = useState<WikiDraft[]>([])
  const [stats, setStats] = useState<WikiStats | null>(null)
  const [lintReport, setLintReport] = useState<WikiLintReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  // Inline manual edit state
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState('')
  const [editSummary, setEditSummary] = useState('')
  const [editMarkdown, setEditMarkdown] = useState('')
  const [sourcesExpanded, setSourcesExpanded] = useState(false)

  // Draft editing map keyed by draft.id
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({})
  const [optimizingDraftId, setOptimizingDraftId] = useState<string | null>(null)

  const loadIndex = useCallback(async () => {
    const reqId = ++indexReqRef.current
    const targetRepoKey = activeProject?.repoKey ?? null
    if (!activeProject?.enabled) {
      setIndexData(null)
      setPageData(null)
      return
    }
    const found = await fetchWikiIndex(activeProject.projectPath)
    if (reqId !== indexReqRef.current || activeRepoKeyRef.current !== targetRepoKey) return
    setIndexData(found)
    if (found && found.entries.length > 0) {
      setSelectedPageId((prev) => {
        if (prev === INDEX_VIEW) return INDEX_VIEW
        if (prev && found.entries.some((e) => e.pageId === prev)) return prev
        return INDEX_VIEW
      })
    } else {
      setSelectedPageId(INDEX_VIEW)
      setPageData(null)
    }
  }, [activeProject])

  useEffect(() => {
    setEditing(false)
    setNotice(null)
    setLintReport(null)
    setSelectedPageId(INDEX_VIEW)
    setPageData(null)
    setIndexData(null)
    setDrafts([])
    setStats(null)
    setSourcesExpanded(false)
    if (activeProject?.enabled) {
      void fetchWikiJobState(activeProject.projectPath)
    }
  }, [activeProject?.repoKey, activeProject?.enabled, activeProject?.projectPath])

  useEffect(() => {
    void loadIndex()
  }, [loadIndex, version])

  useEffect(() => {
    if (!activeProject?.enabled || !selectedPageId || selectedPageId === INDEX_VIEW) { setPageData(null); return }
    // Wait until indexData belongs to the current project and actually contains selectedPageId.
    if (!indexData || indexData.repoKey !== activeProject.repoKey || !indexData.entries.some((e) => e.pageId === selectedPageId)) {
      return
    }
    let current = true
    void fetchWikiPage(activeProject.projectPath, selectedPageId).then((res) => {
      if (current) setPageData(res)
    })
    return () => { current = false }
  }, [activeProject, indexData, selectedPageId, version])

  useEffect(() => {
    if (!activeProject?.enabled) { setDrafts([]); return }
    let current = true
    void fetchWikiDrafts(activeProject.projectPath).then((list) => {
      if (current) setDrafts(list)
    })
    return () => { current = false }
  }, [activeProject, draftsVersion, version])

  useEffect(() => {
    if (!activeProject?.enabled || tab !== 'stats') return
    let current = true
    void fetchWikiStats(activeProject.projectPath).then((res) => {
      if (current) setStats(res)
    })
    return () => { current = false }
  }, [activeProject, tab, version])

  const projectOptions = useMemo<PickerOption[]>(() => {
    const list: PickerOption[] = []
    const contextMatch = contextPrimary ? findWikiProject(enabledProjects, contextPrimary) : null
    if (contextPrimary && contextMatch) {
      list.push({ value: FOLLOW, label: projectName(contextMatch.projectPath), description: t('FilesPanel.followsWhatYouLookAt'), icon: <FolderIcon /> })
    }
    const contextKey = contextMatch?.repoKey ?? (contextPrimary ? normalizeWikiRepoKey(contextPrimary) : null)
    for (const p of enabledProjects) {
      if (contextKey && p.repoKey === contextKey) continue
      list.push({ value: p.projectPath, label: projectName(p.projectPath), description: p.projectPath, icon: <FolderIcon /> })
    }
    return list
  }, [contextPrimary, enabledProjects])

  const pickerValue = pickedProjectPath === null && contextPrimary && findWikiProject(enabledProjects, contextPrimary)
    ? FOLLOW
    : activeProject?.projectPath ?? null

  const groupedPages = useMemo(() => {
    const groups: Record<WikiCategory, WikiIndexEntry[]> = { modules: [], flows: [], decisions: [] }
    for (const entry of indexData?.entries ?? []) groups[entry.category].push(entry)
    return groups
  }, [indexData])

  const startEdit = () => {
    if (!pageData) return
    setEditTitle(pageData.page.title)
    setEditSummary(pageData.page.summary)
    setEditMarkdown(pageData.markdown)
    setEditing(true)
  }

  const saveEdit = async () => {
    if (!activeProject || !pageData) return
    setBusy(true)
    try {
      const saved = await saveWikiPageManual({
        projectPath: activeProject.projectPath,
        pageId: pageData.page.pageId,
        title: editTitle.trim() || pageData.page.title,
        summary: editSummary.trim() || pageData.page.summary,
        sources: pageData.page.sources,
        density: pageData.page.density,
        markdown: editMarkdown
      })
      if (saved) {
        setPageData(saved)
        setEditing(false)
        setNotice(t('ProjectWiki.savedNotice'))
      }
    } finally {
      setBusy(false)
    }
  }

  const triggerRefresh = async (opts?: { pageId?: WikiPageId; condense?: boolean; moduleDir?: string; files?: string[] }) => {
    if (!activeProject) return
    setBusy(true)
    setNotice(null)
    try {
      const res = await refreshWikiProject({ projectPath: activeProject.projectPath, ...opts })
      if (!res) return
      if (res.draftIds.length > 0) {
        setNotice(t('ProjectWiki.draftsCreatedNotice', { count: res.draftIds.length }))
        setTab('drafts')
      } else if (res.updatedPageIds.length > 0) {
        setNotice(t('ProjectWiki.pagesUpdatedNotice', { count: res.updatedPageIds.length }))
        await loadIndex()
      } else {
        setNotice(t('ProjectWiki.nothingStaleNotice'))
      }
    } finally {
      setBusy(false)
    }
  }

  const optimizeDraft = async (draft: WikiDraft, currentMarkdown: string) => {
    if (!activeProject || busy || activeJob?.running) return
    const targetRepoKey = activeProject.repoKey
    const targetProjectPath = activeProject.projectPath
    setBusy(true)
    setOptimizingDraftId(draft.id)
    setNotice(null)
    try {
      const res = await refreshWikiProject({
        projectPath: targetProjectPath,
        draftId: draft.id,
        condense: true,
        currentMarkdown
      })
      if (res && res.draftIds.length > 0 && activeRepoKeyRef.current === targetRepoKey) {
        // Reload drafts BEFORE clearing local edit overrides so the textarea never flashes old text.
        const fresh = await fetchWikiDrafts(targetProjectPath)
        if (activeRepoKeyRef.current === targetRepoKey) {
          setDrafts(fresh)
          setDraftEdits((prev) => {
            const next = { ...prev }
            delete next[draft.id]
            return next
          })
          setNotice(t('ProjectWiki.draftOptimizedNotice'))
        }
      }
    } finally {
      setOptimizingDraftId(null)
      setBusy(false)
    }
  }

  const triggerCapture = async () => {
    if (!activeProject) return
    if (!selectedDiscussionId && !selectedConversationId) {
      showError(t('ProjectWiki.noActiveChatToCapture'))
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const res = await captureToWiki({
        projectPath: activeProject.projectPath,
        ...(selectedDiscussionId ? { discussionId: selectedDiscussionId } : selectedConversationId ? { conversationId: selectedConversationId } : {})
      })
      if (res?.draftId) {
        setNotice(t('ProjectWiki.capturedToDraftNotice', { pageId: res.targetPageId }))
        setTab('drafts')
      }
    } finally {
      setBusy(false)
    }
  }

  const triggerLint = async () => {
    if (!activeProject) return
    const targetRepoKey = activeProject.repoKey
    setBusy(true)
    try {
      const report = await runWikiLint(activeProject.projectPath)
      if (report && activeRepoKeyRef.current === targetRepoKey) {
        setLintReport(report)
        await loadIndex()
      }
    } finally {
      setBusy(false)
    }
  }

  const triggerExport = async () => {
    if (!activeProject) return
    setBusy(true)
    try {
      const dest = canPickFolder() ? await pickFolder(activeProject.projectPath, t('ProjectWiki.chooseExportFolder')) : null
      if (canPickFolder() && !dest) return
      const res = await exportWikiProject(activeProject.projectPath, dest ?? undefined)
      if (res) {
        setNotice(res.exportedTo
          ? t('ProjectWiki.exportedToNotice', { count: res.files.length, path: res.exportedTo })
          : t('ProjectWiki.exportedBundleNotice', { count: res.files.length }))
      }
    } finally {
      setBusy(false)
    }
  }

  const revealSource = async (rel: string) => {
    if (!activeProject || !canRevealFile()) return
    const full = joinRepoPath(activeProject.projectPath, rel)
    const ok = await revealFile([full])
    if (!ok) showError(t('ChatMarkdown.fileNotFound', { value1: rel }))
  }

  const openStorageDir = async () => {
    if (!indexData?.storageDir || !canRevealFile()) return
    await revealFile([indexData.storageDir])
  }

  const clearProject = async () => {
    if (!activeProject) return
    const ok = await askConfirm({
      message: t('ProjectWiki.clearProjectConfirm', { name: projectName(activeProject.projectPath) }),
      confirm: t('ProjectWiki.clearProject'),
      danger: true
    })
    if (!ok) return
    await clearWikiProject(activeProject.projectPath)
    setIndexData(null)
    setPageData(null)
    setDrafts([])
    setStats(null)
  }

  const densityOptions: readonly { value: 'inherit' | WikiDensity; label: string }[] = [
    { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
    { value: 'compact', label: t('ProjectWiki.densityCompact') },
    { value: 'illustrated', label: t('ProjectWiki.densityIllustrated') }
  ]
  const writePolicyOptions: readonly { value: 'inherit' | WikiWritePolicy; label: string }[] = [
    { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
    { value: 'draft', label: t('ProjectWiki.writePolicyDraft') },
    { value: 'auto-fact', label: t('ProjectWiki.writePolicyAutoFact') }
  ]
  const autoMaintainOptions: readonly { value: 'inherit' | WikiAutoMaintain; label: string }[] = [
    { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
    { value: 'off', label: t('ProjectWiki.autoMaintainOff') },
    { value: 'on-edit', label: t('ProjectWiki.autoMaintainOnEdit') },
    { value: 'on-activity', label: t('ProjectWiki.autoMaintainOnActivity') }
  ]

  return (
    <aside className="side-panel wiki-panel" aria-label={t('ProjectWiki.panelTitle')} data-maximized={maximized || undefined}>
      <header className="terminal-panel-header files-panel-header">
        <div className="files-panel-where">
          {projectOptions.length > 0 ? (
            <ChatPicker
              label={t('ProjectWiki.pickProject')}
              placement="below"
              value={pickerValue}
              placeholder={activeProjectPath ? projectName(activeProjectPath) : t('ProjectWiki.panelTitle')}
              options={projectOptions}
              onChange={(picked) => pickWikiProject(picked === FOLLOW ? null : picked)}
            />
          ) : (
            <span className="files-panel-name">{activeProjectPath ? projectName(activeProjectPath) : t('ProjectWiki.panelTitle')}</span>
          )}
          {indexData?.headCommit && (
            <span className="files-panel-branch mono" title={indexData.headCommit}>
              {indexData.headCommit.slice(0, 7)}
            </span>
          )}
        </div>
        {activeProject?.enabled && (
          <button
            type="button"
            className="tool-button"
            disabled={busy || activeJob?.running}
            aria-label={t('ProjectWiki.refreshStale')}
            data-tooltip={t('ProjectWiki.refreshStaleTooltip')}
            onClick={() => void triggerRefresh()}
          >
            <RefreshIcon />
          </button>
        )}
        <button
          type="button"
          className="tool-button"
          aria-label={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
          data-tooltip={maximized ? t('BrowserSidePanel.restore') : t('BrowserSidePanel.maximize')}
          onClick={() => setWikiMaximized(!maximized)}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </button>
        <button
          type="button"
          className="tool-button"
          aria-label={t('ProjectWiki.hidePanel')}
          data-tooltip={t('ProjectWiki.hidePanel')}
          onClick={toggleWikiPanel}
        >
          <CloseIcon />
        </button>
      </header>

      {!activeProject?.enabled ? (
        <div className="wiki-empty-state">
          <p>{activeProjectPath ? t('ProjectWiki.projectNotEnabledYet', { name: projectName(activeProjectPath) }) : t('ProjectWiki.noEnabledProject')}</p>
          {activeProjectPath && (
            <button
              type="button"
              className="wiki-btn-primary"
              onClick={() => void setWikiProjectConfig({ projectPath: activeProjectPath, enabled: true })}
            >
              {t('ProjectWiki.enableForThisProject')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="wiki-panel-tabs" role="tablist" aria-label={t('ProjectWiki.panelTitle')}>
            <button type="button" role="tab" className="wiki-tab-btn" aria-selected={tab === 'docs'} onClick={() => setTab('docs')}>
              {t('ProjectWiki.tabDocs')}
              <span className="count">{indexData?.entries.length ?? 0}</span>
            </button>
            <button type="button" role="tab" className="wiki-tab-btn" aria-selected={tab === 'drafts'} onClick={() => setTab('drafts')}>
              {t('ProjectWiki.tabDrafts')}
              {drafts.length > 0 && <span className="count">{drafts.length}</span>}
            </button>
            <button type="button" role="tab" className="wiki-tab-btn" aria-selected={tab === 'stats'} onClick={() => setTab('stats')}>
              {t('ProjectWiki.tabStats')}
            </button>
            <button type="button" role="tab" className="wiki-tab-btn" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
              {t('ProjectWiki.tabSettings')}
            </button>
          </div>

          {(activeJob?.running || displayError) && (
            <div className="wiki-panel-job-bar" data-error={Boolean(displayError) || undefined} role="status">
              {activeJob?.running ? (
                <span>{t('ProjectWiki.jobRunning', { action: activeJob.action ?? '' })}</span>
              ) : displayError ? (
                <>
                  <div className="wiki-job-error-body">
                    <span className="wiki-job-error-text">{displayError.message}</span>
                    <span className="wiki-job-error-meta">
                      {t('ProjectWiki.lastErrorMeta', {
                        action: displayError.action ?? 'auto',
                        time: new Date(displayError.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
                      })}
                    </span>
                  </div>
                  <div className="wiki-job-error-actions">
                    {errorSuggestsModelSwitch && tab !== 'settings' && (
                      <button type="button" className="wiki-btn-subtle" onClick={() => setTab('settings')}>
                        {t('ProjectWiki.switchSummaryModel')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="wiki-btn-subtle"
                      onClick={() => void setWikiProjectConfig({ projectPath: activeProject.projectPath, clearError: true })}
                    >
                      {t('ProjectWiki.dismissError')}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          )}
          {notice && (
            <div className="wiki-panel-job-bar" role="status">
              <span>{notice}</span>
            </div>
          )}

          <div className="wiki-panel-body">
            {tab === 'docs' && (
              <div className="wiki-docs-layout">
                <nav className="wiki-catalog" aria-label={t('ProjectWiki.catalogLabel')}>
                  <button
                    type="button"
                    className="wiki-catalog-item wiki-catalog-overview"
                    data-active={selectedPageId === INDEX_VIEW || undefined}
                    onClick={() => { setEditing(false); setSourcesExpanded(false); setSelectedPageId(INDEX_VIEW) }}
                  >
                    <BookIcon />
                    <span className="wiki-catalog-item-title">{t('ProjectWiki.indexViewTitle')}</span>
                  </button>
                  {(['modules', 'flows', 'decisions'] as const).map((cat) => {
                    const list = groupedPages[cat]
                    if (list.length === 0) return null
                    const label = cat === 'modules' ? t('ProjectWiki.catModules') : cat === 'flows' ? t('ProjectWiki.catFlows') : t('ProjectWiki.catDecisions')
                    return (
                      <div key={cat}>
                        <div className="wiki-catalog-group-title">{label}</div>
                        {list.map((entry) => (
                          <button
                            key={entry.pageId}
                            type="button"
                            className="wiki-catalog-item"
                            data-active={selectedPageId === entry.pageId || undefined}
                            title={`${entry.title} (${statusLabel(entry.status)})`}
                            onClick={() => { setEditing(false); setSourcesExpanded(false); setSelectedPageId(entry.pageId) }}
                          >
                            <span className="wiki-status-dot" data-status={entry.status} aria-hidden="true" />
                            <span className="wiki-catalog-item-title">{entry.title}</span>
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </nav>

                <div className="wiki-reader">
                  {selectedPageId === INDEX_VIEW ? (() => {
                    const activeEntries = (indexData?.entries ?? []).filter((entry) => entry.status !== 'archived')
                    const rawPreview = activeEntries.length === 0
                      ? t('ProjectWiki.indexViewEmpty')
                      : [
                          `项目 Wiki 目录（HEAD: ${indexData?.headCommit ?? 'unknown'}，共 ${activeEntries.length} 页）：`,
                          ...activeEntries.map((entry) => {
                            const staleMark = entry.changedSources.length > 0
                              ? ` [stale:${entry.changedSources.length} files changed]`
                              : ` [${entry.status}]`
                            return `- ${entry.pageId}${staleMark} — ${entry.title}：${entry.summary}`
                          })
                        ].join('\n')
                    return (
                      <div className="wiki-reader-inner">
                        <div className="wiki-reader-header">
                          <div className="wiki-reader-title-row">
                            <h3 className="wiki-reader-title">{t('ProjectWiki.indexViewTitle')}</h3>
                            <div className="wiki-meta-row">
                              <span className="wiki-pill">{t('ProjectWiki.indexViewCount', { count: activeEntries.length })}</span>
                              <span className="wiki-pill">{t('ProjectWiki.indexReadCount', { count: indexData?.indexReadCount ?? 0 })}</span>
                              {indexData?.lastIndexReadAt != null && (
                                <span className="wiki-pill" title={new Date(indexData.lastIndexReadAt).toLocaleString()}>
                                  {t('ProjectWiki.lastIndexReadAt', { time: readTimeLabel(indexData.lastIndexReadAt) })}
                                </span>
                              )}
                              {indexData?.headCommit && (
                                <span className="wiki-pill mono" title={indexData.headCommit}>
                                  {indexData.headCommit.slice(0, 7)}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="wiki-field-desc">{t('ProjectWiki.indexViewDesc')}</span>
                        </div>

                        {activeEntries.length === 0 ? (
                          <p className="wiki-empty-state">{t('ProjectWiki.indexViewEmpty')}</p>
                        ) : (
                          (['modules', 'flows', 'decisions'] as const).map((cat) => {
                            const list = groupedPages[cat].filter((entry) => entry.status !== 'archived')
                            if (list.length === 0) return null
                            const label = cat === 'modules' ? t('ProjectWiki.catModules') : cat === 'flows' ? t('ProjectWiki.catFlows') : t('ProjectWiki.catDecisions')
                            return (
                              <div key={cat} className="wiki-card wiki-index-group">
                                <div className="wiki-index-group-head">{label}</div>
                                {list.map((entry) => (
                                  <button
                                    key={entry.pageId}
                                    type="button"
                                    className="wiki-index-row"
                                    onClick={() => { setEditing(false); setSourcesExpanded(false); setSelectedPageId(entry.pageId) }}
                                  >
                                    <div className="wiki-index-row-top">
                                      <span className="wiki-status-dot" data-status={entry.status} aria-hidden="true" />
                                      <span className="wiki-field-label">{entry.title}</span>
                                      <span className="wiki-index-id mono">{entry.pageId}</span>
                                      <span className="wiki-pill" data-tone={entry.status === 'fresh' ? 'fresh' : entry.status === 'stale' ? 'stale' : undefined}>
                                        {statusLabel(entry.status)}
                                      </span>
                                      {entry.changedSources.length > 0 && (
                                        <span className="wiki-pill" data-tone="stale">
                                          {t('ProjectWiki.changedFilesBadge', { count: entry.changedSources.length })}
                                        </span>
                                      )}
                                      <span className="wiki-pill">{t('ProjectWiki.readCount', { count: entry.readCount })}</span>
                                      {entry.lastReadAt !== null && (
                                        <span className="wiki-pill" title={new Date(entry.lastReadAt).toLocaleString()}>
                                          {t('ProjectWiki.lastReadAt', { time: readTimeLabel(entry.lastReadAt) })}
                                        </span>
                                      )}
                                    </div>
                                    <span className="wiki-field-desc">{entry.summary}</span>
                                  </button>
                                ))}
                              </div>
                            )
                          })
                        )}

                        <details className="wiki-card wiki-index-raw">
                          <summary className="wiki-field-label">{t('ProjectWiki.indexViewRawToggle')}</summary>
                          <pre className="wiki-path-box mono wiki-index-raw-pre">{rawPreview}</pre>
                        </details>
                      </div>
                    )
                  })() : !pageData ? (
                    <p className="wiki-empty-state">{t('ProjectWiki.selectPageHint')}</p>
                  ) : (
                    <div className="wiki-reader-inner">
                      <div className="wiki-reader-header">
                        <div className="wiki-reader-title-row">
                          <h3 className="wiki-reader-title">{pageData.page.title}</h3>
                          <div className="wiki-reader-actions">
                            {!editing && (
                              <>
                                <button
                                  type="button"
                                  className="wiki-btn-subtle"
                                  disabled={busy || activeJob?.running}
                                  data-tooltip={pageData.page.status === 'empty' ? t('ProjectWiki.generatePageTooltip') : t('ProjectWiki.refreshPageTooltip')}
                                  onClick={() => void triggerRefresh({ pageId: pageData.page.pageId })}
                                >
                                  {pageData.page.status === 'empty' ? t('ProjectWiki.generatePage') : t('ProjectWiki.refreshPage')}
                                </button>
                                <button
                                  type="button"
                                  className="tool-button"
                                  aria-label={t('ProjectWiki.editPage')}
                                  data-tooltip={t('ProjectWiki.editPageTooltip')}
                                  onClick={startEdit}
                                >
                                  <PencilIcon />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="wiki-meta-row">
                          <span className="wiki-pill" data-tone={pageData.page.status === 'fresh' ? 'fresh' : pageData.page.status === 'stale' ? 'stale' : pageData.page.status === 'archived' ? 'danger' : undefined}>
                            <span className="wiki-status-dot" data-status={pageData.page.status} aria-hidden="true" />
                            {statusLabel(pageData.page.status)}
                          </span>
                          <span className="wiki-pill">{pageData.page.density === 'illustrated' ? t('ProjectWiki.densityIllustrated') : t('ProjectWiki.densityCompact')}</span>
                          {pageData.page.lastVerifiedCommit && (
                            <span className="wiki-pill mono" title={pageData.page.lastVerifiedCommit}>
                              {pageData.page.lastVerifiedCommit.slice(0, 7)}
                            </span>
                          )}
                          <span className="wiki-pill">{t('ProjectWiki.readCount', { count: pageData.page.readCount })}</span>
                          {pageData.page.status !== 'empty' && (
                            <span
                              className="wiki-pill mono"
                              data-tone={pageData.markdown.trim().length > wikiTargetCharsFor(pageData.page.density) ? 'stale' : undefined}
                            >
                              {t('ProjectWiki.charCountBadge', { count: pageData.markdown.trim().length })}
                            </span>
                          )}
                        </div>
                        {pageData.page.sources.length > 0 && (() => {
                          const LIMIT = 6
                          const visible = sourcesExpanded ? pageData.page.sources : pageData.page.sources.slice(0, LIMIT)
                          const hidden = pageData.page.sources.length - visible.length
                          return (
                            <div className="wiki-sources-row">
                              {visible.map((src) => (
                                <button key={src} type="button" className="wiki-source-chip" title={`${src} · ${t('ProjectWiki.sourceChipTooltip')}`} onClick={() => void revealSource(src)}>
                                  {src}
                                </button>
                              ))}
                              {hidden > 0 && (
                                <button type="button" className="wiki-source-chip wiki-source-toggle" onClick={() => setSourcesExpanded(true)}>
                                  {t('ProjectWiki.moreSources', { count: hidden })}
                                </button>
                              )}
                              {sourcesExpanded && pageData.page.sources.length > LIMIT && (
                                <button type="button" className="wiki-source-chip wiki-source-toggle" onClick={() => setSourcesExpanded(false)}>
                                  {t('ProjectWiki.collapseSources')}
                                </button>
                              )}
                            </div>
                          )
                        })()}
                      </div>

                      {pageData.staleWarning && <div className="wiki-stale-banner">{pageData.staleWarning}</div>}
                      {!editing && pageData.page.status !== 'empty' && pageData.markdown.trim().length > wikiTargetCharsFor(pageData.page.density) && (
                        <div className="wiki-length-warn" role="status">
                          <span className="wiki-length-warn-text">
                            {t('ProjectWiki.lengthWarning', {
                              chars: pageData.markdown.trim().length,
                              target: wikiTargetCharsFor(pageData.page.density)
                            })}
                          </span>
                          <button
                            type="button"
                            className="wiki-btn-subtle"
                            disabled={busy || activeJob?.running}
                            data-tooltip={t('ProjectWiki.aiOptimizeTooltip')}
                            onClick={() => void triggerRefresh({ pageId: pageData.page.pageId, condense: true })}
                          >
                            {t('ProjectWiki.aiOptimize')}
                          </button>
                        </div>
                      )}

                      {editing ? (
                        <div className="wiki-editor-box">
                          <input className="wiki-input" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder={t('ProjectWiki.pageTitle')} />
                          <input className="wiki-input" value={editSummary} onChange={(e) => setEditSummary(e.target.value)} placeholder={t('ProjectWiki.pageSummary')} />
                          <textarea className="wiki-textarea" spellCheck={false} value={editMarkdown} onChange={(e) => setEditMarkdown(e.target.value)} />
                          <div className="wiki-reader-actions">
                            <button type="button" className="wiki-btn-primary" disabled={busy} onClick={() => void saveEdit()}>{t('ProjectWiki.save')}</button>
                            <button type="button" className="wiki-btn-subtle" onClick={() => setEditing(false)}>{t('ProjectWiki.cancel')}</button>
                          </div>
                        </div>
                      ) : (
                        <div className="wiki-markdown-body">
                          <ChatRoots.Provider value={[activeProject.projectPath]}>
                            <ChatMarkdown text={ensureWikiFileCodeSpans(pageData.markdown, pageData.page.sources)} />
                          </ChatRoots.Provider>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'drafts' && (
              <div className="wiki-scroll-section">
                <div className="wiki-scroll-inner">
                {drafts.length === 0 ? (
                  <div className="wiki-empty-state">
                    <p className="wiki-empty-title">{t('ProjectWiki.noPendingDrafts')}</p>
                    <p className="wiki-field-desc">{t('ProjectWiki.noPendingDraftsHint')}</p>
                  </div>
                ) : (
                  drafts.map((draft) => {
                    const edited = draftEdits[draft.id] ?? draft.proposedMarkdown
                    return (
                      <div key={draft.id} className="wiki-card">
                        <div className="wiki-card-head">
                          <strong>{draft.title} <span className="mono">({draft.targetPageId})</span></strong>
                          <div className="wiki-meta-row">
                            <span className="wiki-pill">{draft.action === 'create' ? t('ProjectWiki.actionCreate') : t('ProjectWiki.actionUpdate')}</span>
                            <span className="wiki-pill">{draft.origin}</span>
                            {draft.modelUsed && <span className="wiki-pill mono">{draft.modelUsed}</span>}
                            <span
                              className="wiki-pill mono"
                              data-tone={edited.trim().length > wikiTargetCharsFor(draft.density) ? 'stale' : undefined}
                            >
                              {t('ProjectWiki.charCountBadge', { count: edited.trim().length })}
                            </span>
                            {draft.tainted && <span className="wiki-pill" data-tone="stale">{t('ProjectWiki.taintedWarningBadge')}</span>}
                          </div>
                        </div>
                        {draft.tainted && <div className="wiki-stale-banner">{t('ProjectWiki.taintedReviewNote')}</div>}
                        {edited.trim().length > wikiTargetCharsFor(draft.density) && (
                          <div className="wiki-length-warn" role="status">
                            <span className="wiki-length-warn-text">
                              {t('ProjectWiki.lengthWarning', {
                                chars: edited.trim().length,
                                target: wikiTargetCharsFor(draft.density)
                              })}
                            </span>
                            <button
                              type="button"
                              className="wiki-btn-subtle"
                              disabled={busy || activeJob?.running}
                              data-tooltip={t('ProjectWiki.aiOptimizeTooltip')}
                              onClick={() => void optimizeDraft(draft, edited)}
                            >
                              {optimizingDraftId === draft.id ? t('ProjectWiki.aiOptimizing') : t('ProjectWiki.aiOptimize')}
                            </button>
                          </div>
                        )}
                        {draft.changedSections.length > 0 && (
                          <div className="wiki-meta-row">{t('ProjectWiki.changedSections', { list: draft.changedSections.join('、') })}</div>
                        )}
                        <textarea
                          className="wiki-textarea"
                          spellCheck={false}
                          readOnly={optimizingDraftId === draft.id}
                          value={edited}
                          onChange={(e) => setDraftEdits((prev) => ({ ...prev, [draft.id]: e.target.value }))}
                        />
                        {draft.previousMarkdown && (
                          <details>
                            <summary className="wiki-override-label">{t('ProjectWiki.viewPreviousVersion')}</summary>
                            <pre className="wiki-textarea" style={{ minHeight: '120px', overflow: 'auto', whiteSpace: 'pre-wrap' }}>{draft.previousMarkdown}</pre>
                          </details>
                        )}
                        <div className="wiki-reader-actions">
                          <button
                            type="button"
                            className="wiki-btn-primary"
                            disabled={busy}
                            data-tooltip={t('ProjectWiki.acceptDraftTooltip')}
                            onClick={async () => {
                              setBusy(true)
                              try {
                                const saved = await acceptWikiDraft({ draftId: draft.id, editedMarkdown: edited })
                                if (saved) {
                                  setSelectedPageId(saved.page.pageId)
                                  setPageData(saved)
                                  setTab('docs')
                                  setNotice(t('ProjectWiki.draftAcceptedNotice'))
                                }
                              } finally {
                                setBusy(false)
                              }
                            }}
                          >
                            {t('ProjectWiki.acceptDraft')}
                          </button>
                          <button
                            type="button"
                            className="wiki-btn-subtle"
                            disabled={busy || activeJob?.running}
                            data-tooltip={t('ProjectWiki.aiOptimizeTooltip')}
                            onClick={() => void optimizeDraft(draft, edited)}
                          >
                            {optimizingDraftId === draft.id ? t('ProjectWiki.aiOptimizing') : t('ProjectWiki.aiOptimize')}
                          </button>
                          <button
                            type="button"
                            className="wiki-btn-subtle"
                            disabled={busy}
                            data-tooltip={t('ProjectWiki.rejectDraftTooltip')}
                            onClick={async () => {
                              setBusy(true)
                              try { await rejectWikiDraft(draft.id) } finally { setBusy(false) }
                            }}
                          >
                            {t('ProjectWiki.rejectDraft')}
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
                </div>
              </div>
            )}

            {tab === 'stats' && (
              <div className="wiki-scroll-section">
                <div className="wiki-scroll-inner">
                {stats && (
                  <div className="wiki-stats-grid">
                    <div className="wiki-stat-tile">
                      <span className="wiki-stat-value">{stats.populatedPages} / {stats.totalPages}</span>
                      <span className="wiki-stat-label">{t('ProjectWiki.statPopulated')}</span>
                    </div>
                    <div className="wiki-stat-tile">
                      <span className="wiki-stat-value">{stats.stalePages}</span>
                      <span className="wiki-stat-label">{t('ProjectWiki.statStale')}</span>
                    </div>
                    <div className="wiki-stat-tile">
                      <span className="wiki-stat-value">{stats.totalReads} ({stats.sessionsWithReads})</span>
                      <span className="wiki-stat-label">{t('ProjectWiki.statReads')}</span>
                    </div>
                    <div className="wiki-stat-tile">
                      <span className="wiki-stat-value">
                        {stats.acceptedDrafts + stats.rejectedDrafts > 0
                          ? `${Math.round((stats.acceptedDrafts / (stats.acceptedDrafts + stats.rejectedDrafts)) * 100)}%`
                          : '—'}
                      </span>
                      <span className="wiki-stat-label">{t('ProjectWiki.statAcceptance')}</span>
                    </div>
                  </div>
                )}

                <div className="wiki-card wiki-action-list">
                  <div className="wiki-action-row">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.captureActionTitle')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.captureActionDesc')}</span>
                    </div>
                    <button
                      type="button"
                      className="wiki-btn-subtle"
                      disabled={busy || activeJob?.running}
                      onClick={() => void triggerCapture()}
                    >
                      {t('ProjectWiki.captureActionButton')}
                    </button>
                  </div>
                  <div className="wiki-action-row">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.lintActionTitle')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.lintActionDesc')}</span>
                    </div>
                    <button
                      type="button"
                      className="wiki-btn-subtle"
                      disabled={busy}
                      onClick={() => void triggerLint()}
                    >
                      {t('ProjectWiki.lintActionButton')}
                    </button>
                  </div>
                  <div className="wiki-action-row">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.exportActionTitle')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.exportActionDesc')}</span>
                    </div>
                    <button
                      type="button"
                      className="wiki-btn-subtle"
                      disabled={busy}
                      onClick={() => void triggerExport()}
                    >
                      {t('ProjectWiki.exportActionButton')}
                    </button>
                  </div>
                </div>

                {stats && stats.heatCandidates.length > 0 && (
                  <div className="wiki-card">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.heatCandidatesTitle')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.heatCandidatesDesc')}</span>
                    </div>
                    <div className="wiki-action-list">
                      {stats.heatCandidates.map((cand) => (
                        <div key={cand.moduleDir} className="wiki-action-row">
                          <div className="wiki-action-text">
                            <span className="mono wiki-field-label">{cand.moduleDir}</span>
                            <span className="wiki-field-desc">
                              {t('ProjectWiki.heatCandidateMeta', { reads: cand.readSessions, edits: cand.editSessions, score: cand.score })}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="wiki-btn-subtle"
                            disabled={busy || activeJob?.running}
                            onClick={() => void triggerRefresh({ moduleDir: cand.moduleDir, files: cand.files })}
                          >
                            {t('ProjectWiki.generateModule')}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {lintReport && (
                  <div className="wiki-card">
                    <strong>{t('ProjectWiki.lintResultTitle', { pages: lintReport.checkedPages, issues: lintReport.issues.length })}</strong>
                    {(lintReport.addedPages > 0 || lintReport.addedFiles > 0) && (
                      <span className="wiki-override-label">
                        {t('ProjectWiki.lintSyncedSummary', { pages: lintReport.addedPages, files: lintReport.addedFiles })}
                      </span>
                    )}
                    {lintReport.issues.length === 0 ? (
                      <span className="wiki-override-label">{t('ProjectWiki.lintClean')}</span>
                    ) : (
                      lintReport.issues.map((issue, i) => (
                        <div key={`${issue.pageId}-${issue.kind}-${i}`} className="wiki-meta-row">
                          <span className="wiki-pill" data-tone="stale">{issue.pageId}</span>
                          <span>{issue.detail}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
                </div>
              </div>
            )}

            {tab === 'settings' && (
              <div className="wiki-scroll-section">
                <div className="wiki-scroll-inner">
                <div className="wiki-card wiki-settings-list">
                  <div className="wiki-setting-row">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.enableForThisProject')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.enableForThisProjectDesc')}</span>
                    </div>
                    <Toggle
                      labelId="wiki-panel-enable"
                      checked={activeProject.enabled}
                      onChange={(next) => void setWikiProjectConfig({ projectPath: activeProject.projectPath, enabled: next })}
                    />
                  </div>
                  <div className="wiki-setting-field">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.summaryModel')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.summaryModelDesc')}</span>
                    </div>
                    <WikiModelPicker
                      value={activeProject.model}
                      allowInherit
                      onChange={(model) => void setWikiProjectConfig({ projectPath: activeProject.projectPath, model })}
                    />
                  </div>
                  <div className="wiki-setting-field">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.density')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.densityDesc')}</span>
                    </div>
                    <Segmented<'inherit' | WikiDensity>
                      labelId="wiki-panel-density"
                      value={activeProject.density ?? 'inherit'}
                      options={densityOptions}
                      onChange={(picked) => void setWikiProjectConfig({
                        projectPath: activeProject.projectPath,
                        density: picked === 'inherit' ? null : picked
                      })}
                    />
                  </div>
                  <div className="wiki-setting-field">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.writePolicy')}</span>
                      <span className="wiki-field-desc">{t('ProjectWiki.writePolicyDesc')}</span>
                    </div>
                    <Segmented<'inherit' | WikiWritePolicy>
                      labelId="wiki-panel-write"
                      value={activeProject.writePolicy ?? 'inherit'}
                      options={writePolicyOptions}
                      onChange={(picked) => void setWikiProjectConfig({
                        projectPath: activeProject.projectPath,
                        writePolicy: picked === 'inherit' ? null : picked
                      })}
                    />
                  </div>
                  <div className="wiki-setting-field">
                    <div className="wiki-action-text">
                      <span className="wiki-field-label">{t('ProjectWiki.autoMaintain')}</span>
                      <span className="wiki-field-desc">
                        {t('ProjectWiki.autoMaintainDesc', {
                          edit: settings.autoThresholds.minEditedFiles,
                          readTurn: settings.autoThresholds.minReadFilesPerTurn,
                          readSessions: settings.autoThresholds.minReadSessions,
                          heatScore: settings.autoThresholds.minHeatScore
                        })}
                      </span>
                    </div>
                    <Segmented<'inherit' | WikiAutoMaintain>
                      labelId="wiki-panel-auto"
                      value={activeProject.autoMaintain ?? 'inherit'}
                      options={autoMaintainOptions}
                      onChange={(picked) => void setWikiProjectConfig({
                        projectPath: activeProject.projectPath,
                        autoMaintain: picked === 'inherit' ? null : picked
                      })}
                    />
                  </div>
                </div>

                <div className="wiki-card">
                  <div className="wiki-action-text">
                    <span className="wiki-field-label">{t('ProjectWiki.storageGroupTitle')}</span>
                    <span className="wiki-field-desc">{t('ProjectWiki.storageGroupDesc')}</span>
                  </div>
                  {indexData?.storageDir && (
                    <div className="wiki-path-box mono" title={indexData.storageDir}>{indexData.storageDir}</div>
                  )}
                  <div className="wiki-button-bar">
                    {indexData?.storageDir && canRevealFile() && (
                      <button
                        type="button"
                        className="wiki-btn-subtle"
                        data-tooltip={t('ProjectWiki.openStorageFolderTooltip')}
                        onClick={() => void openStorageDir()}
                      >
                        <FolderIcon />
                        {t('ProjectWiki.openStorageFolder')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="wiki-btn-danger"
                      data-tooltip={t('ProjectWiki.clearProjectTooltip')}
                      onClick={() => void clearProject()}
                    >
                      {t('ProjectWiki.clearProject')}
                    </button>
                  </div>
                </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
