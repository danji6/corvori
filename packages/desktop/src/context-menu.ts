import type { MenuItemConstructorOptions, WebContents } from 'electron'

export type ContextMenuTarget = Pick<
  WebContents,
  'copy' | 'cut' | 'paste' | 'redo' | 'replaceMisspelling' | 'selectAll' | 'undo'
>

const MAX_SUGGESTIONS = 5

/** Build a fallback edit/selection menu for unhandled desktop right-clicks. */
export function windowContextMenu(
  contents: ContextMenuTarget,
  info: Pick<
    Electron.ContextMenuParams,
    | 'dictionarySuggestions'
    | 'editFlags'
    | 'isEditable'
    | 'misspelledWord'
    | 'selectionText'
  >,
): MenuItemConstructorOptions[] {
  const { isEditable, editFlags, selectionText, misspelledWord, dictionarySuggestions } =
    info

  if (isEditable) {
    const items: MenuItemConstructorOptions[] = []
    if (misspelledWord && dictionarySuggestions.length) {
      for (const suggestion of dictionarySuggestions.slice(0, MAX_SUGGESTIONS)) {
        items.push({
          label: suggestion,
          click: () => contents.replaceMisspelling(suggestion),
        })
      }
      items.push({ type: 'separator' })
    }
    items.push(
      { label: 'Undo', enabled: editFlags.canUndo, click: () => contents.undo() },
      { label: 'Redo', enabled: editFlags.canRedo, click: () => contents.redo() },
      { type: 'separator' },
      { label: 'Cut', enabled: editFlags.canCut, click: () => contents.cut() },
      { label: 'Copy', enabled: editFlags.canCopy, click: () => contents.copy() },
      { label: 'Paste', enabled: editFlags.canPaste, click: () => contents.paste() },
      { type: 'separator' }, // dprint-ignore
      { label: 'Select All', enabled: editFlags.canSelectAll, click: () => contents.selectAll() },
    )
    return items
  }

  if (selectionText) {
    return [{ label: 'Copy', enabled: editFlags.canCopy, click: () => contents.copy() }]
  }

  return []
}
