import { PromptContentEditor } from '@/components/chat/prompts/prompt-content-editor'
import { ConfirmDialog, Dialog, RippleButton } from '@/components/ui'
import { formatMarkdown } from '@/lib/markdown/format'
import { useState } from 'react'

export type TextPromptEditorProps = {
  title: string
  value: string
  defaultValue: string
  fullscreenId: string
  placeholder: string
  resetTitle: string
  resetDescription: string
  onSave: (value: string) => void
  onClose: () => void
}

/** Modal editor for a single customizable prompt string with reset support. */
export function TextPromptEditor({
  title,
  value,
  defaultValue,
  fullscreenId,
  placeholder,
  resetTitle,
  resetDescription,
  onSave,
  onClose,
}: TextPromptEditorProps) {
  const [content, setContent] = useState(value)
  // Compare edits with the editor's serialization as well as the stored text
  const [baseline, setBaseline] = useState(value)
  const formattedContent = formatMarkdown(content)
  const savedContent = formatMarkdown(value)
  const unchanged = formattedContent === savedContent || formattedContent === baseline
  const isDefault = formattedContent === defaultValue
    || (savedContent === defaultValue && unchanged)

  function save() {
    if (!unchanged) onSave(formattedContent)
    onClose()
  }

  return (
    <Dialog open animateOnMount onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content
        showCloseButton={false}
        className='grid h-(--dialog-max-height,calc(100svh-2rem)) max-h-180 max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden'
      >
        <Dialog.Header>
          <Dialog.Title>{title}</Dialog.Title>
        </Dialog.Header>
        <PromptContentEditor
          value={content}
          onChange={setContent}
          onBaseline={setBaseline}
          fullscreenId={fullscreenId}
          placeholder={placeholder}
        />
        <Dialog.Footer className='flex-row justify-between sm:justify-between'>
          <ConfirmDialog
            variant='destructive'
            title={resetTitle}
            description={resetDescription}
            confirmText='Reset'
            onConfirm={() => setContent(defaultValue)}
            layer={55}
          >
            <RippleButton variant='input' disabled={isDefault}>
              Reset
            </RippleButton>
          </ConfirmDialog>
          <div className='flex gap-2'>
            <RippleButton variant='input' onClick={onClose}>
              Cancel
            </RippleButton>
            <RippleButton onClick={save}>Save</RippleButton>
          </div>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  )
}
