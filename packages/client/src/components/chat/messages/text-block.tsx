import { useSessionParticipants } from '@/hooks/chat/participants'
import { isOptimisticMessageId } from '@/lib/chat/message-uploads'
import { isSkillLinkPart } from '@/lib/chat/parts'
import type { ParticipantMentionInfo, SkillMentionInfo } from '@/lib/markdown/remark'
import type { TranscriptLinkPreview } from '@cv/convex/validators/linkPreviews'
import type { MessageMention } from '@cv/convex/validators/messages'
import type { TextUIPart, UIMessage } from 'ai'
import { useMemo } from 'react'

import { EditableText } from './editor/editable-text'
import { useMessageEdit } from './editor/message-edit-context'
import { LinkPreviews } from './link-previews'
import { useMessage } from './message-context'
import { SmoothText } from './smooth-text'

const fontStyle = {
  fontFamily: 'var(--chat-font-family)',
  fontSize: 'var(--chat-font-size)',
}

export type TextBlockProps = {
  agentLinks?: boolean
  part: TextUIPart
  messageParts?: UIMessage['parts']
  segmentIndex?: number
  index?: number
  linkPreviews?: TranscriptLinkPreview[]
  mentions?: readonly MessageMention[]
}

export function TextBlock({
  agentLinks,
  part,
  messageParts,
  segmentIndex,
  index,
  linkPreviews,
  mentions,
}: TextBlockProps) {
  const message = useMessage()
  const editCtx = useMessageEdit()
  const participants = useSessionParticipants()
  const isEditing = message != null && editCtx?.editingMessageId === message.id
  const showPreviews = !isEditing && part.state !== 'streaming'

  // dprint-ignore
  const participantMentions = useMemo<readonly ParticipantMentionInfo[] | undefined>(() => {
    if (mentions?.length) return mentions
    const isLive = part.state === 'streaming'
      || (message != null && isOptimisticMessageId(message.id))
    if (!isLive || !part.text.includes('@') || !participants.length) {
      return undefined
    }
    return participants.map(({ kind, id, name }) => ({ kind, id, name }))
  }, [mentions, part.state, part.text, message, participants])

  const skillMentions = useMemo<SkillMentionInfo[] | undefined>(() => {
    if (!messageParts?.length) return undefined
    const mentions: SkillMentionInfo[] = []
    for (const raw of messageParts) {
      const item: unknown = raw
      if (!isSkillLinkPart(item)) continue
      mentions.push({
        name: item.name,
        skillId: item.skillId,
        path: item.path,
        origin: item.origin,
      })
    }
    return mentions.length ? mentions : undefined
  }, [messageParts])

  if (!part.text) return null

  return (
    <>
      <EditableText
        data-slot='text-block'
        data-quote-part={index === undefined
          ? undefined
          : `${segmentIndex ?? 0}:${index}`}
        part={part}
        segmentIndex={segmentIndex}
        index={index}
        style={fontStyle}
      >
        <SmoothText
          agentLinks={agentLinks}
          part={part}
          skillMentions={skillMentions}
          participantMentions={participantMentions}
        />
      </EditableText>
      {showPreviews && linkPreviews && (
        <LinkPreviews text={part.text} previews={linkPreviews} />
      )}
    </>
  )
}
