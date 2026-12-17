import type { PluginIcon } from '@antumi/protocol'
import { PuzzleIcon } from './icons'

// A plugin's or a page's own stroke, drawn as Antumi's icons are (text colour, 1.6 stroke, round
// ends); the puzzle piece where it declares none.
export function PluginIconMark({ icon }: { icon: PluginIcon | null | undefined }) {
  return icon
    ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon.path} /></svg>
    : <PuzzleIcon />
}
