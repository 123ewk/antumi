import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createSseCommentStripper, normalizeGeminiRequestBody, rewriteGeminiTargetUrl, startGeminiRelay, type GeminiRelay } from './gemini-relay'

let relay: GeminiRelay | null = null
let upstream: Server | null = null

afterEach(async () => {
  await relay?.close()
  relay = null
  if (upstream) {
    await new Promise<void>((resolve) => upstream?.close(() => resolve()))
    upstream = null
  }
})

describe('rewriteGeminiTargetUrl', () => {
  it('maps agy /v1beta requests onto /v1, /v1beta and prefixed upstream endpoints', () => {
    expect(rewriteGeminiTargetUrl('https://api.khala.online', '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse')?.href)
      .toBe('https://api.khala.online/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse')
    expect(rewriteGeminiTargetUrl('https://relay.example.com/v1', '/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse')?.href)
      .toBe('https://relay.example.com/v1/models/gemini-4-carbon:streamGenerateContent?alt=sse')
    expect(rewriteGeminiTargetUrl('https://relay.example.com/gateway/v1beta/models/', '/v1beta/models')?.href)
      .toBe('https://relay.example.com/gateway/v1beta/models')
  })

  it('rejects traversal and protocol-relative paths', () => {
    expect(rewriteGeminiTargetUrl('https://api.khala.online', '//evil.example.com/v1beta/models')).toBeNull()
    expect(rewriteGeminiTargetUrl('https://api.khala.online', '/v1beta/../secret')).toBeNull()
    expect(rewriteGeminiTargetUrl('https://api.khala.online', 'https://evil.example.com/v1beta/models')).toBeNull()
  })
})

describe('normalizeGeminiRequestBody', () => {
  it('rewrites role="model" to role="user" only on functionResponse turns', () => {
    const original = {
      contents: [
        { role: 'user', parts: [{ text: 'read package.json' }] },
        { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { Path: '/p/package.json' } } }] },
        { role: 'model', parts: [{ functionResponse: { name: 'read_file', response: { output: '{}' } } }] }
      ]
    }
    const normalized = JSON.parse(normalizeGeminiRequestBody(Buffer.from(JSON.stringify(original))).toString('utf8'))
    expect(normalized.contents.map((entry: { role: string }) => entry.role)).toEqual(['user', 'model', 'user'])
  })

  it('leaves already-valid JSON and non-JSON payloads untouched', () => {
    const valid = Buffer.from(JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }))
    expect(normalizeGeminiRequestBody(valid)).toBe(valid)
    const raw = Buffer.from('not-json')
    expect(normalizeGeminiRequestBody(raw)).toBe(raw)
  })
})

describe('createSseCommentStripper', () => {
  it('strips SSE comment lines and comment-only blank separators across split chunks', () => {
    const stripper = createSseCommentStripper()
    const chunks = [
      ': PI',
      'NG\r\n\r\nda',
      'ta: {"candidates":[{"text":"a"}]}\n\n: keepalive\n\ndata: {"candidates":[{"text":"b"}]}\n\n'
    ]
    const output = chunks.map((chunk) => stripper.push(chunk)).join('') + stripper.flush()
    expect(output).toBe('data: {"candidates":[{"text":"a"}]}\n\ndata: {"candidates":[{"text":"b"}]}\n\n')
  })
})

describe('startGeminiRelay', () => {
  it('enforces loopback auth, injects upstream auth/headers, normalizes tool roles and strips SSE comments', async () => {
    const seen: Array<{ url: string; headers: IncomingHttpHeaders; body: unknown }> = []
    upstream = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
      req.on('end', () => {
        seen.push({ url: req.url ?? '', headers: req.headers, body: body ? JSON.parse(body) : null })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(': PING\n\n')
        res.write('data: {"candidates":[{"content":{"parts":[{"text":"antumi"}],"role":"model"}}]}\n\n')
        res.write(': PING\n\n')
        res.end('data: {"candidates":[{"content":{"parts":[{"text":""}],"role":"model"},"finishReason":"STOP"}]}\n\n')
      })
    })
    await new Promise<void>((resolve) => upstream?.listen(0, '127.0.0.1', resolve))
    const addr = upstream.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    relay = await startGeminiRelay({
      upstreamUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'sk-real-upstream',
      auth: 'auth_token',
      proxy: 'direct',
      headers: { 'User-Agent': 'custom-client/2.0', 'X-Team': 'antumi' }
    })

    const unauthorized = await fetch(`${relay.url}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, { method: 'POST', body: '{}' })
    expect(unauthorized.status).toBe(401)
    expect(seen).toHaveLength(0)

    const payload = {
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] },
        { role: 'model', parts: [{ functionResponse: { name: 'read_file', response: { output: 'ok' } } }] }
      ]
    }
    const response = await fetch(`${relay.url}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': relay.token, 'user-agent': 'google-genai-sdk/1.0' },
      body: JSON.stringify(payload)
    })
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(': PING')
    expect(text).toContain('data: {"candidates":[{"content":{"parts":[{"text":"antumi"}],"role":"model"}}]}')

    expect(seen).toHaveLength(1)
    expect(seen[0]?.url).toBe('/v1/models/gemini-4-neon:streamGenerateContent?alt=sse')
    expect(seen[0]?.headers.authorization).toBe('Bearer sk-real-upstream')
    expect(seen[0]?.headers['x-goog-api-key']).toBeUndefined()
    expect(seen[0]?.headers['user-agent']).toBe('custom-client/2.0')
    expect(seen[0]?.headers['x-team']).toBe('antumi')
    expect(seen[0]?.body).toEqual({
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'ok' } } }] }
      ]
    })
  })

  it('redacts the upstream key when upstream fails', async () => {
    const secret = 'sk-upstream-secret-999'
    relay = await startGeminiRelay({
      upstreamUrl: 'https://api.example.com',
      apiKey: secret,
      fetchImpl: async () => { throw new Error(`connection refused for ${secret}`) }
    })
    const response = await fetch(`${relay.url}/v1beta/models/gemini-4-neon:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': relay.token },
      body: '{}'
    })
    expect(response.status).toBe(502)
    const body = await response.text()
    expect(body).not.toContain(secret)
    expect(body).toContain('***')
  })
})
