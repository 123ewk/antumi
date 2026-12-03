import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserWindow, screen } from 'electron'
import type { PopupDisplay } from './popup-placement'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { screen: {}, BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: vi.fn(() => false) })
    visible = false
    destroyed = false
    isDestroyed = vi.fn(() => this.destroyed)
    isVisible = vi.fn(() => this.visible)
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    setBounds = vi.fn()
    setIgnoreMouseEvents = vi.fn()
    showInactive = vi.fn(() => { this.visible = true })
    hide = vi.fn(() => { this.visible = false })
    destroy = vi.fn(() => { this.destroyed = true; this.emit('closed') })
  } }
})
import { RequestPopup } from './request-popup'

const notched: PopupDisplay = { bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 32, width: 1512, height: 950 }, internal: true }

function fixture() {
  const window = new BrowserWindow()
  const create = vi.fn(() => window)
  const displays = new EventEmitter()
  Object.assign(screen, {
    getAllDisplays: vi.fn(() => [notched]), getPrimaryDisplay: () => notched,
    getDisplayNearestPoint: vi.fn(() => notched), getCursorScreenPoint: vi.fn(() => ({ x: 700, y: 500 })),
    on: displays.on.bind(displays), off: displays.off.bind(displays)
  })
  const popup = new RequestPopup(create)
  return { popup, window, create }
}

let platform: PropertyDescriptor | undefined
beforeEach(() => {
  platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin' })
})
afterEach(() => {
  if (platform) Object.defineProperty(process, 'platform', platform)
  vi.clearAllMocks()
})

// The window as the popup opened it: loaded, placed, and up at its height.
function shown(f: ReturnType<typeof fixture>) {
  f.popup.setMode('always')
  f.window.webContents.emit('did-finish-load')
  f.popup.layout(true, 200)
  return vi.mocked(f.window.setAlwaysOnTop)
}

describe('the island under an input method', () => {
  it('steps below the candidate panel while composing, and back to the status level after', () => {
    const f = fixture()
    const level = shown(f)
    expect(level).toHaveBeenLastCalledWith(true, 'status', 0)
    f.popup.setComposing(true)
    expect(level).toHaveBeenLastCalledWith(true, 'pop-up-menu', -1)
    f.popup.setComposing(false)
    expect(level).toHaveBeenLastCalledWith(true, 'status', 0)
  })

  it('does not touch the level when the word does not change', () => {
    const f = fixture()
    const level = shown(f)
    level.mockClear()
    f.popup.setComposing(false)
    f.popup.setComposing(true)
    f.popup.setComposing(true)
    expect(level).toHaveBeenCalledTimes(1)
  })

  it('a card put away mid-composition comes back at the island level', () => {
    const f = fixture()
    const level = shown(f)
    f.popup.setComposing(true)
    f.popup.layout(false, 0)
    f.popup.layout(true, 200)
    expect(level).toHaveBeenLastCalledWith(true, 'status', 0)
    // And the next composition still steps down.
    f.popup.setComposing(true)
    expect(level).toHaveBeenLastCalledWith(true, 'pop-up-menu', -1)
  })

  it('a fresh window opens at the island level even if the last card was composing', () => {
    const f = fixture()
    shown(f)
    f.popup.setComposing(true)
    f.popup.layout(false, 0)
    f.popup.destroy()
    const again = fixture()
    const level = shown(again)
    expect(level).toHaveBeenLastCalledWith(true, 'status', 0)
  })
})