import { MarkdownVariants } from '@/components/markdown/variants'
import { Skeleton } from '@/components/ui/skeleton'
import { type MessageNavigationProps, useMessageDestinations } from '@/hooks/chat/message-list/destinations'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useClampedText } from '@/hooks/clamped-text'
import { cn } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex/react'
import { useCallback } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

import { NavigationRail } from '../navigation-rail'

export function MessageNavigation(props: MessageNavigationProps) {
  const { inset } = props
  const { items, active, jump } = useMessageDestinations(props)
  const destination = useCallback(
    (index: number) => {
      const { id, role } = items[index]!
      const name = role === 'user' ? 'User message' : 'Assistant reply'
      return {
        key: id,
        label: `${name} · ${index + 1} of ${items.length}`,
        preview: <MessagePreview messageId={id} />,
      }
    },
    [items],
  )
  if (!items.length) return null

  return (
    <div className='message-navigation-gutter pointer-events-none sticky top-0 z-10 h-0 shrink-0 self-end'>
      <div
        data-slot='message-navigation'
        className='absolute right-(--chat-rail-inset) w-(--chat-rail-width)'
        style={{
          '--rail-top': `${inset.top}px`,
          '--rail-bottom': `${inset.bottom}px`,
        } as React.CSSProperties}
      >
        <NavigationRail
          side='right'
          label='Jump to message'
          previewClassName='bg-popover text-popover-foreground ring-foreground/10 max-w-[min(22rem,75vw)] rounded-xl px-3.5 py-3 text-sm shadow-md ring-1 has-[>[data-slot=tooltip-arrow]:only-child]:hidden'
          count={items.length}
          active={active}
          destination={destination}
          jump={jump}
        />
      </div>
    </div>
  )
}

// Keep previews passive. Hovering should never load media or open links.
const previewComponents: Components = {
  ...MarkdownVariants.slim,
  a: ({ children }) => <span className='text-primary underline'>{children}</span>,
  img: ({ alt }) => <span className='text-muted-foreground'>{alt || 'Image'}</span>,
  pre: ({ children }) => <pre className='whitespace-pre-wrap'>{children}</pre>,
  blockquote: ({ children }) => (
    <blockquote className='border-primary/50 border-l-2 pl-2 italic'>
      {children}
    </blockquote>
  ),
}

function MessagePreview({ messageId }: { messageId: Id<'messages'> }) {
  const sessionId = useActiveSessionId()
  const preview = useQuery(
    api.chat.messageDestinationPreview,
    sessionId
      ? { sessionId: sessionId as Id<'sessions'>, messageId }
      : 'skip',
  )
  const { text, overflow } = useClampedText<HTMLDivElement>(preview ?? '')
  if (preview === undefined) return <Skeleton className='h-4 w-48 max-w-full' />
  if (!preview) return null

  return (
    <div
      ref={text}
      data-slot='message-navigation-preview'
      className={cn(
        'max-h-[min(11rem,40dvh)] overflow-hidden',
        overflow && 'mask-b-from-[calc(100%-2rem)]',
      )}
      style={{ fontFamily: 'var(--chat-font-family)' }}
    >
      <Markdown
        components={previewComponents}
        remarkPlugins={[remarkBreaks, remarkGfm]}
        skipHtml
      >
        {preview}
      </Markdown>
    </div>
  )
}
