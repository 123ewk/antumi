import { describe, expect, it } from 'vitest'
import { ChatItems } from './chat-items'
import type { ChatAnswer, ChatDriver, ChatOutgoing, ChatRecord } from './chat-driver'
import { executeDriverTurn } from './driver-quick'

function makeFakeDriver(options: { initialModel: string; requestToolOnce?: boolean }): ChatDriver {
  const items = new ChatItems('stage-1')
  const pendingOut: unknown[] = [{ type: 'init' }]
  let isReady = false
  let currentModel = options.initialModel
  let toolAsked = false

  return {
    items,
    due() {
      return pendingOut.splice(0)
    },
    ready() {
      return isReady
    },
    failure() {
      return null
    },
    activity() {
      return 'idle'
    },
    providerSessionId() {
      return 'sess-1'
    },
    canSteer() {
      return false
    },
    queuedToSend() {
      return null
    },
    logged(frame) {
      return frame
    },
    takeMessages() {
      return []
    },
    steer() {
      throw new Error('unused')
    },
    interrupt() {
      return []
    },
    setOption(option, value) {
      if (option === 'model') {
        currentModel = value
        return [{ type: 'set_model', model: value }]
      }
      return []
    },
    send(text): ChatOutgoing {
      const frame = { type: 'prompt', text, model: currentModel }
      return { wire: frame, logged: frame }
    },
    respond(requestId, answer: ChatAnswer) {
      return [{ type: 'respond', requestId, decision: answer.decision }]
    },
    apply(record: ChatRecord) {
      if (record.dir !== 'in' || typeof record.frame !== 'object' || record.frame === null) return
      const frame = record.frame
      if ('type' in frame && frame.type === 'ready') {
        isReady = true
        items.put({
          id: 'state',
          kind: 'state',
          permissionMode: 'ask',
          permissionModes: ['ask'],
          model: currentModel,
          models: [
            { id: 'gemini-3-flash', label: 'Gemini 3 Flash', description: null, efforts: [], isDefault: true },
            { id: 'gemini-3-pro', label: 'Gemini 3 Pro', description: null, efforts: [], isDefault: false }
          ],
          effort: null,
          context: null,
          todos: [],
          activity: null,
          turnUsage: null,
          queued: null,
          queue: [],
          commands: [],
          steerable: false
        }, record.at)
      } else if ('type' in frame && frame.type === 'ask_tool' && options.requestToolOnce && !toolAsked) {
        toolAsked = true
        items.put({
          id: 'approval:req-1',
          kind: 'approval',
          requestId: 'req-1',
          tool: 'Bash',
          title: 'ls',
          detail: null,
          toolItemId: null,
          decisions: ['allow', 'deny'],
          resolution: null
        }, record.at)
      } else if ('type' in frame && frame.type === 'done' && 'text' in frame && typeof frame.text === 'string') {
        items.put({
          id: 'assistant:1',
          kind: 'assistant',
          text: frame.text,
          streaming: false
        }, record.at)
        items.put({
          id: 'turn:1',
          kind: 'turn',
          state: 'completed',
          error: null,
          durationMs: 120,
          metering: {
            models: [{
              model: currentModel,
              input: 210,
              output: 95,
              cacheRead: null,
              cacheWrite: null,
              cacheWrite1h: null,
              costUsd: null
            }],
            calls: 1,
            callsEstimated: false,
            reportedCostUsd: null
          }
        }, record.at)
      }
    }
  }
}

describe('executeDriverTurn', () => {
  it('switches to any chosen model, denies unexpected tool approvals, and returns assistant text + metering', async () => {
    const script = [
      'const rl = require("node:readline").createInterface({ input: process.stdin });',
      'let switched = null;',
      'let denied = false;',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.type === "init") console.log(JSON.stringify({ type: "ready" }));',
      '  else if (msg.type === "set_model") switched = msg.model;',
      '  else if (msg.type === "prompt") console.log(JSON.stringify({ type: "ask_tool" }));',
      '  else if (msg.type === "respond") {',
      '    denied = msg.decision === "deny";',
      '    console.log(JSON.stringify({ type: "done", text: JSON.stringify([{ t: `model=${switched},denied=${denied}`, v: "progress" }]) }));',
      '  }',
      '});'
    ].join('\n')

    const driver = makeFakeDriver({ initialModel: 'gemini-3-flash', requestToolOnce: true })
    const result = await executeDriverTurn({
      agent: 'antigravity',
      driver,
      command: { command: process.execPath, args: ['-e', script] },
      cwd: process.cwd(),
      prompt: 'generate danmaku',
      model: 'gemini-3-pro',
      timeoutMs: 10_000
    })

    expect(result.failed).toBe(false)
    expect(result.model).toBe('gemini-3-pro')
    expect(result.text).toContain('model=gemini-3-pro,denied=true')
    expect(result.metering?.models[0]).toMatchObject({
      model: 'gemini-3-pro',
      input: 210,
      output: 95
    })
  })
})
