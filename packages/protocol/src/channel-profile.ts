import { agentDescriptor } from './agents'
import { opensChannels, type Permitted } from './agent-permissions'
import type { AgentKind } from './agent'
import { agentSupportsReadOnly } from './squad'

export type ChannelProfileBlocker = 'agent-no-lockdown' | 'agent-unattended-unsupported' | 'agent-read-only-unsupported'

// Whether an agent may answer from chat platforms on the agent kind it runs on, asked when it or
// a channel of it is saved and as a question starts. One the user opens there runs as a routine's
// run of it does (routineProfileRun), so it needs what that needs: an agent kind that works with
// nobody watching, and holds to reading where it only reads. One kept locked down needs a kind
// that can be.
export function checkChannelProfile(profile: Permitted & { agent: AgentKind }): ChannelProfileBlocker | null {
  const { capabilities } = agentDescriptor(profile.agent)
  if (!opensChannels(profile)) return capabilities.lockdown ? null : 'agent-no-lockdown'
  if (!capabilities.unattended) return 'agent-unattended-unsupported'
  return profile.capability !== 'develop' && !agentSupportsReadOnly(profile.agent) ? 'agent-read-only-unsupported' : null
}
