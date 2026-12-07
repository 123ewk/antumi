import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_WIKI_AUTO_THRESHOLDS, type WikiAutoMaintain, type WikiDensity, type WikiWritePolicy } from '@antumi/protocol'
import { perform, setChatSettings, setSettingsOpen, useCore } from '../core-store'
import { canPickFolder, pickFolder } from '../desktop-bridge'
import { t } from '../i18n'
import { projectName } from '../components/ProjectPicker'
import { ProjectIcon } from '../components/ProjectIcon'
import { Resettable, Segmented, SettingsGroup, SettingsRow, Stepper, Toggle } from '../components/SettingsControls'
import { BookIcon, ChevronDownIcon, PlusIcon } from '../components/icons'
import { WikiModelPicker } from './WikiModelPicker'
import {
  findWikiProject,
  openProjectWikiPanel,
  setWikiProjectConfig,
  syncWikiFromCore,
  updateWikiGlobalSettings,
  useWikiStore,
  useWikiSupported
} from './wiki-store'
import './wiki.css'

export function ProjectWikiSettings() {
  const connected = useCore((s) => s.connection === 'connected')
  const rpc = useCore((s) => s.rpc)
  const chatSettings = useCore((s) => s.chatSettings)
  const supported = useWikiSupported()
  const enabled = Boolean(chatSettings?.wikiEnabled)
  const settings = useWikiStore((s) => s.settings)
  const projects = useWikiStore((s) => s.projects)
  const loaded = useWikiStore((s) => s.loaded)
  const [recentProjects, setRecentProjects] = useState<string[]>([])
  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  useEffect(() => {
    if (!connected || !rpc || !supported || !enabled) return
    if (!loaded) void syncWikiFromCore(rpc, true)
    void perform((conn) => conn.call('projects.recent', {})).then((found) => {
      if (found) setRecentProjects(found)
    })
  }, [connected, enabled, loaded, rpc, supported])

  const combinedProjects = useMemo(() => {
    const paths = new Map<string, string>()
    for (const p of projects) paths.set(p.repoKey, p.projectPath)
    for (const recent of recentProjects) {
      if (!findWikiProject(projects, recent) && !paths.has(recent)) paths.set(recent, recent)
    }
    return [...paths.values()]
  }, [projects, recentProjects])

  const addFolder = async () => {
    const picked = await pickFolder()
    if (!picked) return
    await setWikiProjectConfig({ projectPath: picked, enabled: true })
  }

  if (!connected) return <p className="settings-empty">{t('ChatCommandSettings.connectToAntumiCoreToView')}</p>
  if (!supported) return <p className="settings-empty">{t('ProjectWiki.coreUnsupported')}</p>
  if (!chatSettings) return <p className="settings-empty">{t('DashboardPanel.loading')}</p>

  const densityOptions: readonly { value: WikiDensity; label: string }[] = [
    { value: 'compact', label: t('ProjectWiki.densityCompact') },
    { value: 'illustrated', label: t('ProjectWiki.densityIllustrated') }
  ]
  const writePolicyOptions: readonly { value: WikiWritePolicy; label: string }[] = [
    { value: 'draft', label: t('ProjectWiki.writePolicyDraft') },
    { value: 'auto-fact', label: t('ProjectWiki.writePolicyAutoFact') }
  ]
  const autoMaintainOptions: readonly { value: WikiAutoMaintain; label: string }[] = [
    { value: 'off', label: t('ProjectWiki.autoMaintainOff') },
    { value: 'on-edit', label: t('ProjectWiki.autoMaintainOnEdit') },
    { value: 'on-activity', label: t('ProjectWiki.autoMaintainOnActivity') }
  ]

  const thresholds = settings.autoThresholds
  const showEditThresholds = settings.defaultAutoMaintain !== 'off' || projects.some((p) => p.enabled && p.autoMaintain !== null && p.autoMaintain !== 'off')
  const showActivityThresholds = settings.defaultAutoMaintain === 'on-activity' || projects.some((p) => p.enabled && p.autoMaintain === 'on-activity')

  return (
    <>
      <SettingsGroup>
        <SettingsRow
          label={t('ProjectWiki.enableGlobal')}
          description={t('ProjectWiki.enableGlobalDescription')}
          control={(labelId) => (
            <Toggle
              labelId={labelId}
              checked={enabled}
              onChange={(next) => {
                void setChatSettings({ wikiEnabled: next }).then(() => {
                  if (rpc) void syncWikiFromCore(rpc, next)
                })
              }}
            />
          )}
        />
      </SettingsGroup>

      {enabled && (
        <>
          <SettingsGroup title={t('ProjectWiki.defaultsGroup')}>
            <SettingsRow
              label={t('ProjectWiki.defaultModel')}
              description={t('ProjectWiki.defaultModelDescription')}
              control={() => (
                <WikiModelPicker
                  value={settings.defaultModel}
                  onChange={(next) => {
                    if (next) void updateWikiGlobalSettings({ defaultModel: next })
                  }}
                />
              )}
            />
            <SettingsRow
              label={t('ProjectWiki.defaultDensity')}
              description={t('ProjectWiki.defaultDensityDescription')}
              control={(labelId) => (
                <Segmented<WikiDensity>
                  labelId={labelId}
                  value={settings.defaultDensity}
                  options={densityOptions}
                  onChange={(defaultDensity) => void updateWikiGlobalSettings({ defaultDensity })}
                />
              )}
            />
            <SettingsRow
              label={t('ProjectWiki.defaultWritePolicy')}
              description={t('ProjectWiki.defaultWritePolicyDescription')}
              control={(labelId) => (
                <Segmented<WikiWritePolicy>
                  labelId={labelId}
                  value={settings.defaultWritePolicy}
                  options={writePolicyOptions}
                  onChange={(defaultWritePolicy) => void updateWikiGlobalSettings({ defaultWritePolicy })}
                />
              )}
            />
            <SettingsRow
              label={t('ProjectWiki.defaultAutoMaintain')}
              description={t('ProjectWiki.defaultAutoMaintainDescription', { edit: thresholds.minEditedFiles })}
              control={(labelId) => (
                <Segmented<WikiAutoMaintain>
                  labelId={labelId}
                  value={settings.defaultAutoMaintain}
                  options={autoMaintainOptions}
                  onChange={(defaultAutoMaintain) => void updateWikiGlobalSettings({ defaultAutoMaintain })}
                />
              )}
            />
            {showEditThresholds && (
              <SettingsRow
                label={t('ProjectWiki.thresholdEditedFiles')}
                description={t('ProjectWiki.thresholdEditedFilesDesc')}
                control={(labelId) => (
                  <Resettable
                    changed={thresholds.minEditedFiles !== DEFAULT_WIKI_AUTO_THRESHOLDS.minEditedFiles}
                    label={t('ProjectWiki.thresholdEditedFiles')}
                    onReset={() => void updateWikiGlobalSettings({ autoThresholds: { minEditedFiles: DEFAULT_WIKI_AUTO_THRESHOLDS.minEditedFiles } })}
                  >
                    <Stepper
                      labelId={labelId}
                      value={thresholds.minEditedFiles}
                      min={1}
                      max={20}
                      unit={t('ProjectWiki.unitFiles')}
                      onChange={(minEditedFiles) => void updateWikiGlobalSettings({ autoThresholds: { minEditedFiles } })}
                    />
                  </Resettable>
                )}
              />
            )}
            {showActivityThresholds && (
              <>
                <SettingsRow
                  label={t('ProjectWiki.thresholdReadFiles')}
                  description={t('ProjectWiki.thresholdReadFilesDesc')}
                  control={(labelId) => (
                    <Resettable
                      changed={thresholds.minReadFilesPerTurn !== DEFAULT_WIKI_AUTO_THRESHOLDS.minReadFilesPerTurn}
                      label={t('ProjectWiki.thresholdReadFiles')}
                      onReset={() => void updateWikiGlobalSettings({ autoThresholds: { minReadFilesPerTurn: DEFAULT_WIKI_AUTO_THRESHOLDS.minReadFilesPerTurn } })}
                    >
                      <Stepper
                        labelId={labelId}
                        value={thresholds.minReadFilesPerTurn}
                        min={1}
                        max={30}
                        unit={t('ProjectWiki.unitFiles')}
                        onChange={(minReadFilesPerTurn) => void updateWikiGlobalSettings({ autoThresholds: { minReadFilesPerTurn } })}
                      />
                    </Resettable>
                  )}
                />
                <SettingsRow
                  label={t('ProjectWiki.thresholdReadSessions')}
                  description={t('ProjectWiki.thresholdReadSessionsDesc')}
                  control={(labelId) => (
                    <Resettable
                      changed={thresholds.minReadSessions !== DEFAULT_WIKI_AUTO_THRESHOLDS.minReadSessions}
                      label={t('ProjectWiki.thresholdReadSessions')}
                      onReset={() => void updateWikiGlobalSettings({ autoThresholds: { minReadSessions: DEFAULT_WIKI_AUTO_THRESHOLDS.minReadSessions } })}
                    >
                      <Stepper
                        labelId={labelId}
                        value={thresholds.minReadSessions}
                        min={1}
                        max={20}
                        unit={t('ProjectWiki.unitSessions')}
                        onChange={(minReadSessions) => void updateWikiGlobalSettings({ autoThresholds: { minReadSessions } })}
                      />
                    </Resettable>
                  )}
                />
                <SettingsRow
                  label={t('ProjectWiki.thresholdHeatScore')}
                  description={t('ProjectWiki.thresholdHeatScoreDesc')}
                  control={(labelId) => (
                    <Resettable
                      changed={thresholds.minHeatScore !== DEFAULT_WIKI_AUTO_THRESHOLDS.minHeatScore}
                      label={t('ProjectWiki.thresholdHeatScore')}
                      onReset={() => void updateWikiGlobalSettings({ autoThresholds: { minHeatScore: DEFAULT_WIKI_AUTO_THRESHOLDS.minHeatScore } })}
                    >
                      <Stepper
                        labelId={labelId}
                        value={thresholds.minHeatScore}
                        min={2}
                        max={50}
                        unit={t('ProjectWiki.unitPoints')}
                        onChange={(minHeatScore) => void updateWikiGlobalSettings({ autoThresholds: { minHeatScore } })}
                      />
                    </Resettable>
                  )}
                />
              </>
            )}
          </SettingsGroup>

          <SettingsGroup title={t('ProjectWiki.projectsGroup')}>
            <p className="settings-note">{t('ProjectWiki.projectsGroupDescription')}</p>
            <div className="wiki-settings-projects">
              {combinedProjects.length === 0 ? (
                <p className="settings-empty">{t('ProjectWiki.noProjectsYet')}</p>
              ) : (
                combinedProjects.map((projectPath) => {
                  const config = findWikiProject(projects, projectPath)
                  const isOn = config?.enabled ?? false
                  const expanded = expandedKey === projectPath
                  const thresholds = settings.autoThresholds
  const showEditThresholds = settings.defaultAutoMaintain !== 'off' || projects.some((p) => p.enabled && p.autoMaintain !== null && p.autoMaintain !== 'off')
  const showActivityThresholds = settings.defaultAutoMaintain === 'on-activity' || projects.some((p) => p.enabled && p.autoMaintain === 'on-activity')

  return (
                    <div key={projectPath} className="wiki-settings-project-card">
                      <div className="wiki-settings-project-row">
                        <ProjectIcon path={projectPath} />
                        <div className="wiki-settings-project-info">
                          <span className="wiki-settings-project-name">
                            {projectName(projectPath)}
                            {config && isOn && (
                              <span className="wiki-pill">
                                {t('ProjectWiki.projectCounts', {
                                  pages: config.pageCount,
                                  stale: config.staleCount,
                                  drafts: config.pendingDraftCount
                                })}
                              </span>
                            )}
                            {config && isOn && config.lastError && (
                              <span className="wiki-pill" data-tone="danger" title={config.lastError.message}>
                                {t('ProjectWiki.lastErrorBadge')}
                              </span>
                            )}
                          </span>
                          <span className="wiki-settings-project-path mono" title={projectPath}>{projectPath}</span>
                        </div>
                        <div className="wiki-settings-project-meta">
                          {isOn && (
                            <>
                              <button
                                type="button"
                                className="wiki-btn-subtle"
                                onClick={() => {
                                  setSettingsOpen(false)
                                  openProjectWikiPanel(projectPath)
                                }}
                              >
                                <BookIcon /> {t('ProjectWiki.openWiki')}
                              </button>
                              <button
                                type="button"
                                className="tool-button"
                                aria-expanded={expanded}
                                aria-label={t('ProjectWiki.projectOverrides')}
                                onClick={() => setExpandedKey(expanded ? null : projectPath)}
                              >
                                <ChevronDownIcon />
                              </button>
                            </>
                          )}
                          <Toggle
                            labelId={`wiki-proj-${projectPath}`}
                            checked={isOn}
                            onChange={(next) => void setWikiProjectConfig({ projectPath, enabled: next })}
                          />
                        </div>
                      </div>
                      {isOn && expanded && (
                        <div className="wiki-settings-project-overrides">
                          <div className="wiki-override-row">
                            <span className="wiki-override-label">{t('ProjectWiki.summaryModel')}</span>
                            <WikiModelPicker
                              value={config?.model ?? null}
                              allowInherit
                              onChange={(model) => void setWikiProjectConfig({ projectPath, model })}
                            />
                          </div>
                          <div className="wiki-override-row">
                            <span className="wiki-override-label">{t('ProjectWiki.density')}</span>
                            <Segmented<'inherit' | WikiDensity>
                              labelId={`wiki-density-${projectPath}`}
                              value={config?.density ?? 'inherit'}
                              options={[
                                { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
                                ...densityOptions
                              ]}
                              onChange={(picked) => void setWikiProjectConfig({
                                projectPath,
                                density: picked === 'inherit' ? null : picked
                              })}
                            />
                          </div>
                          <div className="wiki-override-row">
                            <span className="wiki-override-label">{t('ProjectWiki.writePolicy')}</span>
                            <Segmented<'inherit' | WikiWritePolicy>
                              labelId={`wiki-write-${projectPath}`}
                              value={config?.writePolicy ?? 'inherit'}
                              options={[
                                { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
                                ...writePolicyOptions
                              ]}
                              onChange={(picked) => void setWikiProjectConfig({
                                projectPath,
                                writePolicy: picked === 'inherit' ? null : picked
                              })}
                            />
                          </div>
                          <div className="wiki-override-row">
                            <span className="wiki-override-label">{t('ProjectWiki.autoMaintain')}</span>
                            <Segmented<'inherit' | WikiAutoMaintain>
                              labelId={`wiki-auto-${projectPath}`}
                              value={config?.autoMaintain ?? 'inherit'}
                              options={[
                                { value: 'inherit', label: t('ProjectWiki.inheritGlobal') },
                                ...autoMaintainOptions
                              ]}
                              onChange={(picked) => void setWikiProjectConfig({
                                projectPath,
                                autoMaintain: picked === 'inherit' ? null : picked
                              })}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
            {canPickFolder() && (
              <p className="settings-note">
                <button type="button" className="button" onClick={() => void addFolder()}>
                  <PlusIcon /> {t('ProjectWiki.addProjectFolder')}
                </button>
              </p>
            )}
          </SettingsGroup>
        </>
      )}
    </>
  )
}
