import { ShrinkIcon } from '@/components/ui/icons'
import { useCollapsible } from '@/hooks/chat/collapsible'
import { useNoteExpansion } from '@/hooks/chat/note-expansion'
import { isMessageStreaming } from '@/lib/chat'
import type { FooterNotes, MessageRow } from '@/lib/chat/rows'
import { isTextUIPart } from '@/lib/chat/ui-parts'
import type { UIMessage } from 'ai'
import { type ReactNode, useCallback, useId } from 'react'

import { CollapsibleContent, CollapsibleTrigger } from './collapsible-block'
import { EditableText } from './editor/editable-text'
import { FooterNotesContent, FooterNotesTrigger } from './footer-notes'
import { useHeaderThoughts } from './header-thoughts'
import { useMessageList } from './message-list/message-list-context'
import { ReasoningDisclosure } from './reasoning-header'
import { SmoothText } from './smooth-text'

type SummaryWithReasoningProps = { message: UIMessage; row: MessageRow }

export function SummaryWithReasoning({ message, row }: SummaryWithReasoningProps) {
  const thoughts = useHeaderThoughts(row.reasoning)
  if (!thoughts.length) {
    return <SummaryBlock message={message} notes={row.notes} />
  }

  return (
    <ReasoningDisclosure
      row={row}
      thoughts={thoughts}
      openKey={`${message.id}:v${
        thoughts[0].record?.selectedVersion ?? 1
      }:summary-reasoning`}
    >
      {({ trigger, body }) => (
        <SummaryBlock
          message={message}
          notes={row.notes}
          action={trigger}
          reasoning={body}
        />
      )}
    </ReasoningDisclosure>
  )
}

type SummaryBlockProps = {
  message: UIMessage
  notes?: FooterNotes
  action?: ReactNode
  reasoning?: ReactNode
}

export function SummaryBlock({
  message,
  notes,
  action,
  reasoning,
}: SummaryBlockProps) {
  const isStreaming = isMessageStreaming(message)
  const textPart = message.parts.find(isTextUIPart)
  const [open, setOpen] = useCollapsible(message.id)
  const [notesExpanded, setNotesExpanded] = useNoteExpansion(notes?.key ?? '')
  const contentId = useId()
  const notesContentId = useId()
  const list = useMessageList()
  const notesOpen = Boolean(notes && notesExpanded)

  const toggleNotes = useCallback(() => {
    if (!notes) return
    list?.onLayoutChange()
    setNotesExpanded(!notesExpanded)
  }, [notes, list, setNotesExpanded, notesExpanded])

  if (!textPart && !action && !notes) return null

  const label = isStreaming ? 'Summarizing…' : 'Summary'
  const canExpand = Boolean(textPart)
  const isOpen = canExpand && open
  const hasTrailing = Boolean(notes || action)

  function toggle() {
    if (!canExpand) return
    list?.onLayoutChange(!open ? 'top' : undefined)
    setOpen(!open)
  }

  return (
    <div
      data-slot='summary-block'
      data-open={isOpen}
      className='chat-block-inset-surface w-full min-w-0 px-(--work-body-padding) py-1.5'
    >
      <div className='flex items-center justify-between gap-2'>
        <CollapsibleTrigger
          data-block-trigger=''
          className='disabled:opacity-100'
          label={label}
          leadingIcon={
            <ShrinkIcon aria-hidden className='text-muted-foreground size-3.5' />
          }
          isOpen={isOpen}
          shimmer={isStreaming}
          showChevron={canExpand}
          alwaysShowChevron={canExpand}
          disabled={!canExpand}
          aria-controls={canExpand ? contentId : undefined}
          onClick={toggle}
        />
        {hasTrailing && (
          <div className='flex shrink-0 items-center gap-3 pr-(--work-body-padding)'>
            {notes && (
              <FooterNotesTrigger
                notes={notes}
                open={notesOpen}
                contentId={notesContentId}
                onToggle={toggleNotes}
              />
            )}
            {action}
          </div>
        )}
      </div>
      {reasoning && <div className='px-(--work-body-padding) pb-1'>{reasoning}</div>}
      {notes && (
        <CollapsibleContent open={notesOpen} id={notesContentId}>
          <div className='px-(--work-body-padding) pb-2'>
            <FooterNotesContent notes={notes} />
          </div>
        </CollapsibleContent>
      )}
      {textPart && (
        <CollapsibleContent open={isOpen} id={contentId}>
          <div className='px-(--work-body-padding) pt-2 pb-2.5'>
            <EditableText
              data-slot='summary-block'
              part={textPart}
              className='opacity-85'
              style={{
                fontFamily: 'var(--chat-font-family)',
                fontSize: 'var(--chat-font-size)',
              }}
            >
              <SmoothText part={textPart} />
            </EditableText>
          </div>
        </CollapsibleContent>
      )}
    </div>
  )
}
