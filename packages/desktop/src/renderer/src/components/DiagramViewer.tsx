import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useOccludesBrowser } from '../browser-occlusion'
import { t } from '../i18n'
import { clampPan, FITTED, fitScale, MAX_SCALE, MIN_SCALE, overhangs, scaleOf, ZOOM_STEP, zoomBy, type ImageView, type Point, type Size } from '../image-view'
import { CopyButton } from './CopyButton'
import { ZoomInIcon, ZoomOutIcon } from './icons'

// A wheel notch is about 100 pixels of delta; a trackpad pinch arrives as small ones with ctrlKey.
const WHEEL_ZOOM = 0.0015
const PINCH_ZOOM = 0.01

// Shared fullscreen interactive vector SVG viewer for Mermaid and box-drawing diagrams,
// matching ImageViewer's chrome, keyboard shortcuts (+/-/0/1/Esc), wheel zoom, and drag pan.
export function DiagramViewer({
  title,
  svg,
  source,
  natural,
  onClose
}: {
  title: string
  svg: string
  source: string
  natural: Size
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const ids = useId()
  const stageRef = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 })
  const [view, setView] = useState<ImageView>(FITTED)
  const [drag, setDrag] = useState<{ pointer: number; from: Point; pan: Point } | null>(null)
  const sizes = useRef({ natural, stage })
  sizes.current = { natural, stage }

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) {
      element.showModal()
    }
    return () => element?.close()
  }, [])

  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const update = () => setStage({ width: element.clientWidth, height: element.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const element = stageRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      const { natural: size, stage: box } = sizes.current
      if (size.width <= 0 || size.height <= 0) return
      event.preventDefault()
      const bounds = element.getBoundingClientRect()
      const at = { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 }
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM))
      setView((prev) => zoomBy(prev, factor, size, box, at))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const scale = scaleOf(view, natural, stage)
  const zoom = (factor: number) => setView((prev) => zoomBy(prev, factor, natural, stage))
  const fit = () => setView(FITTED)
  const actualSize = (at?: Point) => {
    const currentFit = fitScale(natural, stage, 0)
    if (currentFit <= 0) return
    setView((prev) => zoomBy({ ...prev, zoom: 1, pan: { x: 0, y: 0 } }, 1 / currentFit, natural, stage, at))
  }
  const movable = overhangs(natural, stage, view)

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!movable || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ pointer: event.pointerId, from: { x: event.clientX, y: event.clientY }, pan: view.pan })
  }
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointer !== event.pointerId) return
    const pan = { x: drag.pan.x + event.clientX - drag.from.x, y: drag.pan.y + event.clientY - drag.from.y }
    setView((prev) => ({ ...prev, pan: clampPan(pan, natural, stage, prev) }))
  }
  const toggleActualSize = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (Math.abs(scale - 1) < 0.02 || view.zoom !== 1) {
      fit()
      return
    }
    const bounds = stageRef.current?.getBoundingClientRect()
    const at = bounds ? { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 } : undefined
    actualSize(at)
  }

  return (
    <dialog
      ref={dialog}
      className="image-viewer diagram-viewer"
      aria-labelledby={`${ids}-title`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
      onKeyDown={(event) => {
        if (event.key === '+' || event.key === '=') {
          zoom(ZOOM_STEP)
        } else if (event.key === '-') {
          zoom(1 / ZOOM_STEP)
        } else if (event.key === '0') {
          fit()
        } else if (event.key === '1') {
          actualSize()
        }
      }}
    >
      <header className="image-viewer-header">
        <span id={`${ids}-title`} className="image-viewer-title">{title}</span>
        <span className="image-viewer-name-static muted">{t('ChatDiagram.clickToZoom')}</span>
        <CopyButton text={source} label={t('ChatContextMenu.copyCode')} />
        <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={onClose}>
          ×
        </button>
      </header>
      <div
        ref={stageRef}
        className="image-viewer-stage diagram-viewer-stage"
        data-movable={movable || undefined}
        data-dragging={drag ? true : undefined}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
        onDoubleClick={toggleActualSize}
      >
        <div
          className="diagram-viewer-canvas"
          role="img"
          aria-label={title}
          style={{
            width: natural.width,
            height: natural.height,
            transform: `translate(-50%, -50%) translate(${view.pan.x}px, ${view.pan.y}px) scale(${scale})`
          }}
          // Safe SVG produced either by Mermaid (securityLevel strict) or renderBoxDiagramSvg (XML-escaped).
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>
      <footer className="image-viewer-footer">
        <div className="image-viewer-tools" role="toolbar" aria-label={t('ImageViewer.zoomAndRotate')}>
          <button
            type="button"
            className="icon-button"
            aria-label={t('ImageViewer.zoomOut')}
            data-tooltip={t('ImageViewer.zoomOut_1114')}
            disabled={scale <= MIN_SCALE}
            onClick={() => zoom(1 / ZOOM_STEP)}
          >
            <ZoomOutIcon />
          </button>
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ImageViewer.fitToWindow')}
            data-tooltip={t('ImageViewer.fitToWindow0')}
            onClick={fit}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('ChatImages.zoomIn')}
            data-tooltip={t('ImageViewer.zoomIn')}
            disabled={scale >= MAX_SCALE}
            onClick={() => zoom(ZOOM_STEP)}
          >
            <ZoomInIcon />
          </button>
          <span className="image-viewer-tools-gap" />
          <button
            type="button"
            className="image-viewer-scale"
            aria-label={t('ChatDiagram.actualSize')}
            onClick={() => actualSize()}
          >
            1:1
          </button>
        </div>
        <span className="muted">{`${Math.round(natural.width)} × ${Math.round(natural.height)}`}</span>
      </footer>
    </dialog>
  )
}
