import { expect, it } from 'vitest'
import { lessonLinks } from './wiki-lessons'

it('lists symptoms from published pages newest first and filters individual problems', () => {
  const page = { pageId: 'modules/auth', title: '会话管理', status: 'fresh' as const,
    updatedAt: 1, lessonSymptoms: ['登录反复跳转', '旧请求覆盖新状态'] }
  const pages = [
    page, { ...page, status: 'archived' as const }, { ...page, status: 'empty' as const },
    { ...page, pageId: 'flows/save', updatedAt: 2, lessonSymptoms: ['刷新后页面重现'] }
  ]
  expect(lessonLinks(pages, '').map(link => link.symptom)).toEqual(['刷新后页面重现', '登录反复跳转', '旧请求覆盖新状态'])
  expect(lessonLinks(pages, '跳转')).toEqual([{ page, symptom: '登录反复跳转' }])
  expect(lessonLinks(pages, '不存在')).toEqual([])
})
