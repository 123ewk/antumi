import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { pluginRunsWhen, scheduleText } from './plugin-events-view'

afterEach(() => setLocale('zh-CN'))

describe('when a plugin runs', () => {
  it('says its events and schedules in words, events first', () => {
    expect(pluginRunsWhen({ events: ['task.statusChanged'], schedules: [{ id: 'sync', every: 30 }] })).toBe('任务状态变化时、每 30 分钟')
    setLocale('en')
    expect(pluginRunsWhen({ events: ['task.created', 'turn.ended'], schedules: [] })).toBe('when a task is created, when a turn ends')
  })

  it('says nothing for a plugin that never runs by itself', () => {
    expect(pluginRunsWhen({})).toBeNull()
  })

  it('reads an interval in the largest whole unit, and a cron as it is', () => {
    expect(scheduleText({ id: 'a', every: 5 })).toBe('每 5 分钟')
    expect(scheduleText({ id: 'a', every: 120 })).toBe('每 2 小时')
    expect(scheduleText({ id: 'a', every: 1440 })).toBe('每天')
    expect(scheduleText({ id: 'a', every: 2880 })).toBe('每 2 天')
    expect(scheduleText({ id: 'a', cron: '0 9 * * 1' })).toBe('按计划 0 9 * * 1')
    setLocale('en')
    expect(scheduleText({ id: 'a', every: 1 + 59 })).toBe('every hour')
    expect(scheduleText({ id: 'a', every: 45 })).toBe('every 45 minutes')
  })
})
