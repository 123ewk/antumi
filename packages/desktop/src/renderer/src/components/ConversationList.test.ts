import { isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { PROJECT_COLORS } from '../project-colors'
import { MenuItem, MenuRadioItem, MenuSubmenu } from './ContextMenu'
import { metaProjects, ProjectContextMenu } from './ConversationList'
import { referenceOnly, referenceProjectNames } from './ProjectPicker'

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: <T>(initial: T) => [initial, vi.fn()] }
})

vi.mock('../preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../preferences')>()
  return {
    ...actual,
    usePreferences: Object.assign(
      <T>(selector: (state: ReturnType<typeof actual.usePreferences.getState>) => T) => selector(actual.usePreferences.getState()),
      actual.usePreferences
    )
  }
})

function collect(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
  } else if (isValidElement<{ children?: ReactNode }>(node)) {
    out.push(node)
    collect(node.props.children, out)
  }
  return out
}

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState(usePreferences.getInitialState(), true)
})

describe('metaProjects', () => {
  it('leaves the primary project to its heading, naming only the others it reaches', () => {
    expect(metaProjects(['/code/antumi', '/code/orca', '/code/multica'], true)).toBe('+orca、multica')
    expect(metaProjects(['/code/antumi'], true)).toBeNull()
    expect(metaProjects([], true)).toBeNull()
    expect(metaProjects(['/code/antumi', '/code/orca'], false)).toBe('antumi、orca')
    expect(metaProjects([], false)).toBe('无项目')
  })

  it('names the projects it only reads when it has none of its own', () => {
    expect(metaProjects([], false, ['/code/antumi', '/code/orca'])).toBe('参考：antumi、orca')
    expect(metaProjects([], true, ['/code/antumi'])).toBe('参考：antumi')
    // A project of its own still goes first; its references sit among its projects already.
    expect(metaProjects(['/code/antumi', '/code/orca'], false, ['/code/orca'])).toBe('antumi、orca')
    expect(metaProjects([], false, [])).toBe('无项目')
  })
})

describe('referenceOnly', () => {
  it('is the references of a conversation with no project, and nothing otherwise', () => {
    expect(referenceOnly({ projectPaths: [], referencePaths: ['/code/antumi'] })).toEqual(['/code/antumi'])
    expect(referenceOnly({ projectPaths: [] })).toEqual([])
    expect(referenceOnly({ projectPaths: ['/code/antumi', '/code/orca'], referencePaths: ['/code/orca'] })).toEqual([])
  })

  it('shortens a long list for a header', () => {
    expect(referenceProjectNames(['/a/app', '/a/web', '/a/docs'], false)).toBe('参考：app +2')
    expect(referenceProjectNames(['/a/app'], false)).toBe('参考：app')
  })
})

describe('ProjectContextMenu', () => {
  it('offers project color choices alongside rename and updates preferences immediately', () => {
    const onRename = vi.fn()
    const onClose = vi.fn()
    const render = () => ProjectContextMenu({ path: '/code/antumi/', at: { x: 10, y: 20 }, onRename, onClose })

    const items = collect(render())
    const rename = items.find((node): node is ReactElement<ComponentProps<typeof MenuItem>> => node.type === MenuItem)
    const submenu = items.find((node): node is ReactElement<ComponentProps<typeof MenuSubmenu>> => node.type === MenuSubmenu)
    const radios = items.filter((node): node is ReactElement<ComponentProps<typeof MenuRadioItem>> => node.type === MenuRadioItem)

    expect(rename?.props.label).toBe('重命名项目')
    expect(submenu?.props.label).toBe('项目颜色')
    expect(submenu?.props.value).toBe('默认颜色')
    expect(radios).toHaveLength(PROJECT_COLORS.length + 1)
    expect(radios[0]?.props.label).toBe('默认颜色')
    expect(radios[0]?.props.checked).toBe(true)

    const purple = radios.find((node) => node.props.label === '紫色')
    purple?.props.onSelect()
    expect(usePreferences.getState().projectColors).toEqual({ '/code/antumi': 'purple' })
    expect(onClose).toHaveBeenCalledTimes(1)

    const updated = collect(render())
    const updatedSubmenu = updated.find((node): node is ReactElement<ComponentProps<typeof MenuSubmenu>> => node.type === MenuSubmenu)
    const updatedRadios = updated.filter((node): node is ReactElement<ComponentProps<typeof MenuRadioItem>> => node.type === MenuRadioItem)
    expect(updatedSubmenu?.props.value).toBe('紫色')
    expect(updatedRadios.find((node) => node.props.label === '紫色')?.props.checked).toBe(true)

    updatedRadios[0]?.props.onSelect()
    expect(usePreferences.getState().projectColors).toEqual({})
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
