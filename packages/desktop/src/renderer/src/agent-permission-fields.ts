import { agentDescriptor, agentMode, checkChannelConnections, checkChannelProfile, delegatesUnattended, heldMode, routineProfileRun, savesMemoryDirectly, type AgentKind, type AgentPermissions, type AgentProfileFields, type ChannelProfileBlocker, type DelegationMode } from '@antumi/protocol'

// What the editor reads and writes of an agent's permissions. It always names them (null for none),
// so core knows this writer knows them, and keeps delegationMode the same as the mode, as core does:
// the file an agent is exported to and a core from before read the mode there.
type Permitted = Pick<AgentProfileFields, 'capability' | 'delegationMode' | 'permissions'>

// Only what is open is kept: closed is how an agent starts, and what leaving it out means. channels,
// what an agent had before each connection chose for itself, is carried as it came: core keeps the
// agent's own whatever is sent, and a core from before reads it still.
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
// whatever this core has come to read since. Chat platforms are not among them: locked or open is
// each connection's (ChannelFields.open), set where the connection is.
export type PermissionOffers = { unattendedDelegation: boolean }

// Everything the editor offers, as far open as it goes, for an agent that only reads too: its
// instructions, not its mode, keep it to reading.
export function allowingEverything<T extends Permitted>(fields: T, offers: PermissionOffers): T {
  const open = withMemory(withMode(fields, 'bypass'), true)
  return offers.unattendedDelegation ? withUnattendedDelegation(open, true) : open
}

// An agent allowed everything before a setting was offered is not, once it is: the user opens that
// too. One allowed everything when chat platforms counted still is, open there or not.
export function everythingAllowed(fields: Permitted, offers: PermissionOffers): boolean {
  return agentMode(fields) === 'bypass' && savesMemoryDirectly(fields) && (!offers.unattendedDelegation || delegatesUnattended(fields))
}

// What keeps it from answering on its connections on its agent kind (checkChannelConnections):
// opens, whether each is open; null where this core cannot open one, so every connection is locked.
export function channelBlocker(fields: Permitted & { agent: AgentKind }, opens: readonly boolean[] | null): ChannelProfileBlocker | null {
  return opens ? checkChannelConnections(fields, opens) : checkChannelProfile(fields, false)
}

// As an agent starts: held to no mode, with nothing opened.
export function withNothingAllowed<T extends Permitted>(fields: T): T {
  return { ...fields, delegationMode: null, permissions: null }
}

// How an agent runs on a connection the user opened, as core runs it (ChannelService.openRun), which
// is how a routine's run of it goes (routineProfileRun):
// - allowed: everything allowed, nobody asked; modeSet says whether the user chose that, since an
//   agent held to no mode runs this way too.
// - waits: in the mode it is held to (the next one down its agent has, as heldMode), what it asks
//   waiting for the user in Antumi.
// - reads: one that only reads, held to no mode or to allowing everything: everything allowed as
//   well, told to read and change nothing.
export type OpenChannelRun = { kind: 'allowed'; modeSet: boolean } | { kind: 'waits'; mode: string } | { kind: 'reads' }

export function openChannelRun(fields: Permitted & { agent: AgentKind }): OpenChannelRun {
  const run = routineProfileRun(fields, {})
  if (run.kind === 'allowed' && fields.capability !== 'develop') return { kind: 'reads' }
  if (run.kind === 'allowed') return { kind: 'allowed', modeSet: agentMode(fields) !== null }
  return { kind: 'waits', mode: heldMode(fields, Object.keys(agentDescriptor(fields.agent).modes)) ?? run.mode }
}

// What a save opens that was closed as last saved, which is said aloud before it takes effect: an
// agent newly allowed everything, and with it whether its memory newly takes what it saves at once.
export function newlyAllowed(saved: Permitted | null, next: Permitted): { everything: boolean; memory: boolean } {
  return {
    everything: agentMode(next) === 'bypass' && (!saved || agentMode(saved) !== 'bypass'),
    memory: savesMemoryDirectly(next) && !(saved && savesMemoryDirectly(saved))
  }
}

// Whether saving a connection opens it, which is said aloud first: new and open, or locked as saved and open now.
export function opensConnection(saved: { open?: boolean } | null, open: boolean): boolean {
  return open && saved?.open !== true
}
