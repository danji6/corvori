import { ContextMenu } from '@/components/ui/context-menu'
import { ClipboardPasteIcon, CopyIcon, ListChecksIcon, Redo2Icon, ScissorsIcon, Undo2Icon } from '@/components/ui/icons'
import { copyEditorSelection, pasteIntoEditor, selectAllInEditor } from '@/lib/tiptap/clipboard'
import { Selection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

export type EditorContextMenuProps = {
  editor: Editor | null
  children: React.ReactNode
  /** Extra menu items rendered above the standard edit actions. */
  extraItems?: React.ReactNode
  /** Keep the single wrapping block when clearing or selecting a single-block doc. */
  preserveBlock?: boolean
  /** Show Undo and Redo items above the clipboard actions. Defaults to true. */
  showHistory?: boolean
  /** Allow touch long-press to open the menu. Defaults to false. */
  touch?: boolean
  onOpenChange?: (open: boolean) => void
}

/** Provides standard desktop editing actions (undo/redo, cut, copy, paste, select all) for a TipTap editor. */
export function EditorContextMenu({
  editor,
  children,
  extraItems,
  preserveBlock = false,
  showHistory = true,
  touch = false,
  onOpenChange,
}: EditorContextMenuProps) {
  function moveCaretToPoint({ x, y }: { x: number; y: number }) {
    if (!editor || editor.isDestroyed || !editor.state.selection.empty) return
    const pos = editor.view.posAtCoords({ left: x, top: y })?.pos
    if (pos === undefined) return
    editor.view.dispatch(
      editor.state.tr.setSelection(
        Selection.near(editor.state.doc.resolve(pos)),
      ),
    )
  }

  function preserveSelection(event: React.MouseEvent) {
    if (
      event.button === 2
      && !event.shiftKey
      && editor
      && !editor.isDestroyed
      && !editor.state.selection.empty
    ) event.preventDefault()
  }

  return (
    <ContextMenu
      disabled={!editor}
      touch={touch}
      onOpen={moveCaretToPoint}
      onOpenChange={onOpenChange}
    >
      <ContextMenu.Trigger onMouseDown={preserveSelection}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Content className='z-55'>
        {editor && !editor.isDestroyed && (
          <EditorMenuItems
            editor={editor}
            extraItems={extraItems}
            preserveBlock={preserveBlock}
            showHistory={showHistory}
          />
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}

function EditorMenuItems({
  editor,
  extraItems,
  preserveBlock,
  showHistory,
}: {
  editor: Editor
  extraItems?: React.ReactNode
  preserveBlock: boolean
  showHistory: boolean
}) {
  const noSelection = editor.state.selection.empty
  const editable = editor.isEditable
  const options = preserveBlock ? { preserveBlock: true } : undefined

  return (
    <>
      {extraItems && (
        <>
          {extraItems}
          <ContextMenu.Separator />
        </>
      )}
      {showHistory && editable && (
        <>
          <ContextMenu.Item
            disabled={!editor.can().undo()}
            onSelect={() => {
              editor.view.focus()
              editor.commands.undo()
            }}
          >
            <Undo2Icon />
            Undo
          </ContextMenu.Item>
          <ContextMenu.Item
            disabled={!editor.can().redo()}
            onSelect={() => {
              editor.view.focus()
              editor.commands.redo()
            }}
          >
            <Redo2Icon />
            Redo
          </ContextMenu.Item>
          <ContextMenu.Separator />
        </>
      )}
      <ContextMenu.Item
        disabled={noSelection || !editable}
        onSelect={() => void copyEditorSelection(editor, true, options)}
      >
        <ScissorsIcon />
        Cut
      </ContextMenu.Item>
      <ContextMenu.Item
        disabled={noSelection}
        onSelect={() => void copyEditorSelection(editor, false, options)}
      >
        <CopyIcon />
        Copy
      </ContextMenu.Item>
      <ContextMenu.Item
        disabled={!editable}
        onSelect={() => void pasteIntoEditor(editor, options)}
      >
        <ClipboardPasteIcon />
        Paste
      </ContextMenu.Item>
      <ContextMenu.Item
        disabled={editor.isEmpty}
        onSelect={() => selectAllInEditor(editor, options)}
      >
        <ListChecksIcon />
        Select all
      </ContextMenu.Item>
    </>
  )
}
