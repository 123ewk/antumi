import { describe, expect, it } from 'vitest'
import { metaProjects } from './ConversationList'
import { referenceOnly, referenceProjectNames } from './ProjectPicker'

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
