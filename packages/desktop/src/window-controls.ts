import type { WindowControlsBridge } from '@cv/core/desktop'
import { contextBridge, ipcRenderer } from 'electron'

export const CUSTOM_TITLEBAR_ARG = '--corvori-custom-titlebar'

/** Expose minimal window control IPC to the top-level document. */
export function exposeWindowControls() {
  if (!process.isMainFrame) return
  const controls: WindowControlsBridge = {
    minimize: () => ipcRenderer.invoke('window-controls', 'minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window-controls', 'toggleMaximize'),
    close: () => ipcRenderer.invoke('window-controls', 'close'),
    isMaximized: () => ipcRenderer.invoke('window-controls', 'isMaximized'),
    onMaximizedChange(listener) {
      const handler = (_: Electron.IpcRendererEvent, maximized: boolean) => {
        listener(maximized)
      }
      ipcRenderer.on('window-maximized', handler)
      return () => ipcRenderer.off('window-maximized', handler)
    },
  }
  contextBridge.exposeInMainWorld('corvoriWindow', controls)
}
