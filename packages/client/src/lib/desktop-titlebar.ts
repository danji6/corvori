import { APP_NAME } from '@cv/core/const'
import { TITLEBAR_HEIGHT } from '@cv/core/desktop'
import { isDesktop } from './utils'

const desktopPattern = new RegExp(`\\b${APP_NAME}Desktop/(darwin|win32|linux)\\b`)

/** Identify window chrome independently of the privileged local bridge. */
export const desktopPlatform = typeof navigator === 'undefined'
  ? undefined
  : desktopPattern.exec(navigator.userAgent)?.[1]

export const hasCustomWindowControls = typeof window !== 'undefined'
  && !!desktopPlatform
  && !!window.corvoriWindow

type WindowControlsOverlay = EventTarget & {
  getTitlebarAreaRect(): DOMRect
}

const overlay = desktopPlatform
  ? (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlay })
    .windowControlsOverlay
  : undefined

/** Match --bar-height in CSS pixels, including when Electron zooms out. */
export function getTitlebarHeight() {
  if (!desktopPlatform) return 0
  return Math.max(TITLEBAR_HEIGHT, overlay?.getTitlebarAreaRect().height ?? 0)
}

export function subscribeToTitlebar(listener: () => void) {
  overlay?.addEventListener('geometrychange', listener)
  return () => overlay?.removeEventListener('geometrychange', listener)
}

export function installTitlebar() {
  if (!desktopPlatform && !isDesktop) return
  const root = document.documentElement
  if (desktopPlatform) root.dataset.desktop = desktopPlatform
  if (hasCustomWindowControls) root.dataset.windowControls = 'custom'

  root.style.setProperty('--bar-min-height', `${TITLEBAR_HEIGHT}px`)

  // Match Electron's resize background and caption buttons to the app theme.
  const theme = document.createElement('meta')
  theme.name = 'theme-color'
  const update = () => {
    theme.content = getComputedStyle(document.body).backgroundColor
  }
  update()
  document.head.append(theme)
  window.addEventListener('stylechange', update)
  new MutationObserver(update).observe(root, { attributeFilter: ['class'] })
}
