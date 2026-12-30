import { ContextMenu } from '@/components/ui/context-menu'
import { EditorContextMenu as BaseEditorContextMenu } from '@/components/ui/editor-context-menu'
import { PlayIcon, ScrollTextIcon, SparklesIcon } from '@/components/ui/icons'
import { useOpenScriptManager } from '@/hooks/chat/script-manager'
import { useScripts } from '@/hooks/chat/scripts'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import type { Editor } from '@tiptap/react'
import { useState } from 'react'

import { applyScript } from '../apply-script'
import { ScriptIcon } from './script-toolbar'

type EditorContextMenuProps = {
  editor: Editor | null
  children: React.ReactNode
  onCancel?: () => void
  onReword?: (editor: Editor) => void
}

export function EditorContextMenu({
  editor,
  children,
  onCancel,
  onReword,
}: EditorContextMenuProps) {
  const [open, setOpen] = useState(false)

  return (
    <BaseEditorContextMenu
      editor={editor}
      touch
      showHistory={false}
      onOpenChange={setOpen}
      extraItems={editor && (
        <MessageEditorExtraItems editor={editor} onReword={onReword} />
      )}
    >
      <div
        data-slot='editor-container'
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || open || !onCancel) return
          event.preventDefault()
          onCancel()
        }}
      >
        {children}
      </div>
    </BaseEditorContextMenu>
  )
}

function canRewordEditorSelection(editor: Editor) {
  const { from, to, empty } = editor.state.selection
  if (empty) return false
  const text = editor.state.doc.textBetween(from, to, '\n').trim()
  return Boolean(text) && text.length <= MAX_REWORD_SELECTION_CHARS
}

function MessageEditorExtraItems({
  editor,
  onReword,
}: {
  editor: Editor
  onReword?: (editor: Editor) => void
}) {
  const canReword = Boolean(onReword) && canRewordEditorSelection(editor)

  return (
    <>
      {onReword && (
        <>
          <ContextMenu.Item
            disabled={!canReword}
            onSelect={() => onReword(editor)}
          >
            <SparklesIcon />
            Reword Selection
          </ContextMenu.Item>
          <ContextMenu.Separator />
        </>
      )}
      <ScriptMenuItems editor={editor} />
    </>
  )
}

function ScriptMenuItems({ editor }: { editor: Editor }) {
  const openScriptManager = useOpenScriptManager()
  const { scripts, loaded } = useScripts()

  return (
    <>
      <ContextMenu.Item onSelect={openScriptManager}>
        <ScrollTextIcon />
        Scripts
      </ContextMenu.Item>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger>
          <PlayIcon />
          Run Script…
        </ContextMenu.SubTrigger>
        <ContextMenu.SubContent className='max-h-[calc(100dvh-var(--bar-height,0px)-1rem)] overflow-y-auto overscroll-contain'>
          {!scripts.length && (
            <ContextMenu.Item disabled>
              {loaded ? 'No scripts' : 'Loading scripts…'}
            </ContextMenu.Item>
          )}
          {scripts.map((script) => (
            <ContextMenu.Item
              key={script.id}
              onSelect={() => applyScript(editor, script.code)}
            >
              <span aria-hidden='true'>
                <ScriptIcon script={script} />
              </span>
              <span className='truncate'>{script.name}</span>
            </ContextMenu.Item>
          ))}
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
    </>
  )
}
