import { KatexMath, MarkdownContext, type MarkdownContextProps, MarkdownRenderer, matchMathClass } from '@/components/markdown'
import { T } from '@/components/ui/typography'
import { useMathMode } from '@/hooks/chat/resolved-settings'
import { useSmoothedText } from '@/hooks/chat/smoothed-text'
import { useStreamingCursor } from '@/hooks/chat/streaming-cursor'
import type { MathMode } from '@/lib/chat'
import { autoCloseMarkdown, splitAtLastBlock } from '@/lib/markdown/helpers'
import { type MarkdownComponents, type ParticipantMentionInfo, remarkStreamingCursor, type SkillMentionInfo } from '@/lib/markdown/remark'
import { cn } from '@/lib/utils'
import type { ReasoningUIPart, TextUIPart } from 'ai'
import { memo, useMemo } from 'react'

import { AgentAnchor, remarkDriveLinks } from '../files/agent-anchor'
import { StreamingCodeBlock } from './streaming-code-block'

type SmoothTextProps = {
  agentLinks?: boolean
  part: TextUIPart | ReasoningUIPart
  skillMentions?: readonly SkillMentionInfo[]
  participantMentions?: readonly ParticipantMentionInfo[]
}

const VIEWER_MARKDOWN_CONTEXT: MarkdownContextProps = { isViewer: true }
const STREAMING_TAIL_REMARK_PLUGINS = [remarkStreamingCursor]

function StreamingCursor() {
  return <span aria-hidden='true' className='streaming-cursor' />
}

const SMOOTH_TEXT_COMPONENTS: MarkdownComponents = {
  h1: (props) => <T.h1 className='mt-6' {...props} />,
  h2: (props) => <T.h2 className='mt-4' {...props} />,
  h3: (props) => <T.h3 className='mt-4' {...props} />,
  h4: (props) => <T.h4 className='mt-4' {...props} />,
  pre({ children }) {
    return <>{children}</>
  },
  table({ children, className, ...props }) {
    return (
      <div className='mt-4 overflow-x-auto'>
        <T.table className={cn('my-0', className)} {...props}>
          {children}
        </T.table>
      </div>
    )
  },
  img({ src, alt, className, ...props }) {
    return (
      // biome-ignore lint/performance/noImgElement: N/A
      <img
        src={src}
        alt={alt}
        className={cn('w-full object-contain', className)}
        {...props}
      />
    )
  },
  code({ node, className, children, ...props }) {
    const display = matchMathClass(className)
    if (display !== null) {
      return <KatexMath latex={String(children)} display={display} />
    }
    const match = /language-(\w+)/.exec(className || '')
    const nodeProps = node?.properties as
      | Record<string, unknown>
      | undefined
    const cursor = nodeProps?.dataStreamingCursor === 'true'
    const isInline = !match
      && !(node?.data as { hProperties?: { language?: string } })?.hProperties
        ?.language

    if (isInline && typeof children === 'string') {
      const isMultiline = children.includes('\n')
      if (!isMultiline) {
        return (
          <T.inlineCode className={className} {...props}>
            {children}
          </T.inlineCode>
        )
      }
    }

    return (
      <StreamingCodeBlock className={className} cursor={cursor}>
        {children}
      </StreamingCodeBlock>
    )
  },
  'md-streaming-cursor': StreamingCursor,
}

const AGENT_COMPONENTS = { ...SMOOTH_TEXT_COMPONENTS, a: AgentAnchor }
const AGENT_LINKS = [remarkDriveLinks]
const AGENT_TAIL = [remarkDriveLinks, remarkStreamingCursor]

// Keep completed blocks stable while the tail is streaming.
const CommittedMarkdown = memo(function CommittedMarkdown({
  text,
  agentLinks,
  mathMode,
  skillMentions,
  participantMentions,
}: {
  text: string
  agentLinks?: boolean
  mathMode: MathMode
  skillMentions?: readonly SkillMentionInfo[]
  participantMentions?: readonly ParticipantMentionInfo[]
}) {
  return (
    <MarkdownRenderer
      components={agentLinks ? AGENT_COMPONENTS : SMOOTH_TEXT_COMPONENTS}
      remarkPlugins={agentLinks ? AGENT_LINKS : undefined}
      enableBreaks
      mathMode={mathMode}
      skillMentions={skillMentions}
      participantMentions={participantMentions}
    >
      {text}
    </MarkdownRenderer>
  )
})

function SmoothTextComponent({
  agentLinks,
  part,
  skillMentions,
  participantMentions,
}: SmoothTextProps) {
  const text = part.text
  const isStreaming = part.state === 'streaming'
  const streamingCursor = useStreamingCursor(text, isStreaming)
  const mathMode = useMathMode()

  const { text: displayedText } = useSmoothedText(text, isStreaming, { fade: false })

  const [committed, tail] = useMemo(
    () => (isStreaming ? splitAtLastBlock(displayedText) : [displayedText, '']),
    [displayedText, isStreaming],
  )

  // splitAtLastBlock guarantees committed ends outside any fenced code block
  const tailMd = useMemo(
    () => (isStreaming && tail ? autoCloseMarkdown(tail) : tail),
    [tail, isStreaming],
  )

  return (
    <MarkdownContext.Provider value={VIEWER_MARKDOWN_CONTEXT}>
      <div className={cn('chat-markdown', streamingCursor)}>
        {committed && (
          <CommittedMarkdown
            agentLinks={agentLinks}
            text={committed}
            mathMode={mathMode}
            skillMentions={skillMentions}
            participantMentions={participantMentions}
          />
        )}
        {tailMd && (
          <MarkdownRenderer
            components={agentLinks ? AGENT_COMPONENTS : SMOOTH_TEXT_COMPONENTS}
            enableBreaks
            mathMode={mathMode}
            skillMentions={skillMentions}
            participantMentions={participantMentions}
            remarkPlugins={agentLinks ? AGENT_TAIL : STREAMING_TAIL_REMARK_PLUGINS}
          >
            {tailMd}
          </MarkdownRenderer>
        )}
      </div>
    </MarkdownContext.Provider>
  )
}

export type { SmoothTextProps }
export const SmoothText = memo(SmoothTextComponent)
