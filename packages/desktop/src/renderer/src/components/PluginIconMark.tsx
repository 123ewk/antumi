import type { PluginIcon } from '@antumi/protocol'
import { PuzzleIcon } from './icons'

// A plugin's or a page's own icon in the text colour: a stroke drawn as Antumi's icons are, or a
// solid mark (fill) on the 24px grid brand marks come on; the puzzle piece where it declares none.
export function PluginIconMark({ icon }: { icon: PluginIcon | null | undefined }) {
  if (!icon) return <PuzzleIcon />
  return icon.fill
    ? <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={icon.path} /></svg>
    : <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon.path} /></svg>
}
