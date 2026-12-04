import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js'
import { TeX } from 'mathjax-full/js/input/tex.js'
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js'
import TexError from 'mathjax-full/js/input/tex/TexError.js'
import { mathjax } from 'mathjax-full/js/mathjax.js'
import { SVG } from 'mathjax-full/js/output/svg.js'

const adaptor = liteAdaptor()
RegisterHTMLHandler(adaptor)
// Only mathematical commands are enabled. Glyphs are drawn locally with the bundled SVG font.
const document = mathjax.document('', {
  InputJax: new TeX({
    packages: ['base', 'ams'],
    formatError: (_jax: unknown, error: TexError) => { throw error }
  }),
  OutputJax: new SVG({ fontCache: 'none' })
})

export function mathSvg(source: string, display: boolean) {
  if (!source) return null
  try {
    const converted = document.convert(source, { display, em: 16, ex: 8 })
    const [svg] = adaptor.tags(converted, 'svg')
    if (!svg) return null
    const width = Number.parseFloat(adaptor.getAttribute(svg, 'width'))
    const height = Number.parseFloat(adaptor.getAttribute(svg, 'height'))
    if (!(width > 0 && height > 0)) return null
    adaptor.removeAttribute(svg, 'style')
    return { xml: adaptor.outerHTML(svg), width, height }
  } catch (error) {
    if (error instanceof TexError) return null
    throw error
  }
}
