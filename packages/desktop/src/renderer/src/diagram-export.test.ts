import { describe, expect, it } from 'vitest'
import { resolveSvgVars } from './diagram-export'
import { renderBoxDiagramSvg } from './markdown-box-diagram'

describe('resolveSvgVars', () => {
  it('replaces CSS variables with concrete values and keeps fallbacks for unknown tokens', () => {
    const input = '<line stroke="var(--text-3)" fill="var(--text)"/><text fill="var(--missing, red)"/>'
    const tokens: Record<string, string> = { '--text-3': 'rgb(1, 2, 3)', '--text': 'rgb(4, 5, 6)' }
    expect(resolveSvgVars(input, (name) => tokens[name] ?? '')).toBe(
      '<line stroke="rgb(1, 2, 3)" fill="rgb(4, 5, 6)"/><text fill="red"/>'
    )
    expect(resolveSvgVars('<text fill="var(--unknown)"/>', () => '')).toBe('<text fill="var(--unknown)"/>')
  })

  it('leaves no CSS variables in an exported box diagram SVG', () => {
    const diagram = renderBoxDiagramSvg('┌──────────┐\n│ 中文框图 │\n└──────────┘')
    expect(diagram).not.toBeNull()
    expect(diagram!.svg).toContain('var(--text-3)')
    expect(resolveSvgVars(diagram!.svg, () => 'rgb(1, 2, 3)')).not.toContain('var(')
  })
})
