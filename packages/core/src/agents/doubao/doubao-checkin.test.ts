import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageFetchError } from '../../usage-source'
import {
  deviceEntropy,
  hasDoubaoCredentials,
  parseCookieJar,
  parseDeviceId,
  readDoubaoCliSession,
  sessionEntropy,
  unprotectDcsw1,
  type DoubaoCliSession
} from './doubao-auth'
import {
  attachDoubaoContext,
  doubaoCheckinAuth,
  doubaoCheckinStatus,
  doubaoClaimCheckin,
  type DoubaoHttpResponse
} from './doubao-checkin'
import { extractBdmsFromPak, resolveDoubaoDesktopConfig, type DoubaoDesktopConfig } from './doubao-desktop'
import { signDoubaoUrl } from './doubao-signer'
import { parseDoubaoQuotaSummary, readDoubaoUsage } from './doubao-usage'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-doubao-test-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function align4(buf: Buffer): Buffer {
  const pad = (4 - (buf.length % 4)) % 4
  return pad === 0 ? buf : Buffer.concat([buf, Buffer.alloc(pad)])
}

function encodeField(text: string): Buffer {
  const body = Buffer.from(text, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32LE(body.length, 0)
  return align4(Buffer.concat([len, body]))
}

function buildDataPackV5(resources: Array<{ id: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt32LE(5, 0)
  header.writeUInt16LE(resources.length, 8)
  const tableLen = (resources.length + 1) * 6
  const table = Buffer.alloc(tableLen)
  let offset = 12 + tableLen
  for (let i = 0; i < resources.length; i++) {
    const entry = resources[i]!
    table.writeUInt16LE(entry.id, i * 6)
    table.writeUInt32LE(offset, i * 6 + 2)
    offset += entry.data.length
  }
  table.writeUInt16LE(0, resources.length * 6)
  table.writeUInt32LE(offset, resources.length * 6 + 2)
  return Buffer.concat([header, table, ...resources.map((each) => each.data)])
}

function fakeSession(): DoubaoCliSession {
  return {
    userId: '1000012345',
    deviceId: '2000098765',
    cookies: { sessionid: 'sess-token-1', sid_tt: 'sid-1' },
    cookieHeader: 'sessionid=sess-token-1; sid_tt=sid-1',
    sessionToken: 'sess-token-1'
  }
}

function fakeDesktop(): DoubaoDesktopConfig {
  return {
    params: {
      aid: '582478',
      device_id: '3000011111',
      web_id: '4000022222',
      tea_uuid: '3000011111',
      fp: 'verify_3000011111',
      pc_version: '2.40.20',
      doubao_pc_version: '2.40.20',
      chromium_version: '147.0.7727.149',
      version_code: '20800'
    },
    userAgent: 'Mozilla/5.0 Chrome/147.0.0.0 SamanthaDoubao/2.40.20',
    chromiumMajor: '147',
    pcVersion: '2.40.20',
    sdkVersion: '1.0.1.20-alpha.08',
    sdkSource: '/* mock bdms */ window.bdms = { init() {} };'
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): DoubaoHttpResponse {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    status,
    headers: { get: (name) => map.get(name.toLowerCase()) ?? null },
    json: async () => body
  }
}

describe('Doubao CLI auth parsing', () => {
  it('parses aligned device and cookie jar payloads and rejects non-DCSW1 containers', async () => {
    const devPlain = Buffer.concat([Buffer.alloc(8), encodeField('2125777949191200')])
    expect(parseDeviceId(devPlain)).toBe('2125777949191200')

    const sessPlain = Buffer.concat([
      Buffer.alloc(4),
      encodeField('sessionid'),
      encodeField('tok-abc'),
      encodeField('.doubao.com'),
      encodeField('ttwid'),
      encodeField('tw-xyz'),
      encodeField('.doubao.com')
    ])
    expect(parseCookieJar(sessPlain)).toEqual({ sessionid: 'tok-abc', ttwid: 'tw-xyz' })
    await expect(unprotectDcsw1(Buffer.from('NOPE'), 'e', async (c) => c)).rejects.toThrow()
  })

  it('reads Windows CLI session via injected unprotect and returns unsupported-sign-in off Windows', async () => {
    const root = path.join(dir, 'doubao-cli-pc-login')
    mkdirSync(path.join(root, '1000012345'), { recursive: true })
    writeFileSync(path.join(root, 'account'), JSON.stringify({ format: 1, user_id: '1000012345' }))
    const devPlain = Buffer.concat([Buffer.alloc(8), encodeField('2000098765')])
    const sessPlain = Buffer.concat([encodeField('sessionid'), encodeField('sess-1'), encodeField('.doubao.com')])
    writeFileSync(path.join(root, 'device'), Buffer.concat([Buffer.from('DCSW1'), devPlain]))
    writeFileSync(path.join(root, '1000012345', 'session'), Buffer.concat([Buffer.from('DCSW1'), sessPlain]))

    expect(await hasDoubaoCredentials({ platform: 'win32', loginRoot: root })).toBe(true)
    expect(await hasDoubaoCredentials({ platform: 'win32', loginRoot: path.join(dir, 'missing') })).toBe(false)
    expect(await hasDoubaoCredentials({ platform: 'darwin', loginRoot: path.join(dir, 'missing') })).toBeNull()

    const entropies: string[] = []
    const session = await readDoubaoCliSession({
      platform: 'win32',
      loginRoot: root,
      unprotect: async (cipher, entropy) => {
        entropies.push(entropy)
        return cipher
      }
    })
    expect(entropies).toEqual([deviceEntropy(), sessionEntropy('2000098765', '1000012345')])
    expect(session).toMatchObject({ userId: '1000012345', deviceId: '2000098765', sessionToken: 'sess-1' })
    expect(await readDoubaoCliSession({ platform: 'darwin', loginRoot: root })).toBe('unsupported-sign-in')
  })
})

describe('Doubao desktop DataPack v5 extraction and param resolution', () => {
  it('extracts gzipped bdms.js from biz.pak manifest and resolves desktop params without hardcoded fallbacks', async () => {
    const appDir = path.join(dir, 'Application', 'app')
    const userDataDir = path.join(dir, 'User Data')
    const pakPath = path.join(appDir, 'local_webcontents', 'biz', 'biz.pak')
    mkdirSync(path.dirname(pakPath), { recursive: true })
    mkdirSync(path.join(userDataDir, 'sdk_storage', 'log'), { recursive: true })

    const sdkBody = '/* V 1.0.1.20-alpha.08 */ if(!window.bdms){window.bdms={init(){}};}'
    const manifest = Buffer.from(JSON.stringify({
      entries: [
        { id: 10, path: 'stable/1.0.0.46/bdms.js' },
        { id: 11, path: 'stable/1.0.1.20-alpha.08/bdms.js' }
      ]
    }))
    writeFileSync(pakPath, buildDataPackV5([
      { id: 1, data: manifest },
      { id: 10, data: gzipSync(Buffer.from('/* old */ window.bdms={};')) },
      { id: 11, data: gzipSync(Buffer.from(sdkBody)) }
    ]))
    writeFileSync(path.join(appDir, 'manifest.json'), JSON.stringify({ version: '2.41.5' }))
    writeFileSync(path.join(userDataDir, 'Last Version'), '148.0.1000.12')
    writeFileSync(path.join(userDataDir, 'Local State'), JSON.stringify({ aha: { device: { device_id: '9876543210123456' } } }))
    writeFileSync(
      path.join(userDataDir, 'sdk_storage', 'log', 'saman_frontend_2026.1221.0.log'),
      'req https://www.doubao.com/alice/user/launch?aid=582478&version_code=20900&device_id=9876543210123456&web_id=7777888899990000&pc_version=2.41.5'
    )

    const extracted = await extractBdmsFromPak(pakPath)
    expect(extracted).toEqual({ version: '1.0.1.20-alpha.08', source: sdkBody })

    const resolved = await resolveDoubaoDesktopConfig({ appDir, userDataDir, bizPakPath: pakPath })
    expect(resolved).toMatchObject({
      pcVersion: '2.41.5',
      chromiumMajor: '148',
      sdkVersion: '1.0.1.20-alpha.08',
      params: {
        device_id: '9876543210123456',
        web_id: '7777888899990000',
        version_code: '20900',
        fp: 'verify_9876543210123456'
      }
    })

    // Without Local State or client logs providing a real device_id, resolution must return null (never fabricate one).
    const emptyUserData = path.join(dir, 'Empty User Data')
    mkdirSync(emptyUserData, { recursive: true })
    expect(await resolveDoubaoDesktopConfig({ appDir, userDataDir: emptyUserData, bizPakPath: pakPath })).toBeNull()
  })
})

describe('Doubao isolated bdms signer', () => {
  it('runs the SDK in an isolated Node child process and returns the URL with a_bogus appended', async () => {
    const mockSdk = `
      window.bdms = {
        init() {
          const origOpen = XMLHttpRequest.prototype.open;
          const origSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open = function(m, u, a) { this.__u = u; this.__m = m; return origOpen.call(this, m, u, a); };
          XMLHttpRequest.prototype.send = function(b) {
            this._url = this.__u + '&a_bogus=signed_' + String(b).length;
            return origSend.call(this, b);
          };
        }
      };
    `
    const signed = await signDoubaoUrl({
      sdkSource: mockSdk,
      url: 'https://www.doubao.com/alice/ug/campaign/landing/checkin?aid=582478',
      body: '{"scene":"pc_incentive_task_mvp_v3"}',
      userAgent: 'Mozilla/5.0 Chrome/147.0.0.0 SamanthaDoubao/2.40.20'
    })
    expect(signed).toBe('https://www.doubao.com/alice/ug/campaign/landing/checkin?aid=582478&a_bogus=signed_36')
  })
})

describe('Doubao quota balance reading', () => {
  it('parses quota_remaining_amount and subscription display name', () => {
    const reading = parseDoubaoQuotaSummary({
      code: 0,
      data: {
        quota_remaining_amount: '9,865',
        current_subscription: { display: { product_name: '个人订阅', short_name: '免费体验' } }
      }
    })
    expect(reading).toEqual({
      signedIn: true,
      windows: [],
      plan: '免费体验',
      wallet: { balance: '9865', hasCredits: true, unlimited: false }
    })
  })

  it('returns signed-out when CLI session is missing and empty reading on unsupported platforms', async () => {
    expect(await readDoubaoUsage(undefined, undefined, { readSession: async () => null })).toEqual({ signedIn: false })
    expect(await readDoubaoUsage(undefined, undefined, { readSession: async () => 'unsupported-sign-in' })).toEqual({ signedIn: true, windows: [], plan: null })
  })
})

describe('Doubao daily check-in and same-day write circuit breaker', () => {
  it('marks open day as device-missing when local Doubao desktop app is absent', async () => {
    const auth = await doubaoCheckinAuth(undefined, {
      readSession: async () => fakeSession(),
      resolveDesktop: async () => null
    })
    expect(auth).not.toBeNull()
    expect(typeof auth).toBe('object')
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/alice/user/launch')) return jsonResponse({ code: 0, data: { ug_campaign_info: { campaign_group_code: 'pc_incentive_task_mvp_v3' } } })
      return jsonResponse({ code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: false, continuous_days: 0 } }] } })
    })
    const status = await doubaoCheckinStatus(auth as Exclude<typeof auth, string | null>, { stateFile: path.join(dir, 'state.json'), fetch })
    expect(status).toEqual({ active: true, checkedIn: false, streakDays: 0, blocked: 'device-missing' })
    expect(await doubaoClaimCheckin(auth as Exclude<typeof auth, string | null>, { stateFile: path.join(dir, 'state.json'), fetch })).toEqual({ claimed: false, reason: 'device-missing' })
  })

  it('runs launch -> detail -> landing/get -> signed report -> signed checkin -> confirm with msToken forwarding', async () => {
    const auth = attachDoubaoContext({ origin: 'https://www.doubao.com', token: 'sess-token-1', userId: '1000012345' }, { session: fakeSession(), desktop: fakeDesktop() })
    const calls: Array<{ url: string; body: string }> = []
    let detailCalls = 0
    const fetch = vi.fn(async (url: string, init: { body: string }) => {
      calls.push({ url, body: init.body })
      if (url.includes('/alice/user/launch')) return jsonResponse({ code: 0, data: { ug_campaign_info: { campaign_group_code: 'pc_incentive_task_mvp_v3' } } }, 200, { 'x-ms-token': 'ms-1' })
      if (url.includes('/alice/ug/campaign/v3/detail/')) {
        detailCalls += 1
        return jsonResponse({ code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: detailCalls > 1, continuous_days: detailCalls > 1 ? 1 : 0 } }] } }, 200, { 'x-ms-token': 'ms-2' })
      }
      if (url.includes('/alice/ug/campaign/landing/get')) {
        return jsonResponse({ code: 0, data: { landing_cards: [{ task_code: 'daily_signin', card_id: 'card-1', buttons: [{ button_id: 'checkin' }] }] } }, 200, { 'x-ms-token': 'ms-3' })
      }
      if (url.includes('/alice/ug/campaign/landing/report')) return jsonResponse({ code: 0 }, 200, { 'x-ms-token': 'ms-4' })
      if (url.includes('/alice/ug/campaign/landing/checkin')) {
        return jsonResponse({ code: 0, data: { checked_in: true, continuous_days: 1, reward_amount: 400 } })
      }
      return jsonResponse({}, 404)
    })
    const sign = vi.fn(async (req: { url: string; body: string }) => `${req.url}&a_bogus=ab_${req.body.length}`)
    const claim = await doubaoClaimCheckin(auth, { stateFile: path.join(dir, 'state.json'), fetch, sign })
    expect(claim).toEqual({ claimed: true, credit: 400, streakDays: 1 })
    expect(sign).toHaveBeenCalledTimes(2)
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/alice/user/launch',
      '/alice/ug/campaign/v3/detail/',
      '/alice/ug/campaign/landing/get',
      '/alice/ug/campaign/landing/report',
      '/alice/ug/campaign/landing/checkin',
      '/alice/user/launch',
      '/alice/ug/campaign/v3/detail/'
    ])
    const checkinCall = calls[4]!
    expect(checkinCall.url).toContain('msToken=ms-4')
    expect(checkinCall.url).toContain('a_bogus=')
    expect(checkinCall.body).toBe('{"scene":"pc_incentive_task_mvp_v3"}')
  })

  it('persists a same-day circuit breaker after 710010702 and blocks further writes until the next Shanghai day', async () => {
    const stateFile = path.join(dir, 'state.json')
    const day1 = Date.parse('2026-12-21T04:30:00Z') // 2026-12-21 12:30 Asia/Shanghai
    const day2 = Date.parse('2026-12-22T04:30:00Z') // 2026-12-22 12:30 Asia/Shanghai
    const auth = attachDoubaoContext({ origin: 'https://www.doubao.com', token: 'sess-token-1', userId: '1000012345' }, { session: fakeSession(), desktop: fakeDesktop() })
    let checkinWrites = 0
    const fetch = vi.fn(async (url: string) => {
      if (url.includes('/alice/user/launch')) return jsonResponse({ code: 0, data: { ug_campaign_info: { campaign_group_code: 'pc_incentive_task_mvp_v3' } } })
      if (url.includes('/alice/ug/campaign/v3/detail/')) return jsonResponse({ code: 0, data: { tasks: [{ campaign_code: 'daily_signin', daily_checkin: { checked_in_today: false, continuous_days: 0 } }] } })
      if (url.includes('/alice/ug/campaign/landing/get')) return jsonResponse({ code: 0, data: { landing_cards: [] } })
      if (url.includes('/alice/ug/campaign/landing/checkin')) {
        checkinWrites += 1
        return jsonResponse({ code: 710010702, msg: '系统错误', data: {} })
      }
      return jsonResponse({}, 404)
    })
    const sign = vi.fn(async (req: { url: string }) => `${req.url}&a_bogus=test`)

    const err1 = await doubaoClaimCheckin(auth, { stateFile, now: () => day1, fetch, sign }).catch((e: unknown) => e)
    expect(err1).toBeInstanceOf(UsageFetchError)
    expect(err1).toMatchObject({ code: 'request-failed', details: { serviceCode: 710010702, dayBlocked: true } })
    expect(checkinWrites).toBe(1)

    // Same day status surfaces dayBlocked, and a second claim issues zero write requests.
    const status = await doubaoCheckinStatus(auth, { stateFile, now: () => day1, fetch })
    expect(status).toEqual({ active: true, checkedIn: false, streakDays: 0, dayBlocked: { serviceCode: 710010702 } })
    const err2 = await doubaoClaimCheckin(auth, { stateFile, now: () => day1, fetch, sign }).catch((e: unknown) => e)
    expect(err2).toMatchObject({ code: 'request-failed', details: { serviceCode: 710010702, dayBlocked: true } })
    expect(checkinWrites).toBe(1)

    // Next Shanghai day automatically lifts the block.
    const statusNextDay = await doubaoCheckinStatus(auth, { stateFile, now: () => day2, fetch })
    expect(statusNextDay).toEqual({ active: true, checkedIn: false, streakDays: 0 })
  })
})
