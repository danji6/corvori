import type { OverlayInset } from '@/components/chat/messages/message-list/message-list-content'
import type { MessageListHandle } from '@/components/chat/messages/message-list/message-list-handle'
import type { MessageRow } from '@/lib/chat/rows'
import type { ScrollViewport } from '@/lib/scroll-viewport'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { usePaginatedQuery } from 'convex/react'
import { type RefObject, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

export type MessageNavigationProps = {
  sessionId: Id<'sessions'>
  afterPosition?: string
  viewport: ScrollViewport
  inset: OverlayInset
  rows: readonly MessageRow[]
  virtualizer: RefObject<WindowVirtualizerHandle | null>
  atTail: boolean
  onNavigate?: () => void
  requestScrollToMessage: MessageListHandle['requestScrollToMessage']
}

const PAGE_SIZE = 100

/** Load identities newest first, independently of the transcript's moving window. */
function useHistory(sessionId: Id<'sessions'>, afterPosition?: string) {
  const { results, loadMore, status } = usePaginatedQuery(
    api.chat.messageDestinations,
    { sessionId, afterPosition },
    { initialNumItems: PAGE_SIZE },
  )

  useEffect(() => {
    if (status === 'CanLoadMore') loadMore(PAGE_SIZE)
  }, [status, loadMore])

  return useMemo(() => {
    const items = [...results].reverse()
    const indices = new Map<string, number>()
    items.forEach(({ id }, index) => indices.set(id, index))
    return { items, indices }
  }, [results])
}

type PositionOptions = Pick<
  MessageNavigationProps,
  'rows' | 'virtualizer' | 'viewport' | 'inset' | 'atTail'
>

/** Skip non-message rows at the reading edge, including context dividers. */
function readingPosition(
  { rows, virtualizer, viewport, inset, atTail }: PositionOptions,
  indices: Map<string, number>,
) {
  const view = virtualizer.current
  if (!view) return
  const top = viewport.getScrollTop()
  const bottom = viewport.getScrollHeight() - viewport.getClientHeight()
  if (atTail && top >= bottom - 1) return rows.at(-1)?.messageId
  const first = view.findItemIndex(top + inset.top + 1)
  for (let i = first; i < rows.length; i++) {
    const id = rows[i]?.messageId
    if (id && indices.has(id)) return id
  }
}

/** Keep an explicit selection through the asynchronous window swap and alignment. */
export function useMessageDestinations(props: MessageNavigationProps) {
  const {
    sessionId,
    afterPosition,
    viewport,
    requestScrollToMessage,
    onNavigate,
    rows,
    virtualizer,
    inset,
    atTail,
  } = props
  const { items, indices } = useHistory(sessionId, afterPosition)
  const [selected, setSelected] = useState<string>()
  const pending = useRef<string | null>(null)

  const sync = useEffectEvent(() => {
    if (pending.current) return
    setSelected(readingPosition(props, indices))
  })

  useEffect(() => {
    let frame = 0

    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        sync()
      })
    }

    const removeScroll = viewport.addScrollListener(schedule, { passive: true })
    const removeResize = viewport.addResizeListener(schedule)

    return () => {
      removeScroll()
      removeResize()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [viewport])

  useEffect(() => {
    const frame = requestAnimationFrame(sync)
    return () => cancelAnimationFrame(frame)
  }, [rows, virtualizer, viewport, inset, atTail, indices])

  const jump = useCallback(
    (index: number) => {
      const { id } = items[index]!
      onNavigate?.()
      pending.current = id
      setSelected(id)
      const finish = () => {
        if (pending.current === id) pending.current = null
      }
      requestScrollToMessage(id, undefined, undefined, {
        anchorById: true,
        onSettled: finish,
        onCancelled: finish,
        onNotFound: finish,
      })
    },
    [items, onNavigate, requestScrollToMessage],
  )

  const active = indices.get(selected ?? '') ?? items.length - 1
  return { items, active, jump }
}
