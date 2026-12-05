// The sections of an agent's page, in the order the page lists them. The first four are its
// standing abilities, each shown once it is on; until then what turns one on (the home
// conversation's projects and button, the patrol switch, where it is used) stays in config,
// which comes next so an agent being made, or one with nothing standing, opens on its top row.
export const AGENT_PAGE_SECTIONS = ['home', 'work', 'routines', 'channels', 'config', 'memory', 'permissions'] as const
export type AgentPageSection = (typeof AGENT_PAGE_SECTIONS)[number]

// home: it has a home conversation; work: tasks, delegations or threads on its hands; routines:
// a routine runs it; channels: it is used on chat platforms, or connected to one; memory and
// permissions: whether this core and agent have the page at all.
export type AgentPageFacts = Record<Exclude<AgentPageSection, 'config'>, boolean>

export function agentPageSections(facts: AgentPageFacts): AgentPageSection[] {
  return AGENT_PAGE_SECTIONS.filter((section) => section === 'config' || facts[section])
}

// Where the page opens, and where it goes when the one picked is gone: what the agent has on,
// first, else its configuration.
export function agentPageSection(sections: readonly AgentPageSection[], picked: AgentPageSection | null): AgentPageSection {
  if (picked && sections.includes(picked)) return picked
  return sections.find((section) => section === 'home' || section === 'work' || section === 'routines' || section === 'channels') ?? 'config'
}
