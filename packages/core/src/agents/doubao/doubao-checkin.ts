import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { antumiHome, readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { z } from 'zod'
import { fetchWithAgentProxy } from '../../agent-proxy'
import { UsageFetchError } from '../../usage-source'
import type { CheckinClaim, CheckinReading, CreditsAuth } from '../agent-adapter'
import { readDoubaoCliSession, type DoubaoCliSession } from './doubao-auth'
import { buildDoubaoHeaders, buildReadOnlyRequestContext, resolveDoubaoDesktopConfig, type DoubaoDesktopConfig } from './doubao-desktop'
import { signDoubaoUrl, type SignDoubaoRequest } from './doubao-signer'

// Doubao daily check-in: aligns with the desktop app's request sequence using the local Doubao CLI
// sign-in (Windows DPAPI, read-only) and the local Doubao desktop app's device params + bdms.js
// extracted read-only from biz.pak. Any failed claim write trips a persistent per-user same-day
// circuit breaker because Doubao risk-control errors (e.g. 710010702) may consume the day's claim
// eligibility and cannot be retried on the same day.

const ORIGIN = 'https://www.doubao.com'
const TIMEZONE = 'Asia/Shanghai'
const DEFAULT_GROUP = 'pc_incentive_task_mvp_v3'
const LAUNCH_PATH = '/alice/user/launch'
const DETAIL_PATH = '/alice/ug/campaign/v3/detail/'
const LANDING_GET_PATH = '/alice/ug/campaign/landing/get'
const LANDING_REPORT_PATH = '/alice/ug/campaign/landing/report'
const CHECKIN_PATH = '/alice/ug/campaign/landing/checkin'
const REQUEST_TIMEOUT_MS = 20_000
const SIGNED_OUT_CODES = new Set([10003, 100001, 100005, 710010101])

const Envelope = z.looseObject({
  code: z.union([z.number(), z.string()]).optional(),
  msg: z.string().optional(),
  data: z.unknown().optional()
})

const LaunchData = z.looseObject({
  ug_campaign_info: z.looseObject({
    campaign_group_code: z.string().optional()
  }).nullish()
})

const DailyCheckin = z.looseObject({
  checked_in_today: z.boolean().optional(),
  continuous_days: z.number().int().nonnegative().optional()
})

const DetailData = z.looseObject({
  tasks: z.array(z.looseObject({
    campaign_code: z.string().optional(),
    daily_checkin: DailyCheckin.nullish()
  })).optional()
})

const LandingGetData = z.looseObject({
  landing_cards: z.array(z.looseObject({
    task_code: z.string().optional(),
    card_code: z.string().optional(),
    card_id: z.string().optional(),
    buttons: z.array(z.looseObject({ button_id: z.string().optional() })).optional()
  })).optional()
})

const CheckinData = z.looseObject({
  checked_in: z.boolean().optional(),
  continuous_days: z.number().int().nonnegative().optional(),
  reward_amount: z.number().optional()
})

const BlockEntry = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  serviceCode: z.number().int().optional(),
  at: z.number()
})

const BlockStateFile = z.object({
  version: z.literal(1),
  blocked: z.record(z.string(), BlockEntry)
})

export type DoubaoCheckinContext = {
  session: DoubaoCliSession
  desktop: DoubaoDesktopConfig | null
}

// Keeps decrypted cookies out of CreditsAuth headers and logs; GC'd when the auth object drops.
const contexts = new WeakMap<CreditsAuth, DoubaoCheckinContext>()

export function attachDoubaoContext(auth: CreditsAuth, context: DoubaoCheckinContext): CreditsAuth {
  contexts.set(auth, context)
  return auth
}

export function doubaoCheckinStateFile(home: string = antumiHome()): string {
  return path.join(home, 'doubao-checkin-state.json')
}

export function shanghaiDay(now: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

async function readBlockState(file: string): Promise<Record<string, z.infer<typeof BlockEntry>>> {
  const raw = await readJsonIfExists(file).catch(() => undefined)
  const parsed = raw === undefined ? null : BlockStateFile.safeParse(raw)
  return parsed?.success ? parsed.data.blocked : {}
}

export async function readDoubaoDayBlock(file: string, userId: string, day: string): Promise<{ serviceCode?: number } | null> {
  const blocked = await readBlockState(file)
  const entry = blocked[userId]
  if (!entry || entry.day !== day) return null
  return entry.serviceCode === undefined ? {} : { serviceCode: entry.serviceCode }
}

export async function recordDoubaoDayBlock(file: string, userId: string, day: string, serviceCode: number | undefined, now: number): Promise<void> {
  const existing = await readBlockState(file)
  // Keep only today's blocks so the file never grows across days.
  const next: Record<string, z.infer<typeof BlockEntry>> = {}
  for (const [uid, entry] of Object.entries(existing)) {
    if (entry.day === day) next[uid] = entry
  }
  next[userId] = { day, ...(serviceCode !== undefined ? { serviceCode } : {}), at: now }
  await writePrivateJson(file, { version: 1, blocked: next }).catch(() => {})
}

export async function clearDoubaoDayBlock(file: string, userId: string, day: string): Promise<void> {
  const existing = await readBlockState(file)
  if (!existing[userId] || existing[userId]?.day !== day) return
  const next: Record<string, z.infer<typeof BlockEntry>> = {}
  for (const [uid, entry] of Object.entries(existing)) {
    if (uid !== userId && entry.day === day) next[uid] = entry
  }
  await writePrivateJson(file, { version: 1, blocked: next }).catch(() => {})
}

function normalizeCode(code: number | string | undefined): number | null {
  if (typeof code === 'number' && Number.isSafeInteger(code)) return code
  if (typeof code === 'string' && /^-?\d+$/.test(code.trim())) return Number(code.trim())
  return null
}

export type DoubaoHttpResponse = {
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

export type DoubaoCheckinDeps = {
  stateFile?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  readSession?: () => Promise<DoubaoCliSession | 'unsupported-sign-in' | null>
  resolveDesktop?: () => Promise<DoubaoDesktopConfig | null>
  sign?: (request: SignDoubaoRequest) => Promise<string>
  fetch?: (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<DoubaoHttpResponse>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

class DoubaoClient {
  private readonly webTabId = randomUUID()
  private msToken = ''

  constructor(
    private readonly context: DoubaoCheckinContext,
    private readonly deps: DoubaoCheckinDeps
  ) {}

  async post(route: string, body: Record<string, unknown>, options: { signed?: boolean; retryRead?: boolean } = {}): Promise<z.infer<typeof Envelope>> {
    const reqCtx = buildReadOnlyRequestContext(this.context.session.deviceId, this.context.desktop)
    const query = new URLSearchParams({ ...reqCtx.params, web_tab_id: this.webTabId })
    if (this.msToken) query.set('msToken', this.msToken)
    const payload = JSON.stringify(body)
    let url = `${ORIGIN}${route}?${query.toString()}`
    if (options.signed) {
      const desktop = this.context.desktop
      if (!desktop) throw new UsageFetchError('request-failed', '缺少豆包桌面端签名环境')
      const sign = this.deps.sign ?? signDoubaoUrl
      url = await sign({ sdkSource: desktop.sdkSource, url, body: payload, userAgent: desktop.userAgent })
    }
    const headers = buildDoubaoHeaders(this.context.session.cookieHeader, reqCtx.userAgent, reqCtx.chromiumMajor)
    const doFetch = this.deps.fetch ?? ((target, init) => fetchWithAgentProxy('doubao', target, init))

    let response: DoubaoHttpResponse | null = null
    const maxAttempts = options.signed || !options.retryRead ? 1 : 3
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        response = await doFetch(url, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        break
      } catch (error) {
        if (attempt >= maxAttempts - 1) {
          throw new UsageFetchError('request-failed', error instanceof Error ? error.message : String(error))
        }
        await (this.deps.sleep ?? defaultSleep)(1500 * (attempt + 1))
      }
    }
    if (!response) throw new UsageFetchError('request-failed', '豆包签到请求未收到响应')
    const nextToken = response.headers.get('x-ms-token')
    if (nextToken) this.msToken = nextToken
    if (response.status === 401 || response.status === 403) {
      throw new UsageFetchError('auth-expired', `豆包登录已过期（HTTP ${response.status}）`, { httpStatus: response.status })
    }
    if (response.status < 200 || response.status >= 300) {
      throw new UsageFetchError('request-failed', `豆包接口返回 HTTP ${response.status}`, { httpStatus: response.status })
    }
    const parsed = Envelope.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new UsageFetchError('request-failed', '豆包签到回答无法识别')
    const code = normalizeCode(parsed.data.code)
    if (code !== null && SIGNED_OUT_CODES.has(code)) {
      throw new UsageFetchError('auth-expired', `豆包不接受当前登录态（错误码 ${code}）`, { serviceCode: code })
    }
    return parsed.data
  }
}

async function readCampaignStatus(client: DoubaoClient): Promise<{ group: string; checkedIn: boolean; streakDays: number | null }> {
  const launch = await client.post(LAUNCH_PATH, { aid: '582478' }, { retryRead: true })
  const launchData = LaunchData.safeParse(launch.data).data
  const group = launchData?.ug_campaign_info?.campaign_group_code?.trim() || DEFAULT_GROUP
  const detail = await client.post(DETAIL_PATH, { campaign_group_code: group }, { retryRead: true })
  const detailCode = normalizeCode(detail.code)
  if (detailCode !== 0) {
    throw new UsageFetchError('request-failed', `豆包签到状态查询失败（错误码 ${detailCode ?? 'unknown'}）`, detailCode !== null ? { serviceCode: detailCode } : undefined)
  }
  const tasks = DetailData.safeParse(detail.data).data?.tasks ?? []
  const task = tasks.find((entry) => entry.campaign_code === 'daily_signin')
  const checkin = task?.daily_checkin
  if (!checkin || checkin.checked_in_today === undefined) {
    throw new UsageFetchError('request-failed', '豆包活动详情中未找到每日签到任务')
  }
  return {
    group,
    checkedIn: checkin.checked_in_today,
    streakDays: checkin.continuous_days ?? null
  }
}

export async function doubaoCheckinAuth(_home?: string, deps: DoubaoCheckinDeps = {}): Promise<CreditsAuth | 'unsupported-sign-in' | null> {
  const session = await (deps.readSession ?? readDoubaoCliSession)()
  if (session === 'unsupported-sign-in') return 'unsupported-sign-in'
  if (!session) return null
  const desktop = await (deps.resolveDesktop ?? resolveDoubaoDesktopConfig)().catch(() => null)
  const auth: CreditsAuth = { origin: ORIGIN, token: session.sessionToken, userId: session.userId }
  return attachDoubaoContext(auth, { session, desktop })
}

export async function doubaoCheckinStatus(auth: CreditsAuth, deps: DoubaoCheckinDeps = {}): Promise<CheckinReading | null> {
  const context = contexts.get(auth)
  if (!context) return null
  const now = (deps.now ?? Date.now)()
  const day = shanghaiDay(now)
  const stateFile = deps.stateFile ?? doubaoCheckinStateFile()
  const client = new DoubaoClient(context, deps)
  const status = await readCampaignStatus(client)
  if (status.checkedIn) {
    await clearDoubaoDayBlock(stateFile, auth.userId, day)
    return { active: true, checkedIn: true, streakDays: status.streakDays }
  }
  const blockedToday = await readDoubaoDayBlock(stateFile, auth.userId, day)
  if (blockedToday) {
    return { active: true, checkedIn: false, streakDays: status.streakDays, dayBlocked: blockedToday }
  }
  if (!context.desktop) {
    return { active: true, checkedIn: false, streakDays: status.streakDays, blocked: 'device-missing' }
  }
  return { active: true, checkedIn: false, streakDays: status.streakDays }
}

export async function doubaoClaimCheckin(auth: CreditsAuth, deps: DoubaoCheckinDeps = {}): Promise<CheckinClaim> {
  const context = contexts.get(auth)
  if (!context) throw new UsageFetchError('request-failed', '缺少豆包登录上下文')
  const now = (deps.now ?? Date.now)()
  const day = shanghaiDay(now)
  const stateFile = deps.stateFile ?? doubaoCheckinStateFile()

  // Hard circuit breaker: never issue a second write request on the same Shanghai day after a failure.
  const existingBlock = await readDoubaoDayBlock(stateFile, auth.userId, day)
  if (existingBlock) {
    throw new UsageFetchError('request-failed', '今日豆包签到已熔断，明天再试', {
      ...(existingBlock.serviceCode !== undefined ? { serviceCode: existingBlock.serviceCode } : {}),
      dayBlocked: true
    })
  }
  if (!context.desktop) return { claimed: false, reason: 'device-missing' }

  const client = new DoubaoClient(context, deps)
  const before = await readCampaignStatus(client)
  if (before.checkedIn) return { claimed: false, reason: 'already-claimed' }

  // Follow the desktop client's sequence: landing/get -> landing/report (best-effort) -> landing/checkin.
  try {
    const landing = await client.post(LANDING_GET_PATH, { scene: before.group, badge_counts: { incentive: 1 } }, { retryRead: true })
    const cards = LandingGetData.safeParse(landing.data).data?.landing_cards ?? []
    const card = cards.find((entry) => entry.task_code === 'daily_signin' || entry.card_code === 'daily_signin')
    if (card?.card_id) {
      const button = card.buttons?.find((entry) => entry.button_id === 'checkin') ?? card.buttons?.[0]
      await client.post(LANDING_REPORT_PATH, {
        event_type: 'user_operate',
        biz_event_name: 'check_in',
        card_event: { card_id: card.card_id, button_id: button?.button_id || 'checkin', event_id: randomUUID() }
      }, { signed: true }).catch(() => {
        // Click telemetry is best-effort; do not block the check-in write.
      })
    }
  } catch {
    // landing/get failure does not prevent attempting the single check-in call.
  }

  let answer: z.infer<typeof Envelope>
  try {
    answer = await client.post(CHECKIN_PATH, { scene: before.group }, { signed: true, retryRead: false })
  } catch (error) {
    if (error instanceof UsageFetchError && error.code === 'auth-expired') throw error
    const serviceCode = error instanceof UsageFetchError ? error.details?.serviceCode : undefined
    await recordDoubaoDayBlock(stateFile, auth.userId, day, serviceCode, now)
    throw new UsageFetchError(
      'request-failed',
      error instanceof Error ? error.message : '豆包签到请求失败，今日已暂停重试',
      { ...(serviceCode !== undefined ? { serviceCode } : {}), dayBlocked: true }
    )
  }

  const code = normalizeCode(answer.code)
  const data = CheckinData.safeParse(answer.data).data
  if (code === 0 && data?.checked_in === true) {
    // Re-read status to confirm, matching TRAE's behavior (non-fatal if the follow-up read fails).
    const after = await readCampaignStatus(client).catch(() => null)
    return {
      claimed: true,
      credit: data.reward_amount ?? null,
      streakDays: after?.checkedIn ? after.streakDays ?? data.continuous_days ?? null : data.continuous_days ?? null
    }
  }

  await recordDoubaoDayBlock(stateFile, auth.userId, day, code ?? undefined, now)
  throw new UsageFetchError(
    'request-failed',
    `豆包签到未成功（错误码 ${code ?? 'unknown'}），今日已暂停重试`,
    { ...(code !== null ? { serviceCode: code } : {}), dayBlocked: true }
  )
}
