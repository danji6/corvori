import { TextPromptEditor } from '@/components/chat/prompts/text-prompt-editor'
import { DEFAULT_TITLE_SYSTEM_PROMPT } from '@cv/core/title-generation'

type TitlePromptEditorProps = {
  value: string
  onSave: (value: string) => void
  onClose: () => void
}

export function TitlePromptEditor({
  value,
  onSave,
  onClose,
}: TitlePromptEditorProps) {
  return (
    <TextPromptEditor
      title='Title prompt'
      value={value}
      defaultValue={DEFAULT_TITLE_SYSTEM_PROMPT}
      fullscreenId='title-prompt'
      placeholder='Write your title system prompt…'
      resetTitle='Reset title prompt?'
      resetDescription='This will replace your current title prompt with the default prompt.'
      onSave={onSave}
      onClose={onClose}
    />
  )
}
