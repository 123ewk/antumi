import { useCallback, useEffect, useRef } from 'react'
import { useBackgroundRest } from '../background-rest'
import {
  generateDanmaku,
  loadDanmakuCorpus,
  openConversationTarget,
  selectDiscussion,
  selectTask,
  useCore,
  useDanmakuSupported
} from '../core-store'
import { DanmakuActivityTracker, type DanmakuActivity, type DanmakuCoreSlice, type DanmakuJumpTarget } from '../danmaku-events'
import { DanmakuScheduler } from '../danmaku-scheduler'
import { useLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { hideReason } from '../pet-yield'
import { DanmakuStage, type DanmakuStageHandle } from './DanmakuStage'

function navigateToTarget(target: DanmakuJumpTarget): void {
  if (target.kind === 'task') {
    const task = useCore.getState().tasks[target.id]
    selectTask(target.id, task?.conversationId ? 'chat' : 'detail')
    return
  }
  if (target.kind === 'discussion') {
    selectDiscussion(target.id)
    return
  }
  openConversationTarget(target.id)
}

function ActiveDanmaku() {
  const prefs = usePreferences((s) => s.danmaku)
  const splitPanes = usePreferences((s) => s.splitPanes)
  const section = useCore((s) => s.section)
  const selectedId = useCore((s) => s.selectedId)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const selectedDiscussionId = useCore((s) => s.selectedDiscussionId)
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const squadRuns = useCore((s) => s.squadRuns)
  const discussions = useCore((s) => s.discussions)
  const locale = useLocale((s) => s.locale)
  const aiSupported = useDanmakuSupported()
  const reduced = useReducedMotion()

  const stageRef = useRef<DanmakuStageHandle>(null)
  const trackerRef = useRef(new DanmakuActivityTracker())
  const runningRef = useRef<DanmakuActivity[]>([])
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const localeRef = useRef(locale)
  localeRef.current = locale
  const aiSupportedRef = useRef(aiSupported)
  aiSupportedRef.current = aiSupported

  const schedulerRef = useRef<DanmakuScheduler | null>(null)
  if (!schedulerRef.current) {
    schedulerRef.current = new DanmakuScheduler({
      requestAi: (params) => generateDanmaku(params),
      aiSupported: () => aiSupportedRef.current
    })
  }

  // Re-skin currently visible items immediately when user switches skin mode.
  const prevSkinRef = useRef(prefs.skin)
  useEffect(() => {
    if (prevSkinRef.current !== prefs.skin) {
      prevSkinRef.current = prefs.skin
      stageRef.current?.reskin(prefs.skin)
    }
  }, [prefs.skin])

  // Clear queued stale commentary if tone or scope changes so new settings feel instantaneous.
  const prevToneScopeRef = useRef(`${prefs.tone}:${prefs.scope}`)
  useEffect(() => {
    const sig = `${prefs.tone}:${prefs.scope}`
    if (prevToneScopeRef.current !== sig) {
      prevToneScopeRef.current = sig
      schedulerRef.current?.clear()
      trackerRef.current.reset()
    }
  }, [prefs.tone, prefs.scope])

  // Observe activity deltas whenever core state updates.
  useEffect(() => {
    const slice: DanmakuCoreSlice = {
      section,
      selectedId,
      selectedConversationId,
      selectedDiscussionId,
      splitPanes,
      tasks,
      conversations,
      squadRuns,
      discussions
    }
    const { events, running } = trackerRef.current.observe(slice, prefs.scope)
    runningRef.current = running
    if (events.length === 0) return
    if (useBackgroundRest.getState().resting || hideReason(document) !== null) return
    schedulerRef.current?.handleEvents(events, running, prefsRef.current, localeRef.current)
  }, [section, selectedId, selectedConversationId, selectedDiscussionId, splitPanes, tasks, conversations, squadRuns, discussions, prefs.scope])

  // Load previously persisted AI corpus lines from ~/.antumi/danmaku so local playback reuses them.
  useEffect(() => {
    if (!aiSupported) return
    let alive = true
    void loadDanmakuCorpus({ limit: 300 }).then((info) => {
      if (alive && info) schedulerRef.current?.hydrateCorpus(info.entries, true)
    })
    return () => { alive = false }
  }, [aiSupported])

  // Periodic drain loop: strictly pauses while resting, paused, or occluded by a dialog/menu.
  useEffect(() => {
    const timer = setInterval(() => {
      const stage = stageRef.current
      const scheduler = schedulerRef.current
      const currentPrefs = prefsRef.current
      if (!stage || !scheduler || !currentPrefs.enabled || currentPrefs.paused) return
      if (useBackgroundRest.getState().resting || hideReason(document) !== null) return

      const item = scheduler.tick(
        runningRef.current,
        (key) => trackerRef.current.recentDoneFor(key),
        currentPrefs,
        localeRef.current,
        stage.visibleCount()
      )
      if (item) stage.push(item)
    }, 300)
    return () => clearInterval(timer)
  }, [])

  const onJump = useCallback((target: DanmakuJumpTarget) => {
    navigateToTarget(target)
  }, [])

  return (
    <DanmakuStage
      ref={stageRef}
      areaPercent={prefs.areaPercent}
      maxVisible={prefs.maxVisible}
      fontSize={prefs.fontSize}
      sizePreset={prefs.sizePreset}
      opacity={prefs.opacity}
      speed={prefs.speed}
      paused={prefs.paused}
      reduced={reduced}
      onJump={onJump}
    />
  )
}

// Mounts nothing (zero subscriptions, zero timers, zero RPC) while danmaku is off or settings/setup is open.
export function AppDanmaku() {
  const enabled = usePreferences((s) => s.danmaku.enabled)
  const settingsOpen = useCore((s) => s.settingsOpen)
  const guiding = usePreferences((s) => s.setup.status === 'active')
  if (!enabled || settingsOpen || guiding) return null
  return <ActiveDanmaku />
}
