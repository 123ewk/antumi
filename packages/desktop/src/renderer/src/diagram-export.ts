import { tokenColor } from './css-color'

// Replaces CSS var(--token) references in an SVG string with concrete values so a downloaded
// file still renders without the app's stylesheet. Unknown tokens keep their original text.
export function resolveSvgVars(svg: string, resolve: (name: string) => string): string {
  return svg.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]*?))?\s*\)/g, (match, name: string, fallback?: string) => {
    const value = resolve(name).trim()
    return value || fallback?.trim() || match
  })
}

function resolveToken(name: string): string {
  if (!getComputedStyle(document.documentElement).getPropertyValue(name).trim()) return ''
  if (name === '--mono') {
    const probe = document.createElement('span')
    probe.style.fontFamily = `var(${name})`
    document.documentElement.append(probe)
    const font = getComputedStyle(probe).fontFamily
    probe.remove()
    return font.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  }
  return tokenColor(name)
}

export function exportableSvg(svg: string): string {
  return resolveSvgVars(svg, resolveToken)
}
