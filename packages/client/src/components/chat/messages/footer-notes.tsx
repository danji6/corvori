import { Accordion, RippleButton } from '@/components/ui'
import { CornerDownRightIcon, type IconComponent, NotepadTextIcon } from '@/components/ui/icons'
import { useChatMessage } from '@/hooks/chat'
import type { FooterHandoff } from '@/lib/chat/parts'
import type { FooterNotes } from '@/lib/chat/rows'

import { CollapsibleBlock } from './collapsible-block'
import { chipPresentation, HiddenChip, HiddenChipMenu } from './hidden-chip'
import { HiddenNoteContent } from './hidden-note-content'
import { NoteGroupMenu } from './note-group-block'

type FooterNotesTriggerProps = {
  notes?: FooterNotes
  handoff?: FooterHandoff
  open: boolean
  contentId: string
  onToggle: () => void
}

/** Inline footer trigger for trailing notes and hand-offs, mirroring ReasoningHeader. */
export function FooterNotesTrigger({
  notes,
  handoff,
  open,
  contentId,
  onToggle,
}: FooterNotesTriggerProps) {
  const messageIds = notes?.messageIds ?? []
  const count = messageIds.length + (handoff ? 1 : 0)

  if (count === 0) return null

  if (handoff && messageIds.length === 0) {
    return (
      <FooterTriggerButton
        icon={CornerDownRightIcon}
        label='Handoff'
        open={open}
        contentId={contentId}
        onToggle={onToggle}
      />
    )
  }

  if (!handoff && messageIds.length === 1) {
    return (
      <SingleFooterNoteTrigger
        messageId={messageIds[0]!}
        open={open}
        contentId={contentId}
        onToggle={onToggle}
      />
    )
  }

  const trigger = (
    <FooterTriggerButton
      icon={NotepadTextIcon}
      label={`${count} notes`}
      open={open}
      contentId={contentId}
      onToggle={onToggle}
    />
  )

  return handoff
    ? trigger
    : <NoteGroupMenu messageIds={messageIds}>{trigger}</NoteGroupMenu>
}

function SingleFooterNoteTrigger({
  messageId,
  open,
  contentId,
  onToggle,
}: {
  messageId: string
  open: boolean
  contentId: string
  onToggle: () => void
}) {
  const { message, messageMeta } = useChatMessage(messageId)
  const presentation = chipPresentation(messageMeta, message ?? undefined)
  const button = (
    <FooterTriggerButton
      icon={presentation.icon}
      label={presentation.label}
      open={open}
      contentId={contentId}
      onToggle={onToggle}
    />
  )

  if (!message) return button

  return (
    <HiddenChipMenu
      message={message}
      record={messageMeta}
      presentation={presentation}
    >
      {button}
    </HiddenChipMenu>
  )
}

function FooterTriggerButton({
  icon: Icon,
  label,
  open,
  contentId,
  onToggle,
}: {
  icon: IconComponent
  label: string
  open: boolean
  contentId: string
  onToggle: () => void
}) {
  return (
    <RippleButton
      variant='stealth'
      size={null}
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={contentId}
      aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
      data-slot='footer-notes-trigger'
      className='-mx-1.5 -my-1 flex min-h-0 min-w-0 shrink items-center justify-start gap-0 overflow-clip rounded-lg px-1.5 py-1 text-left'
    >
      <Icon className='text-muted-foreground/80 mr-1.5 size-3.5 shrink-0' />
      <span className='text-muted-foreground/80 min-w-0 truncate text-xs font-normal'>
        {label}
      </span>
      <span className='chat-reasoning-header-chevron shrink-0'>
        <Accordion.Icon
          aria-hidden
          isExpanded={open}
          className='text-muted-foreground size-3.5 shrink-0'
        />
      </span>
    </RippleButton>
  )
}

/** Expanded note body rendered inside the footer surface. */
export function FooterNotesContent({
  notes,
  handoff,
}: {
  notes?: FooterNotes
  handoff?: FooterHandoff
}) {
  const messageIds = notes?.messageIds ?? []

  if (handoff && messageIds.length === 0) {
    return <FooterHandoffBody handoff={handoff} />
  }

  if (!handoff && messageIds.length === 1) {
    return <SingleFooterNoteBody messageId={messageIds[0]!} />
  }

  return (
    <div data-slot='footer-notes-list' className='flex flex-col gap-0.5 pt-2.5'>
      {handoff && <FooterHandoffChip handoff={handoff} />}
      {messageIds.map((id) => <FooterNoteChip key={id} messageId={id} />)}
    </div>
  )
}

function handoffDescription(handoff: FooterHandoff) {
  return handoff.accepted
    ? `Handed the turn to ${handoff.agent}`
    : 'Hand-off cancelled'
}

function FooterHandoffBody({ handoff }: { handoff: FooterHandoff }) {
  return (
    <div
      data-slot='footer-note-content'
      className='pt-3 wrap-anywhere select-text'
      style={{
        fontFamily: 'var(--chat-font-family)',
        fontSize: 'var(--chat-font-size)',
      }}
    >
      <p>{handoffDescription(handoff)}</p>
      {!handoff.accepted && handoff.reason && (
        <p className='text-muted-foreground mt-1 text-xs'>{handoff.reason}</p>
      )}
    </div>
  )
}

function FooterHandoffChip({ handoff }: { handoff: FooterHandoff }) {
  const reason = !handoff.accepted ? handoff.reason : undefined

  return (
    <CollapsibleBlock
      label={handoffDescription(handoff)}
      leadingIcon={
        <CornerDownRightIcon className='text-muted-foreground size-3.5 shrink-0' />
      }
      canExpand={Boolean(reason)}
      dense
      surface='inset'
    >
      {reason && (
        <p className='text-muted-foreground text-xs wrap-anywhere select-text'>
          {reason}
        </p>
      )}
    </CollapsibleBlock>
  )
}

function SingleFooterNoteBody({ messageId }: { messageId: string }) {
  const { message, messageMeta } = useChatMessage(messageId)
  if (!message) return null

  return (
    <div
      data-slot='footer-note-content'
      data-message-id={messageId}
      className='pt-3 wrap-anywhere select-text'
      style={{
        fontFamily: 'var(--chat-font-family)',
        fontSize: 'var(--chat-font-size)',
      }}
    >
      <HiddenNoteContent message={message} record={messageMeta} />
    </div>
  )
}

function FooterNoteChip({ messageId }: { messageId: string }) {
  const { message, messageMeta } = useChatMessage(messageId)
  if (!message) return null

  return <HiddenChip message={message} record={messageMeta} placement='inline' />
}
