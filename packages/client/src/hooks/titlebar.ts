import { getTitlebarHeight, subscribeToTitlebar } from '@/lib/desktop-titlebar'
import { useSyncExternalStore } from 'react'

export function useTitlebarHeight() {
  return useSyncExternalStore(subscribeToTitlebar, getTitlebarHeight, getTitlebarHeight)
}

/** Preserve Base UI's default five-pixel clearance on every edge. */
export function usePopupCollisionPadding() {
  const height = useTitlebarHeight()
  if (!height) return undefined
  return { top: height + 5, right: 5, bottom: 5, left: 5 }
}
