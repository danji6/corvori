import type { PartMetadata, UIMessageType } from '@/lib/chat'
import type { FileLinkPart, PartGroup, PlanLinkPart, ShellReportPart, SideChatMessagePart, SkillLinkPart, SubagentReportPart } from '@/lib/chat/parts'
import { isFileLinkPart, isPlanLinkPart, isShellReportPart, isSideChatMessagePart, isSkillLinkPart, isSubagentReportPart } from '@/lib/chat/parts'
import { isTextUIPart, isToolUIPart } from '@/lib/chat/ui-parts'
import type { TranscriptLinkPreview } from '@cv/convex/validators/linkPreviews'
import type { MessageMention } from '@cv/convex/validators/messages'
import { isMentionYieldPart } from '@cv/core/utils/yield'
import type { UIMessage } from 'ai'
import { memo } from 'react'

import { SideChatMessageBlock } from '../side-chats/side-chat-message-block'
import { SubagentReportBlock } from '../subagents/subagent-report-block'
import { FileBlock } from './file-block'
import { FileLinkBlock } from './file-link-block'
import { PlanLinkBlock } from './plan-link-block'
import { ShellReportBlock } from './shell-report-block'
import { SkillLinkBlock } from './skill-link-block'
import { SummaryBlock } from './summary-block'
import { TextBlock } from './text-block'
import { SubagentGroupBlock } from './tools/subagent-group-block'
import { ToolPartBlock } from './tools/tool-part-block'
import { MentionYieldBlock } from './tools/yield-block'

export type RenderGroupProps = {
  message: UIMessage
  group: PartGroup
  /** The segment holding this group (part indices are intra-segment). */
  segmentIndex?: number
  type?: UIMessageType
  attachmentIds?: Record<string, string>
  partMeta?: PartMetadata
  linkPreviews?: TranscriptLinkPreview[]
  mentions?: MessageMention[]
}

export const RenderGroup = memo(function RenderGroup(props: RenderGroupProps) {
  const { group, attachmentIds, partMeta } = props

  if (group.type === 'files') {
    return <FileBlock parts={group.parts} attachmentIds={attachmentIds} />
  }

  if (group.type === 'tools') {
    return (
      <SubagentGroupBlock
        messageId={props.message.id}
        parts={group.parts}
        toolErrors={partMeta?.toolErrors}
      />
    )
  }

  const { part } = group

  if (isFileLinkPart(part)) {
    return <FileLinkBlock path={(part as FileLinkPart).path} />
  }

  if (isSkillLinkPart(part)) {
    return <SkillLinkBlock part={part as SkillLinkPart} />
  }

  if (isPlanLinkPart(part)) {
    return <PlanLinkBlock status={(part as PlanLinkPart).snapshot.status} />
  }

  if (isSubagentReportPart(part)) {
    return <SubagentReportBlock part={part as SubagentReportPart} />
  }

  if (isSideChatMessagePart(part)) {
    return <SideChatMessageBlock part={part as SideChatMessagePart} />
  }

  if (isShellReportPart(part)) {
    return (
      <ShellReportBlock
        part={part as ShellReportPart}
        messageId={props.message.id}
      />
    )
  }

  if (isMentionYieldPart(part)) {
    return <MentionYieldBlock part={part} messageId={props.message.id} />
  }

  if (isToolUIPart(part) && part.type !== 'dynamic-tool') {
    const forceError = Boolean(partMeta?.toolErrors?.includes(part.toolCallId))
    return (
      <ToolPartBlock
        part={part}
        messageId={props.message.id}
        forceError={forceError}
        alwaysExpand={props.message.role === 'user'}
      />
    )
  }

  const { message, type } = props

  if (isTextUIPart(part)) {
    switch (type) {
      case 'summary':
        return <SummaryBlock message={message} />
      default:
        return (
          <TextBlock
            agentLinks={message.role === 'assistant'}
            part={part}
            messageParts={message.parts}
            segmentIndex={props.segmentIndex ?? 0}
            index={group.index}
            linkPreviews={props.linkPreviews}
            mentions={props.mentions}
          />
        )
    }
  }

  return null
})
