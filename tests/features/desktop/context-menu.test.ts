import { describe, expect, mock, test } from 'bun:test'
import { type ContextMenuTarget, windowContextMenu } from '~/packages/desktop/src/context-menu'

const defaultFlags: Electron.EditFlags = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
}

function makeTarget() {
  return {
    undo: mock(() => {}),
    redo: mock(() => {}),
    cut: mock(() => {}),
    copy: mock(() => {}),
    paste: mock(() => {}),
    selectAll: mock(() => {}),
    replaceMisspelling: mock((_word: string) => {}),
  } satisfies ContextMenuTarget
}

describe('desktop window fallback context menu', () => {
  test('returns edit actions with spelling suggestions for editable fields', () => {
    const target = makeTarget()
    const items = windowContextMenu(target, {
      isEditable: true,
      selectionText: 'helo',
      misspelledWord: 'helo',
      dictionarySuggestions: ['hello', 'help', 'hero', 'halo', 'held', 'extra'],
      editFlags: {
        ...defaultFlags,
        canUndo: true,
        canCut: true,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
      },
    })

    const labels = items.map((item) => item.label ?? item.type)
    expect(labels).toEqual([
      'hello',
      'help',
      'hero',
      'halo',
      'held',
      'separator',
      'Undo',
      'Redo',
      'separator',
      'Cut',
      'Copy',
      'Paste',
      'separator',
      'Select All',
    ])

    const byLabel = (label: string) => items.find((item) => item.label === label)!
    expect(byLabel('Undo').enabled).toBe(true)
    expect(byLabel('Redo').enabled).toBe(false)
    expect(byLabel('Cut').enabled).toBe(true)
    expect(byLabel('Paste').enabled).toBe(true)
    expect(byLabel('Select All').enabled).toBe(true)

    byLabel('hello').click?.({} as never, undefined, {} as never)
    byLabel('Undo').click?.({} as never, undefined, {} as never)
    byLabel('Cut').click?.({} as never, undefined, {} as never)
    byLabel('Copy').click?.({} as never, undefined, {} as never)
    byLabel('Paste').click?.({} as never, undefined, {} as never)
    byLabel('Select All').click?.({} as never, undefined, {} as never)

    expect(target.replaceMisspelling).toHaveBeenCalledWith('hello')
    expect(target.undo).toHaveBeenCalledTimes(1)
    expect(target.cut).toHaveBeenCalledTimes(1)
    expect(target.copy).toHaveBeenCalledTimes(1)
    expect(target.paste).toHaveBeenCalledTimes(1)
    expect(target.selectAll).toHaveBeenCalledTimes(1)
  })

  test('returns only Copy for read-only text selections', () => {
    const target = makeTarget()
    const items = windowContextMenu(target, {
      isEditable: false,
      selectionText: 'selected text',
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: { ...defaultFlags, canCopy: true },
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ label: 'Copy', enabled: true })
    items[0]?.click?.({} as never, undefined, {} as never)
    expect(target.copy).toHaveBeenCalledTimes(1)
  })

  test('returns no items for non-editable chrome without selection', () => {
    const target = makeTarget()
    const items = windowContextMenu(target, {
      isEditable: false,
      selectionText: '',
      misspelledWord: '',
      dictionarySuggestions: [],
      editFlags: defaultFlags,
    })

    expect(items).toEqual([])
  })
})
