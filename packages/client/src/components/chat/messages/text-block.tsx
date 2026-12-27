import { isSkillLinkPart } from '@/lib/chat/parts'
import type { SkillMentionInfo } from '@/lib/markdown/remark'
import type { TranscriptLinkPreview } from '@cv/convex/validators/linkPreviews'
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
  part: TextUIPart
  messageParts?: UIMessage['parts']
  segmentIndex?: number
  index?: number
  linkPreviews?: TranscriptLinkPreview[]
}

export function TextBlock({
  part,
  messageParts,
  segmentIndex,
  index,
  linkPreviews,
}: TextBlockProps) {
  const message = useMessage()
  const editCtx = useMessageEdit()
  const isEditing = message != null && editCtx?.editingMessageId === message.id
  const showPreviews = !isEditing && part.state !== 'streaming'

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
        <SmoothText part={part} skillMentions={skillMentions} />
      </EditableText>
      {showPreviews && linkPreviews && (
        <LinkPreviews text={part.text} previews={linkPreviews} />
      )}
    </>
  )
}
