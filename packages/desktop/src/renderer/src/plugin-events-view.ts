import type { PluginEventName, PluginInfo, PluginSchedule } from '@antumi/protocol'
import { t, type MessageKey } from './i18n'

const EVENT_TEXT = {
  'task.created': 'PluginEvents.taskCreated',
  'task.deleted': 'PluginEvents.taskDeleted',
  'task.statusChanged': 'PluginEvents.taskStatusChanged',
  'conversation.created': 'PluginEvents.conversationCreated',
  'conversation.archived': 'PluginEvents.conversationArchived',
  'turn.ended': 'PluginEvents.turnEnded',
  'request.waiting': 'PluginEvents.requestWaiting',
  'pullRequest.changed': 'PluginEvents.pullRequestChanged',
  'source.itemArrived': 'PluginEvents.sourceItemArrived',
  'source.commentArrived': 'PluginEvents.sourceCommentArrived',
  'quota.alert': 'PluginEvents.quotaAlert',
  'plugin.installed': 'PluginEvents.installed',
  'plugin.updated': 'PluginEvents.updated',
  'plugin.uninstalling': 'PluginEvents.uninstalling'
} as const satisfies Record<PluginEventName, MessageKey>

export const eventText = (name: PluginEventName): string => t(EVENT_TEXT[name])

export function scheduleText(schedule: PluginSchedule): string {
  if ('cron' in schedule) return t('PluginEvents.cron', { expression: schedule.cron })
  const { every } = schedule
  if (every % 1440 === 0) return every === 1440 ? t('PluginEvents.everyDay') : t('PluginEvents.everyDays', { count: every / 1440 })
  if (every === 60) return t('PluginEvents.everyHour')
  if (every % 60 === 0) return t('PluginEvents.everyHours', { count: every / 60 })
  return t('PluginEvents.everyMinutes', { count: every })
}

// When the plugin runs on its own, in plain words, one line each; none when it never does.
export function pluginRunsLines(plugin: Pick<PluginInfo, 'events' | 'schedules'>): string[] {
  return [...(plugin.events ?? []).map(eventText), ...(plugin.schedules ?? []).map(scheduleText)]
}

export function pluginRunsWhen(plugin: Pick<PluginInfo, 'events' | 'schedules'>): string | null {
  const lines = pluginRunsLines(plugin)
  return lines.length > 0 ? lines.join(t('PluginEvents.separator')) : null
}
