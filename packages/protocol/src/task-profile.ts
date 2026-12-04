import type { AgentProfile } from './agent-profile'

export type TaskProfileBlocker = 'profile-not-found' | 'profile-archived' | 'profile-for-channels' | 'profile-read-only'

// Whether a task can be given to this saved agent and carried out by it: asked when the task is
// given to it and again at each start, since the agent may have gone, or changed, in between.
// Only one that develops takes a task: a task is work in its own worktree. profile: the saved one,
// as it is now.
export function checkTaskProfile(profile: Pick<AgentProfile, 'capability' | 'archivedAt' | 'audience'> | null): TaskProfileBlocker | null {
  if (!profile) return 'profile-not-found'
  if (profile.archivedAt !== null) return 'profile-archived'
  // The same test as forChannels, which is not imported: agent-profile reads this module's task.
  if (profile.audience === 'channels') return 'profile-for-channels'
  return profile.capability === 'develop' ? null : 'profile-read-only'
}
