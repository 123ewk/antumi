import { describe, expect, it } from 'vitest'
import { MOBILE_METHODS, MOBILE_NOTIFICATIONS } from './mobile-access'
import { CORE_FEATURES, isRpcMethod, rpcSchemas } from './rpc'
import { WebFrameRequest, webMayCall, webMayHear, WebOrigin, webSignInCode, webSignInUrl } from './web-access'

const methods = Object.keys(rpcSchemas).filter(isRpcMethod)

describe('what a signed-in browser may call', () => {
  it('refuses every method about who can reach this computer but those listed', () => {
    const remote = methods.filter((method) => /^(?:web|mobile|wechatRemote)\./.test(method))
    expect(remote).toEqual(expect.arrayContaining(['web.beginSignIn', 'web.setEnabled', 'web.provideFiles', 'mobile.beginPairing', 'mobile.confirmPairing', 'mobile.status', 'wechatRemote.beginPairing']))
    expect(remote.filter(webMayCall).sort()).toEqual(['mobile.draftCompletions', 'mobile.projectFolders', 'web.revoke', 'web.status'])
  })

  it('lets it do what the desktop does otherwise', () => {
    for (const method of methods) if (!/^(?:web|mobile|wechatRemote)\./.test(method)) expect(webMayCall(method), method).toBe(true)
  })

  it('withholds what carries a pairing code', () => {
    expect(webMayHear('mobile.changed')).toBe(false)
    expect(webMayHear('wechatRemote.changed')).toBe(false)
    expect(webMayHear('web.changed')).toBe(true)
    expect(webMayHear('conversations.changed')).toBe(true)
  })

  it('is no phone\'s business', () => {
    expect(Object.keys(MOBILE_METHODS).filter((method) => method.startsWith('web.'))).toEqual([])
    expect([...MOBILE_NOTIFICATIONS].filter((name) => name.startsWith('web.'))).toEqual([])
    expect(CORE_FEATURES).toContain('web-access')
  })
})

describe('web addresses', () => {
  it('takes https origins alone', () => {
    expect(WebOrigin.parse(' https://Antumi.Example.com/ ')).toBe('https://antumi.example.com')
    expect(WebOrigin.parse('https://a.ts.net:8443')).toBe('https://a.ts.net:8443')
    for (const bad of ['http://a.example', 'https://a.example/path', 'https://u:p@a.example', 'https://a.example/?q', 'a.example', '']) expect(WebOrigin.safeParse(bad).success, bad).toBe(false)
  })

  it('carries the sign-in code in the fragment', () => {
    const url = webSignInUrl('http://localhost:7840', 'a+b/c')
    expect(new URL(url).search).toBe('')
    expect(webSignInCode(new URL(url).hash)).toBe('a+b/c')
    expect(webSignInCode('#sign-in=')).toBeNull()
    expect(webSignInCode('#sign-in=%')).toBeNull()
    expect(webSignInCode('#other')).toBeNull()
  })

  it('tells a plugin page\'s files from the page that asks', () => {
    const pageId = '11111111-1111-4111-8111-111111111111'
    expect(WebFrameRequest.safeParse({ kind: 'plugin', pageId, page: { version: '1.0.0', entry: 'index.html', files: [{ path: 'index.html', base64: '' }] } }).success).toBe(true)
    expect(WebFrameRequest.safeParse({ kind: 'document', pageId: 'mine', document: '' }).success).toBe(false)
  })
})
