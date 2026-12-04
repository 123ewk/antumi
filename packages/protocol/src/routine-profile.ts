import { agentDescriptor } from './agents'
import { agentMode, answersUnattended, type Permitted } from './agent-permissions'
import { forChannels, type AgentProfile } from './agent-profile'
import type { ChatPermissionMode, UnattendedMode } from './chat'
import type { RoutineProfileTarget } from './routine'
import { agentSupportsReadOnly } from './squad'

export type RoutineProfileBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels'
  | 'agent-unattended-unsupported' | 'agent-read-only-unsupported' | 'routine-home-unsupported' | 'routine-home-read-only'

// Whether a routine can run this agent: asked when the routine is saved and again at each start,
// since the agent may have gone, or changed, in between. profile: the saved one, as it is now.
// home: whether core has home conversations to send a run into.
export function checkRoutineProfile(
  profile: Pick<AgentProfile, 'agent' | 'capability' | 'archivedAt' | 'audience'> | null,
  target: Pick<RoutineProfileTarget, 'into' | 'readOnly'>, home = false
): RoutineProfileBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  if (forChannels(profile)) return 'profile-for-channels'
  if (!agentDescriptor(profile.agent).capabilities.unattended) return 'agent-unattended-unsupported'
  if (routineReads(profile, target) && !agentSupportsReadOnly(profile.agent)) return 'agent-read-only-unsupported'
  if (target.into !== 'home') return null
  if (!home) return 'routine-home-unsupported'
  // The home conversation is the agent's own, as open as the agent is: one turn of it cannot be
  // held to reading while the rest is not.
  return target.readOnly && profile.capability === 'develop' ? 'routine-home-read-only' : null
}

// Whether the run only reads: the agent does nowhere else, or the routine holds this run to it.
export function routineReads(profile: Permitted, target: Pick<RoutineProfileTarget, 'readOnly'>): boolean {
  return profile.capability !== 'develop' || target.readOnly === true
}

// How a run of the agent goes with nobody watching:
// - reads: it only reads. What only reads is let through and the rest refused, as in any run that
//   only reads; nothing waits for the user.
// - allowed: it may do anything, as a run of a bare agent may, and what it asks is answered for the
//   user. The agent is held to no mode, or to the one that allows everything.
// - waits: the user holds it to a mode that asks, which is as far as they let it go watched or
//   not: it runs in that mode, and what it asks waits for them.
export type RoutineProfileRun = { kind: 'reads' } | { kind: 'allowed'; mode: Extract<UnattendedMode, 'bypass'> } | { kind: 'waits'; mode: ChatPermissionMode }

export function routineProfileRun(profile: Permitted, target: Pick<RoutineProfileTarget, 'readOnly'>): RoutineProfileRun {
  if (routineReads(profile, target)) return { kind: 'reads' }
  const mode = agentMode(profile)
  return mode && !answersUnattended(profile) ? { kind: 'waits', mode } : { kind: 'allowed', mode: 'bypass' }
}
