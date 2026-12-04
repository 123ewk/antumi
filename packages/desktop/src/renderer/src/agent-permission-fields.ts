import { agentMode, delegatesUnattended, savesMemoryDirectly, type AgentPermissions, type AgentProfileFields, type DelegationMode } from '@antumi/protocol'

// What the editor reads and writes of an agent's permissions. It always names them (null for none),
// so core knows this writer knows them, and keeps delegationMode the same as the mode, as core does:
// the file an agent is exported to and a core from before read the mode there.
type Permitted = Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'>

// Only what is open is kept: closed is how an agent starts, and what leaving it out means.
function kept(permissions: AgentPermissions): AgentPermissions | null {
  const { mode, channels, unattendedDelegation, memory } = permissions
  const open: AgentPermissions = {
    ...(mode ? { mode } : {}), ...(channels === 'open' ? { channels } : {}),
    ...(unattendedDelegation ? { unattendedDelegation } : {}), ...(memory === 'direct' ? { memory } : {})
  }
  return Object.keys(open).length ? open : null
}

// Held to this mode wherever it runs; null, to none.
export function withMode<T extends Permitted>(fields: T, mode: DelegationMode | null): T {
  return { ...fields, delegationMode: mode, permissions: kept({ ...fields.permissions, mode: mode ?? undefined }) }
}

export function withMemory<T extends Permitted>(fields: T, direct: boolean): T {
  return { ...fields, permissions: kept({ ...fields.permissions, memory: direct ? 'direct' : undefined }) }
}

export function withUnattendedDelegation<T extends Permitted>(fields: T, allowed: boolean): T {
  return { ...fields, permissions: kept({ ...fields.permissions, unattendedDelegation: allowed || undefined }) }
}

// What the editor offers beyond the mode and the memory, which every core with permissions reads:
// whatever this core has come to read since.
export type PermissionOffers = { unattendedDelegation: boolean }

// Everything the editor offers, as far open as it goes. An agent that only reads has no mode to open.
export function allowingEverything<T extends Permitted>(fields: T, offers: PermissionOffers): T {
  const open = withMemory(fields.capability === 'develop' ? withMode(fields, 'bypass') : fields, true)
  return offers.unattendedDelegation ? withUnattendedDelegation(open, true) : open
}

export function everythingAllowed(fields: Permitted, offers: PermissionOffers): boolean {
  return agentMode(fields) === 'bypass' && savesMemoryDirectly(fields) && (!offers.unattendedDelegation || delegatesUnattended(fields))
}

// As an agent starts: held to no mode, with nothing opened.
export function withNothingAllowed<T extends Permitted>(fields: T): T {
  return { ...fields, delegationMode: null, permissions: null }
}

// What a save opens that was closed as last saved, which is said aloud before it takes effect: an
// agent newly allowed everything, and with it whether its memory newly takes what it saves at once.
export function newlyAllowed(saved: Permitted | null, next: Permitted): { everything: boolean; memory: boolean } {
  return {
    everything: agentMode(next) === 'bypass' && (!saved || agentMode(saved) !== 'bypass'),
    memory: savesMemoryDirectly(next) && !(saved && savesMemoryDirectly(saved))
  }
}
