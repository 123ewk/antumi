import { randomUUID } from 'node:crypto'
import { WebGateway } from './web-gateway'
import { CoreToWebGateway, type WebGatewayToCore, type WebSignInAnswer } from './web-gateway-ipc'

// The web gateway as core's child process (web-access-service.ts starts it). Everything it knows
// comes from core over IPC; when that channel goes, core is gone and so is it, with no orphan left
// holding the port.

let gateway: WebGateway | null = null
const signingIn = new Map<string, (answer: WebSignInAnswer) => void>()

function send(message: WebGatewayToCore): void {
  process.send?.(message)
}

process.on('disconnect', () => process.exit(0))

process.on('message', (raw) => {
  const parsed = CoreToWebGateway.safeParse(raw)
  if (!parsed.success) return
  const message = parsed.data
  if (message.type === 'start') {
    if (gateway) return
    gateway = new WebGateway({
      ...message.config,
      signIn: (code, name) => new Promise((resolve) => {
        const requestId = randomUUID()
        signingIn.set(requestId, resolve)
        send({ type: 'signIn', requestId, code, name })
      })
    })
    gateway.start().then((port) => send({ type: 'listening', port }), (error: unknown) => {
      const inUse = error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
      send({ type: 'failed', reason: inUse ? 'port-in-use' : 'error', message: error instanceof Error ? error.message : String(error) })
      setTimeout(() => process.exit(1), 100)
    })
  } else if (message.type === 'devices') gateway?.setDevices(message.devices)
  else if (message.type === 'origins') gateway?.setOrigins(message.origins)
  else {
    signingIn.get(message.requestId)?.(message.answer)
    signingIn.delete(message.requestId)
  }
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void (gateway?.stop() ?? Promise.resolve()).finally(() => process.exit(0)))
}
