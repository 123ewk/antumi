import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AGENT_KINDS,
  MAX_DANMAKU_CUSTOM_PROMPT,
  agentDescriptor,
  agentReadiness,
  quickModel,
  type AgentKind,
  type DanmakuCorpusInfo,
  type DanmakuCorpusPolicy,
  type DanmakuStatus,
  type DanmakuVariant
} from '@antumi/protocol'
import { useProviderCatalog } from '../agent-models'
import { clearDanmakuCorpus, loadDanmakuCorpus, loadDanmakuStatus, useCore, useDanmakuSupported } from '../core-store'
import { CUSTOM_PERSONA_PRESETS, LocalDanmakuBank } from '../danmaku-local'
import { pickDanmakuSkin } from '../danmaku-lanes'
import {
  DEFAULT_DANMAKU_PREFERENCES,
  type DanmakuDensity,
  type DanmakuItemSkin,
  type DanmakuPreferences,
  type DanmakuScope,
  type DanmakuSizePreset,
  type DanmakuSkinMode,
  type DanmakuSource
} from '../danmaku-preferences'
import { hourlyAiUsage, type DanmakuRenderItem } from '../danmaku-scheduler'
import { t, useLocale } from '../i18n'
import { detectedAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { dollars } from '../model-cost-format'
import { setPreference, usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { tokens } from '../stat-format'
import { formatBytes } from '../wire-entries'
import { ChatPicker, type PickerOption } from './ChatPicker'
import { DanmakuStage, type DanmakuStageHandle } from './DanmakuStage'
import { AgentIcon, DanmakuIcon, SparkIcon } from './icons'
import { Segmented, SettingsGroup, SettingsRow, Stepper, Toggle } from './SettingsControls'
import './danmaku-settings.css'

const SAMPLE_ACTIVITY = {
  key: 'preview:task',
  mode: 'task' as const,
  title: '登录重构',
  agent: 'claude' as const,
  actor: 'Claude',
  action: 'danmaku-lanes.ts · vitest',
  state: 'running' as const,
  elapsedSec: 220,
  extra: '2/4',
  target: { kind: 'task' as const, id: 'preview' },
  isCurrent: false
}

const SAMPLE_ACTIVITY_EN = {
  ...SAMPLE_ACTIVITY,
  title: 'Auth refactor',
  action: 'danmaku-lanes.ts · vitest'
}

const CORPUS_CAP_PRESETS_KB = [128, 256, 512, 1024, 2048, 5120] as const

const CHEAP_MODEL_PATTERNS: readonly RegExp[] = [
  /flash[-_\s]?lite/i,
  /\bflash\b/i,
  /\bhaiku\b/i,
  /\bnano\b/i,
  /\bmini\b/i,
  /\bturbo\b/i,
  /\blite\b/i,
  /\bfast\b/i,
  /\bair\b/i,
  /\bsmall\b/i
]

const MODEL_ALIAS_LABELS: Readonly<Record<string, string>> = {
  haiku: 'Claude Haiku',
  sonnet: 'Claude Sonnet',
  opus: 'Claude Opus'
}

function readableAlias(id: string | null | undefined, label: string | null | undefined): string | null {
  if (!id) return label ?? null
  const lower = id.toLowerCase()
  const alias = MODEL_ALIAS_LABELS[lower]
  if (alias && (!label || label.toLowerCase() === lower)) return alias
  return label ?? id
}

export function DanmakuSettings() {
  const prefs = usePreferences((s) => s.danmaku)
  const locale = useLocale((s) => s.locale)
  const reduced = useReducedMotion()
  const aiSupported = useDanmakuSupported()
  const modelProviders = useCore((s) => s.modelProviders)
  const environment = useCore((s) => s.environment)
  const activeConversationId = useCore((s) =>
    s.selectedConversationId ?? (s.selectedId ? s.tasks[s.selectedId]?.conversationId ?? null : null)
  )
  const skinLabelId = useId()
  const previewRef = useRef<DanmakuStageHandle>(null)
  const bankRef = useRef(new LocalDanmakuBank())
  const lastSkinRef = useRef<DanmakuItemSkin | null>(null)
  const seqRef = useRef(0)
  const [usedThisHour, setUsedThisHour] = useState(() => hourlyAiUsage())
  const [corpus, setCorpus] = useState<DanmakuCorpusInfo | null>(null)
  const [corpusBusy, setCorpusBusy] = useState(false)
  const [status, setStatus] = useState<DanmakuStatus | null>(null)
  const [statusBusy, setStatusBusy] = useState(false)

  const patch = useCallback((next: Partial<DanmakuPreferences>) => {
    const current = usePreferences.getState().danmaku
    setPreference('danmaku', { ...current, ...next })
  }, [])

  const refreshStatus = useCallback(async () => {
    if (!aiSupported) return
    setStatusBusy(true)
    const current = usePreferences.getState().danmaku
    const info = await loadDanmakuStatus({
      ...(current.providerId ? { providerId: current.providerId } : {}),
      ...(current.agent ? { agent: current.agent } : {}),
      ...(current.model.trim() ? { model: current.model.trim() } : {}),
      ...(!current.providerId && !current.agent && activeConversationId ? { conversationId: activeConversationId } : {})
    })
    if (info) setStatus(info)
    setUsedThisHour(hourlyAiUsage())
    setStatusBusy(false)
  }, [activeConversationId, aiSupported])

  const refreshCorpus = useCallback(async () => {
    if (!aiSupported) return
    setCorpusBusy(true)
    const info = await loadDanmakuCorpus({ limit: 80 })
    if (info) {
      setCorpus(info)
      bankRef.current.replaceSavedCorpus(info.entries)
    }
    setCorpusBusy(false)
  }, [aiSupported])

  const handleClearCorpus = useCallback(async () => {
    if (!aiSupported) return
    setCorpusBusy(true)
    const info = await clearDanmakuCorpus({})
    if (info) {
      setCorpus(info)
      bankRef.current.replaceSavedCorpus([])
    }
    setCorpusBusy(false)
  }, [aiSupported])

  const fireSample = useCallback((variant: DanmakuVariant) => {
    const stage = previewRef.current
    if (!stage) return
    const current = usePreferences.getState().danmaku
    const activity = locale === 'en' ? SAMPLE_ACTIVITY_EN : SAMPLE_ACTIVITY
    const eventKind = variant === 'milestone'
      ? 'completed'
      : variant === 'alert'
        ? 'awaiting'
        : variant === 'progress' || variant === 'highlight' || variant === 'spotlight'
          ? 'progress'
          : 'nudge'
    const draft = bankRef.current.pick(current.tone, eventKind, activity, [locale === 'en' ? 'lane allocator' : '防撞轨道算法'], locale)
    const skin = pickDanmakuSkin(current.skin, lastSkinRef.current)
    lastSkinRef.current = skin
    const id = `preview-${++seqRef.current}-${Date.now()}`
    const pop = variant === 'chatter' ? ((seqRef.current % 3) + 1) : 0
    const popAccent: 0 | 1 | 2 | 3 = pop === 1 ? 1 : pop === 2 ? 2 : pop === 3 ? 3 : 0
    const item: DanmakuRenderItem = {
      id,
      text: draft.text,
      variant,
      tone: current.tone,
      skin,
      popAccent,
      spark: variant === 'spotlight' || (variant === 'chatter' && popAccent === 2),
      badge: variant === 'spotlight'
        ? (current.tone === 'encourage' ? (locale === 'en' ? '🌟 SHINE' : '🌟 超级高光') : (locale === 'en' ? '⚡ WILD' : '⚡ 全场暴击'))
        : variant === 'milestone'
          ? (locale === 'en' ? '🏆 BG DONE' : '🏆 后台完工')
          : variant === 'alert'
            ? (locale === 'en' ? '⚠️ APPROVAL' : '⚠️ 等你点头')
            : draft.badge,
      agent: variant === 'progress' || variant === 'milestone' || variant === 'alert' ? 'claude' : undefined,
      sourceLabel: variant === 'milestone' || variant === 'alert' ? activity.title : undefined,
      jumpTarget: variant === 'milestone' || variant === 'alert' ? activity.target : undefined,
      pinned: variant === 'milestone' ? 'top' : variant === 'alert' ? 'bottom' : null,
      createdAt: Date.now()
    }
    stage.push(item)
  }, [locale])

  useEffect(() => {
    setUsedThisHour(hourlyAiUsage())
    void refreshCorpus()
    const t1 = setTimeout(() => fireSample('progress'), 160)
    const t2 = setTimeout(() => fireSample('chatter'), 620)
    const t3 = setTimeout(() => fireSample('spotlight'), 1200)
    const interval = setInterval(() => {
      const variants: readonly DanmakuVariant[] = ['chatter', 'progress', 'highlight', 'spotlight']
      const next = variants[seqRef.current % variants.length] ?? 'chatter'
      fireSample(next)
    }, 1850)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
      clearTimeout(t3)
      clearInterval(interval)
    }
  }, [fireSample, refreshCorpus])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus, prefs.providerId, prefs.agent, prefs.model, modelProviders, environment])

  useEffect(() => {
    previewRef.current?.reskin(prefs.skin)
  }, [prefs.skin])

  const skinCards: readonly { id: DanmakuSkinMode; name: string; desc: string; chips: readonly DanmakuItemSkin[] }[] = [
    { id: 'mixed', name: t('Danmaku.skinMixed'), desc: t('Danmaku.skinMixedDesc'), chips: ['glass', 'neon', 'sticker'] },
    { id: 'glass', name: t('Danmaku.skinGlass'), desc: t('Danmaku.skinGlassDesc'), chips: ['glass'] },
    { id: 'neon', name: t('Danmaku.skinNeon'), desc: t('Danmaku.skinNeonDesc'), chips: ['neon'] },
    { id: 'cinema', name: t('Danmaku.skinCinema'), desc: t('Danmaku.skinCinemaDesc'), chips: ['cinema'] },
    { id: 'sticker', name: t('Danmaku.skinSticker'), desc: t('Danmaku.skinStickerDesc'), chips: ['sticker'] }
  ]

  const disabledAgents = usePreferences((s) => s.disabledAgents)
  const selectedProvider = useMemo(
    () => (prefs.providerId ? modelProviders.find((item) => item.id === prefs.providerId) ?? null : null),
    [modelProviders, prefs.providerId]
  )
  const catalogAgent = prefs.agent ?? selectedProvider?.agents[0] ?? null
  const modelCatalog = useProviderCatalog(catalogAgent, prefs.providerId, Boolean(prefs.agent || prefs.providerId))

  const routeOptions = useMemo<PickerOption[]>(() => {
    const installed = environment ? detectedAgents(environment) : [...AGENT_KINDS]
    const visibleAgents = installed.filter((agent) => !disabledAgents.includes(agent))
    const list: PickerOption[] = [
      { value: 'auto', label: t('Danmaku.routeAuto') }
    ]
    for (const provider of modelProviders) {
      const smallLabel = provider.models.find((entry) => entry.id === provider.smallModel)?.label ?? provider.smallModel
      list.push({
        value: `provider:${provider.id}`,
        label: t('Danmaku.providerOption', { name: provider.name }),
        description: smallLabel
      })
    }
    const agentEntries = visibleAgents.map((agent) => {
      const readiness = agentReadiness(agent, environment, disabledAgents, modelProviders)
      const ready = readiness.state === 'ready' || readiness.state === 'authorize-on-use' || readiness.state === 'unknown-auth'
      return { agent, ready }
    })
    agentEntries.sort((a, b) => Number(b.ready) - Number(a.ready))
    for (const { agent, ready } of agentEntries) {
      list.push({
        value: `agent:${agent}`,
        label: agentLabel(agent),
        description: ready ? t('Danmaku.routeAgentReady') : t('Danmaku.routeAgentNeedsSignIn'),
        icon: <AgentIcon agent={agent} />
      })
    }
    return list
  }, [disabledAgents, environment, modelProviders, locale])

  const modelOptions = useMemo<PickerOption[]>(() => {
    if (!prefs.agent && !selectedProvider) return []
    const catalogModels = modelCatalog?.models ?? []
    const providerModels = selectedProvider?.models ?? []
    let cheapestId: string | null = selectedProvider
      ? selectedProvider.smallModel
      : prefs.agent
        ? quickModel(agentDescriptor(prefs.agent).quickModels, modelCatalog ?? null)
        : null
    if (!cheapestId && catalogModels.length > 0) {
      for (const pattern of CHEAP_MODEL_PATTERNS) {
        const found = catalogModels.find((entry) => pattern.test(entry.id) || pattern.test(entry.label))
        if (found) {
          cheapestId = found.id
          break
        }
      }
      cheapestId ??= catalogModels.find((entry) => entry.isDefault)?.id ?? catalogModels[0]?.id ?? null
    }
    const rawCheapestLabel =
      catalogModels.find((entry) => entry.id === cheapestId)?.label
      ?? providerModels.find((entry) => entry.id === cheapestId)?.label
      ?? null
    const cheapestLabel = readableAlias(cheapestId, rawCheapestLabel) ?? t('ChatPicker.defaultModel')

    const seen = new Set<string>()
    const list: PickerOption[] = [
      { value: '', label: t('Danmaku.routeModelAuto', { model: cheapestLabel }) }
    ]
    for (const entry of catalogModels) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      list.push({
        value: entry.id,
        label: readableAlias(entry.id, entry.label) ?? entry.id,
        description: entry.description ?? undefined
      })
    }
    for (const entry of providerModels) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      list.push({ value: entry.id, label: entry.label ?? entry.id })
    }
    if (prefs.model && !seen.has(prefs.model)) {
      list.push({ value: prefs.model, label: readableAlias(prefs.model, null) ?? prefs.model })
    }
    return list
  }, [locale, modelCatalog, prefs.agent, prefs.model, selectedProvider])

  const routeValue = prefs.providerId
    ? `provider:${prefs.providerId}`
    : prefs.agent
      ? `agent:${prefs.agent}`
      : 'auto'

  const onRouteChange = (value: string) => {
    if (value === 'auto') {
      patch({ providerId: null, agent: null, model: '' })
    } else if (value.startsWith('provider:')) {
      patch({ providerId: value.slice('provider:'.length), agent: null, model: '' })
    } else if (value.startsWith('agent:')) {
      const picked = AGENT_KINDS.find((kind): kind is AgentKind => kind === value.slice('agent:'.length)) ?? null
      patch({ agent: picked, providerId: null, model: '' })
    }
  }

  const areaLabel = prefs.areaPercent === 33
    ? t('Danmaku.areaThird')
    : t('Danmaku.areaValue', { percent: prefs.areaPercent })

  const corpusCapBytes = prefs.corpusMaxKb * 1024
  const corpusUsedBytes = corpus?.totalBytes ?? 0
  const corpusRatio = Math.min(100, Math.round((corpusUsedBytes / Math.max(1, corpusCapBytes)) * 100))
  const corpusAtCap = corpusUsedBytes >= corpusCapBytes

  const resolvedRoute = status?.route ?? null
  const resolvedTargetName = resolvedRoute
    ? (resolvedRoute.providerName ?? agentLabel(resolvedRoute.agent))
    : null
  const resolvedModelDisplay = resolvedRoute?.modelLabel ?? resolvedRoute?.model ?? null
  const routeBadgeText = resolvedRoute && resolvedTargetName
    ? routeValue === 'auto'
      ? resolvedModelDisplay
        ? t('Danmaku.routeMatchedAuto', { target: resolvedTargetName, model: resolvedModelDisplay })
        : t('Danmaku.routeMatchedAutoDefault', { target: resolvedTargetName })
      : resolvedModelDisplay
        ? t('Danmaku.routeMatchedSelected', { target: resolvedTargetName, model: resolvedModelDisplay })
        : t('Danmaku.routeMatchedAutoDefault', { target: resolvedTargetName })
    : status !== null
      ? t('Danmaku.routeMatchedUnavailable')
      : null

  const usage = status?.usage ?? null
  const lastModelName = usage?.lastModelLabel ?? usage?.lastModel ?? null
  const lastModelLabel = lastModelName
    ? (usage?.lastAgent ? `${agentLabel(usage.lastAgent)} · ${lastModelName}` : lastModelName)
    : null

  return (
    <>
      <section className="danmaku-preview-card" aria-label={t('Danmaku.previewTitle')}>
        <div className="danmaku-preview-head">
          <h3 className="danmaku-preview-title">
            <DanmakuIcon />
            {t('Danmaku.previewTitle')}
          </h3>
          <div className="danmaku-preview-actions">
            <button type="button" className="button ghost" onClick={() => fireSample('chatter')}>{t('Danmaku.previewChatter')}</button>
            <button type="button" className="button ghost" onClick={() => fireSample('progress')}>{t('Danmaku.previewProgress')}</button>
            <button type="button" className="button ghost" onClick={() => fireSample('highlight')}>{t('Danmaku.previewHighlight')}</button>
            <button type="button" className="button ghost" onClick={() => fireSample('spotlight')}>{t('Danmaku.previewSpotlight')}</button>
            <button type="button" className="button ghost" onClick={() => fireSample('milestone')}>{t('Danmaku.previewMilestone')}</button>
            <button type="button" className="button ghost" onClick={() => fireSample('alert')}>{t('Danmaku.previewAlert')}</button>
            <button type="button" className="button ghost" onClick={() => previewRef.current?.clear()}>{t('Danmaku.previewClear')}</button>
          </div>
        </div>
        <div className="danmaku-preview-canvas">
          <div className="danmaku-preview-backdrop" aria-hidden="true">
            <div className="danmaku-preview-line" style={{ width: '44%' }} />
            <div className="danmaku-preview-line" style={{ width: '68%' }} />
            <div className="danmaku-preview-code">
              <div className="danmaku-preview-line" style={{ width: '56%' }} />
              <div className="danmaku-preview-line" style={{ width: '78%' }} />
              <div className="danmaku-preview-line" style={{ width: '40%' }} />
            </div>
          </div>
          <div className="danmaku-preview-zone" style={{ height: `${prefs.areaPercent}%` }}>
            <span className="danmaku-preview-zone-tag">{areaLabel}</span>
          </div>
          <DanmakuStage
            ref={previewRef}
            areaPercent={prefs.areaPercent}
            maxVisible={prefs.maxVisible}
            fontSize={prefs.fontSize}
            sizePreset={prefs.sizePreset}
            opacity={prefs.opacity}
            speed={prefs.speed}
            reduced={reduced}
            contained
          />
        </div>
      </section>

      <SettingsGroup>
        <SettingsRow
          label={t('Danmaku.enable')}
          description={t('Danmaku.enableDescription')}
          control={(labelId) => (
            <Toggle labelId={labelId} checked={prefs.enabled} onChange={(enabled) => patch({ enabled, paused: false })} />
          )}
        />
        <SettingsRow
          label={t('Danmaku.scope')}
          description={t('Danmaku.scopeDescription')}
          control={(labelId) => (
            <Segmented<DanmakuScope>
              labelId={labelId}
              value={prefs.scope}
              options={[
                { value: 'current', label: t('Danmaku.scopeCurrent') },
                { value: 'global', label: t('Danmaku.scopeGlobal') }
              ]}
              onChange={(scope) => patch({ scope })}
            />
          )}
        />
        <SettingsRow
          label={t('Danmaku.tone')}
          description={t('Danmaku.toneDescription')}
          control={(labelId) => (
            <Segmented
              labelId={labelId}
              value={prefs.tone}
              options={[
                { value: 'roast', label: t('Danmaku.toneRoast') },
                { value: 'encourage', label: t('Danmaku.toneEncourage') },
                { value: 'custom', label: t('Danmaku.toneCustom') }
              ]}
              onChange={(tone) => {
                patch({ tone })
                setTimeout(() => fireSample('spotlight'), 60)
              }}
            />
          )}
        />
        {prefs.tone === 'custom' && (
          <div className="danmaku-custom-editor">
            <label className="settings-row-label" htmlFor="danmaku-custom-prompt">{t('Danmaku.customPrompt')}</label>
            <textarea
              id="danmaku-custom-prompt"
              className="input"
              maxLength={MAX_DANMAKU_CUSTOM_PROMPT}
              value={prefs.customPrompt}
              placeholder={t('Danmaku.customPromptPlaceholder')}
              onChange={(event) => patch({ customPrompt: event.target.value })}
            />
            <div className="danmaku-preset-row">
              <span className="danmaku-preset-label">{t('Danmaku.customPresets')}</span>
              {CUSTOM_PERSONA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="danmaku-preset-chip"
                  onClick={() => patch({ customPrompt: locale === 'en' ? preset.prompt.en : preset.prompt.zh })}
                >
                  {locale === 'en' ? preset.label.en : preset.label.zh}
                </button>
              ))}
            </div>
          </div>
        )}
      </SettingsGroup>

      <section className="settings-subsection" aria-labelledby={skinLabelId}>
        <h3 id={skinLabelId} className="settings-subsection-title">
          <SparkIcon />
          {t('Danmaku.skinTitle')}
        </h3>
        <div className="danmaku-skin-grid" role="radiogroup" aria-labelledby={skinLabelId}>
          {skinCards.map((card) => (
            <button
              key={card.id}
              type="button"
              role="radio"
              aria-checked={prefs.skin === card.id}
              className="danmaku-skin-card"
              onClick={() => patch({ skin: card.id })}
            >
              <span className="danmaku-skin-swatch" aria-hidden="true">
                {card.chips.map((chip) => (
                  <span key={chip} className="danmaku-swatch-chip" data-chip={chip}>
                    {chip === 'glass' ? 'Glass' : chip === 'neon' ? 'NEON' : chip === 'cinema' ? 'Aa 炫' : 'POP!'}
                  </span>
                ))}
              </span>
              <span className="danmaku-skin-name">
                <span>{card.name}</span>
                <span className="danmaku-skin-check" aria-hidden="true">{prefs.skin === card.id ? '✓' : ''}</span>
              </span>
              <span className="danmaku-skin-desc">{card.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <SettingsGroup title={t('Danmaku.layoutGroup')}>
        <SettingsRow
          label={t('Danmaku.areaPercent')}
          description={t('Danmaku.areaDescription')}
          control={(labelId) => (
            <span className="danmaku-slider-control">
              <input
                type="range"
                min={20}
                max={90}
                step={1}
                value={prefs.areaPercent}
                aria-labelledby={labelId}
                onChange={(e) => patch({ areaPercent: Number(e.target.value) })}
              />
              <output>{areaLabel}</output>
            </span>
          )}
        />
        <SettingsRow
          label={t('Danmaku.maxVisible')}
          description={t('Danmaku.maxVisibleDescription')}
          control={(labelId) => (
            <span className="danmaku-slider-control">
              <input
                type="range"
                min={2}
                max={24}
                step={1}
                value={prefs.maxVisible}
                aria-labelledby={labelId}
                onChange={(e) => patch({ maxVisible: Number(e.target.value) })}
              />
              <output>{t('Danmaku.maxVisibleUnit', { count: prefs.maxVisible })}</output>
            </span>
          )}
        />
        <SettingsRow
          label={t('Danmaku.density')}
          description={t('Danmaku.densityDescription')}
          control={(labelId) => (
            <Segmented<DanmakuDensity>
              labelId={labelId}
              value={prefs.density}
              options={[
                { value: 'quiet', label: t('Danmaku.densityQuiet') },
                { value: 'medium', label: t('Danmaku.densityMedium') },
                { value: 'lively', label: t('Danmaku.densityLively') },
                { value: 'flood', label: t('Danmaku.densityFlood') }
              ]}
              onChange={(density) => patch({ density })}
            />
          )}
        />
        <SettingsRow
          label={t('Danmaku.sizePreset')}
          description={t('Danmaku.sizePresetDescription')}
          control={(labelId) => (
            <Segmented<DanmakuSizePreset>
              labelId={labelId}
              value={prefs.sizePreset}
              options={[
                { value: 'mixed', label: t('Danmaku.sizeMixed') },
                { value: 'sm', label: t('Danmaku.sizeSm') },
                { value: 'md', label: t('Danmaku.sizeMd') },
                { value: 'lg', label: t('Danmaku.sizeLg') },
                { value: 'xl', label: t('Danmaku.sizeXl') }
              ]}
              onChange={(sizePreset) => patch({ sizePreset })}
            />
          )}
        />
        <SettingsRow
          label={t('Danmaku.fontSize')}
          control={(labelId) => (
            <span className="danmaku-slider-control">
              <input
                type="range"
                min={12}
                max={28}
                step={1}
                value={prefs.fontSize}
                aria-labelledby={labelId}
                onChange={(e) => patch({ fontSize: Number(e.target.value) })}
              />
              <output>{prefs.fontSize} px</output>
            </span>
          )}
        />
        <SettingsRow
          label={t('Danmaku.opacity')}
          control={(labelId) => (
            <span className="danmaku-slider-control">
              <input
                type="range"
                min={40}
                max={100}
                step={2}
                value={prefs.opacity}
                aria-labelledby={labelId}
                onChange={(e) => patch({ opacity: Number(e.target.value) })}
              />
              <output>{prefs.opacity}%</output>
            </span>
          )}
        />
        <SettingsRow
          label={t('Danmaku.speed')}
          control={(labelId) => (
            <span className="danmaku-slider-control">
              <input
                type="range"
                min={60}
                max={170}
                step={10}
                value={prefs.speed}
                aria-labelledby={labelId}
                onChange={(e) => patch({ speed: Number(e.target.value) })}
              />
              <output>{(prefs.speed / 100).toFixed(1)}×</output>
            </span>
          )}
        />
      </SettingsGroup>

      <SettingsGroup title={t('Danmaku.aiGroup')}>
        <SettingsRow
          label={t('Danmaku.source')}
          description={aiSupported ? t('Danmaku.sourceDescription') : t('Danmaku.aiUnavailable')}
          control={(labelId) => (
            <Segmented<DanmakuSource>
              labelId={labelId}
              value={aiSupported ? prefs.source : 'local'}
              options={[
                { value: 'local', label: t('Danmaku.sourceLocal') },
                { value: 'hybrid', label: t('Danmaku.sourceHybrid') },
                { value: 'ai', label: t('Danmaku.sourceAi') }
              ]}
              onChange={(source) => patch({ source })}
            />
          )}
        />
        {aiSupported && prefs.source !== 'local' && (
          <>
            <SettingsRow
              label={t('Danmaku.route')}
              description={
                <>
                  <span>{t('Danmaku.routeDescription')}</span>
                  {routeBadgeText && (
                    <div>
                      <span className="danmaku-route-resolved" data-missing={!resolvedRoute ? 'true' : undefined}>
                        {resolvedRoute && <AgentIcon agent={resolvedRoute.agent} />}
                        <span className="danmaku-route-resolved-text">{routeBadgeText}</span>
                      </span>
                    </div>
                  )}
                </>
              }
              control={(labelId) => (
                <span className="danmaku-route-controls">
                  <ChatPicker
                    id={labelId}
                    label={t('Danmaku.route')}
                    value={routeValue}
                    placeholder={t('Danmaku.routeAuto')}
                    options={routeOptions}
                    placement="below"
                    align="end"
                    onChange={onRouteChange}
                  />
                  {modelOptions.length > 0 && (
                    <ChatPicker
                      label={t('Danmaku.routeModelLabel')}
                      value={prefs.model}
                      placeholder={modelOptions[0]?.label ?? t('ChatPicker.defaultModel')}
                      options={modelOptions}
                      placement="below"
                      align="end"
                      onChange={(model) => patch({ model })}
                    />
                  )}
                </span>
              )}
            />
            <SettingsRow
              label={t('Danmaku.hourlyLimit')}
              description={t('Danmaku.hourlyLimitDescription', { used: usedThisHour, limit: prefs.hourlyAiLimit })}
              control={(labelId) => (
                <Stepper
                  labelId={labelId}
                  value={prefs.hourlyAiLimit}
                  min={5}
                  max={60}
                  step={5}
                  unit="/h"
                  onChange={(hourlyAiLimit) => patch({ hourlyAiLimit })}
                />
              )}
            />
          </>
        )}
        {aiSupported && (
          <>
            <SettingsRow
              label={t('Danmaku.tokenUsage')}
              description={
                <>
                  <span>
                    {!usage || (usage.requests === 0 && usage.failedRequests === 0)
                      ? t('Danmaku.tokenUsageEmpty')
                      : usage.requests === 0
                        ? t('Danmaku.tokenUsageFailedOnly', { failed: usage.failedRequests })
                        : usage.measuredRequests > 0
                          ? t('Danmaku.tokenUsageSummary', {
                            total: tokens(usage.totalTokens),
                            input: tokens(usage.inputTokens),
                            output: tokens(usage.outputTokens),
                            requests: usage.requests,
                            today: tokens(usage.todayTokens),
                            todayRequests: usage.todayRequests
                          })
                          : t('Danmaku.tokenUsageUnmeasured', {
                            requests: usage.requests,
                            todayRequests: usage.todayRequests
                          })}
                  </span>
                  {usage && (usage.costUsd !== null || lastModelLabel || (usage.requests > 0 && usage.failedRequests > 0)) && (
                    <div className="danmaku-usage-meta">
                      {usage.requests > 0 && usage.failedRequests > 0 && (
                        <span>{t('Danmaku.tokenUsageFailedCount', { failed: usage.failedRequests })}</span>
                      )}
                      {usage.costUsd !== null && (
                        <span>{t('Danmaku.tokenUsageCost', { cost: dollars(usage.costUsd) })}</span>
                      )}
                      {lastModelLabel && (
                        <span>{t('Danmaku.tokenUsageLastModel', { model: lastModelLabel })}</span>
                      )}
                    </div>
                  )}
                </>
              }
              control={() => (
                <span className="danmaku-corpus-actions">
                  <span className="danmaku-usage-badge">
                    {t('Danmaku.tokenUsageBadge', { tokens: tokens(usage?.totalTokens ?? 0) })}
                  </span>
                  <button type="button" className="button ghost" disabled={statusBusy} onClick={() => void refreshStatus()}>
                    {t('Danmaku.corpusRefresh')}
                  </button>
                </span>
              )}
            />
            <SettingsRow
              label={t('Danmaku.corpusSize')}
              description={
                <>
                  <span>
                    {corpus && corpus.totalLines > 0
                      ? t('Danmaku.corpusSummary', {
                        size: formatBytes(corpusUsedBytes),
                        limit: formatBytes(corpusCapBytes),
                        count: corpus.totalLines,
                        roast: corpus.byTone.roast,
                        encourage: corpus.byTone.encourage,
                        custom: corpus.byTone.custom
                      })
                      : t('Danmaku.corpusEmpty', {
                        size: formatBytes(corpusUsedBytes),
                        limit: formatBytes(corpusCapBytes)
                      })}
                  </span>
                  <div className="danmaku-corpus-meter" aria-hidden="true">
                    <div
                      className="danmaku-corpus-meter-fill"
                      data-full={corpusAtCap ? 'true' : undefined}
                      style={{ width: `${corpusRatio}%` }}
                    />
                  </div>
                  {corpus?.dir && <p className="danmaku-corpus-path">{corpus.dir}</p>}
                  {corpusAtCap && prefs.corpusPolicy === 'stop-ai' && (
                    <p className="danmaku-corpus-notice">{t('Danmaku.corpusStoppedNotice')}</p>
                  )}
                </>
              }
              control={() => (
                <span className="danmaku-corpus-actions">
                  <button type="button" className="button ghost" disabled={corpusBusy} onClick={() => void refreshCorpus()}>
                    {t('Danmaku.corpusRefresh')}
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    disabled={corpusBusy || !corpus || corpus.totalLines === 0}
                    onClick={() => void handleClearCorpus()}
                  >
                    {t('Danmaku.corpusClear')}
                  </button>
                </span>
              )}
            />
            <SettingsRow
              label={t('Danmaku.corpusCap')}
              description={t('Danmaku.corpusCapDescription')}
              control={(labelId) => (
                <select
                  aria-labelledby={labelId}
                  className="input"
                  value={String(prefs.corpusMaxKb)}
                  onChange={(e) => patch({ corpusMaxKb: Number(e.target.value) })}
                >
                  {CORPUS_CAP_PRESETS_KB.map((kb) => (
                    <option key={kb} value={String(kb)}>
                      {formatBytes(kb * 1024)}
                    </option>
                  ))}
                </select>
              )}
            />
            <SettingsRow
              label={t('Danmaku.corpusPolicy')}
              description={t('Danmaku.corpusPolicyDescription')}
              control={(labelId) => (
                <Segmented<DanmakuCorpusPolicy>
                  labelId={labelId}
                  value={prefs.corpusPolicy}
                  options={[
                    { value: 'auto-clean', label: t('Danmaku.corpusPolicyAutoClean') },
                    { value: 'stop-ai', label: t('Danmaku.corpusPolicyStopAi') }
                  ]}
                  onChange={(corpusPolicy) => patch({ corpusPolicy })}
                />
              )}
            />
          </>
        )}
      </SettingsGroup>

      <div className="danmaku-footer-actions">
        <button
          type="button"
          className="button ghost"
          onClick={() => setPreference('danmaku', { ...DEFAULT_DANMAKU_PREFERENCES, enabled: prefs.enabled })}
        >
          {t('Danmaku.resetDefaults')}
        </button>
      </div>
    </>
  )
}
