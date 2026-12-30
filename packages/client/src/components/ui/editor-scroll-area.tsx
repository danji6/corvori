import { EditorContextMenu } from '@/components/ui/editor-context-menu'
import { cn } from '@/lib/utils'
import { EditorContent } from '@tiptap/react'
import type { ComponentProps, ReactNode } from 'react'

export type EditorScrollAreaProps = ComponentProps<typeof EditorContent> & {
  toolbar: ReactNode
  /** Keep the single wrapping block when clearing or selecting a single-block doc. */
  preserveBlock?: boolean
}

/** Shares the native scroll viewport between the sticky toolbar and TipTap. */
export function EditorScrollArea({
  className,
  toolbar,
  preserveBlock,
  editor,
  ...props
}: EditorScrollAreaProps) {
  return (
    <div
      data-slot='editor-scroll-area'
      className='flex min-h-0 flex-1 flex-col overflow-auto'
    >
      {toolbar}
      <EditorContextMenu editor={editor} preserveBlock={preserveBlock}>
        <EditorContent className={cn('grow', className)} editor={editor} {...props} />
      </EditorContextMenu>
    </div>
  )
}
