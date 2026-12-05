import type { ModelProviderPreset } from '@antumi/protocol'
import { PRESET_VENDOR } from '../provider-vendors'

// A provider's mark: its vendor's letter on the vendor's colour, or a plain one for a custom provider.
export function ProviderMark({ preset }: { preset: ModelProviderPreset }) {
  const vendor = preset === 'custom' ? null : PRESET_VENDOR[preset]
  return <span className="provider-mark" data-vendor={vendor?.vendor ?? 'custom'} aria-hidden="true">{vendor?.mark ?? '+'}</span>
}
