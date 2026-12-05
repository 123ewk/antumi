import { createAvatar } from '@dicebear/core'
import * as funEmoji from '@dicebear/fun-emoji'
import type { AgentKind } from '@antumi/protocol'
import { useCore } from '../core-store'
import { AgentIcon } from './icons'

// Only the cheerful faces: a crying, sick or angry one reads as an agent in trouble when it is fine,
// and trouble already has its status ring.
export const CHEERFUL_EYES = ['cute', 'wink', 'wink2', 'plain', 'glasses', 'closed', 'love', 'stars', 'shades', 'closed2'] as const
export const CHEERFUL_MOUTHS = ['plain', 'lilSmile', 'shy', 'cute', 'wideSmile', 'smileTeeth', 'smileLol', 'tongueOut', 'kissHeart'] as const
const drawn = new Map<string, string>()

// A saved agent's face: DiceBear's fun-emoji seeded by the profile's id, so a rename keeps it and
// nothing is stored for it. Its colours are the drawing's own, baked into the SVG; the interface's
// tokens cannot reach inside an image. Round, to sit inside a status ring.
export function avatarUri(id: string): string {
  let uri = drawn.get(id)
  if (!uri) {
    uri = createAvatar(funEmoji, { seed: id, radius: 50, eyes: [...CHEERFUL_EYES], mouth: [...CHEERFUL_MOUTHS] }).toDataUri()
    drawn.set(id, uri)
  }
  return uri
}

// An <img>, so one face's SVG ids never meet another's in the page.
export function AgentAvatar({ id }: { id: string }) {
  return <img className="agent-avatar" src={avatarUri(id)} alt="" draggable={false} />
}

// The face of an agent the user saved; a direct call runs as a stand-in profile with a fresh id
// each time, which has no face of its own, so it keeps its agent's logo.
export function ProfileAvatar({ profile }: { profile: { id: string; agent: AgentKind } }) {
  const saved = useCore((s) => Boolean(s.agentProfiles[profile.id]))
  return saved ? <AgentAvatar id={profile.id} /> : <AgentIcon agent={profile.agent} />
}
