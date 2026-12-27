import { WorkspacePickerDialog } from '@/components/chat/sessions/workspace-picker-dialog'
import { Input, RippleButton } from '@/components/ui'
import type { ToolkitFeedback as Feedback } from '@/lib/chat/toolkits'
import { useState } from 'react'

import { ToolkitFeedback } from './toolkit-feedback'

type Props = {
  busy?: boolean
  feedback?: Feedback
  onLink: (root: string) => void
}

/** Collects the toolkit directory for an explicit link request. */
export function ToolkitLink({ busy, feedback, onLink }: Props) {
  const [root, setRoot] = useState('')
  const [browsing, setBrowsing] = useState(false)

  return (
    <>
      <div className='flex flex-wrap items-center gap-2'>
        <Input
          className='min-w-48 flex-1'
          aria-label='Toolkit directory'
          placeholder='Toolkit directory'
          value={root}
          onValueChange={setRoot}
        />
        <RippleButton
          type='button'
          variant='input'
          disabled={busy}
          onClick={() => setBrowsing(true)}
        >
          Browse
        </RippleButton>
        <RippleButton
          type='button'
          disabled={busy || !root.trim()}
          onClick={() => onLink(root.trim())}
        >
          Link
        </RippleButton>
        <ToolkitFeedback className='basis-full' feedback={feedback} />
      </div>
      <WorkspacePickerDialog
        open={browsing}
        onOpenChange={setBrowsing}
        title='Select a toolkit directory'
        initialPath={root.trim()}
        onSelect={setRoot}
      />
    </>
  )
}
