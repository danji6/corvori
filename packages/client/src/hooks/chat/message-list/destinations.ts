import type { OverlayInset } from '@/components/chat/messages/message-list/message-list-content'
import type { MessageListHandle } from '@/components/chat/messages/message-list/message-list-handle'
import type { MessageRow } from '@/lib/chat/rows'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { usePaginatedQuery } from 'convex/react'
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

export type MessageNavigationProps = {
  sessionId: Id<'sessions'>
  inset: OverlayInset
  rows: readonly MessageRow[]
  virtualizer: RefObject<WindowVirtualizerHandle | null>
  atTail: boolean
  onNavigate?: () => void
  requestScrollToMessage: MessageListHandle['requestScrollToMessage']
}

const PAGE_SIZE = 100

/** Load identities newest first, independently of the transcript's moving window. */
function useHistory(sessionId: Id<'sessions'>) {
  const { results, loadMore, status } = usePaginatedQuery(
    api.chat.messageDestinations,
    { sessionId },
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
  'rows' | 'virtualizer' | 'inset' | 'atTail'
>

/** Skip non-message rows at the reading edge, including context dividers. */
function readingPosition(
  { rows, virtualizer, inset, atTail }: PositionOptions,
  indices: Map<string, number>,
) {
  const view = virtualizer.current
  if (!view) return
  const bottom = document.documentElement.scrollHeight - window.innerHeight
  if (atTail && window.scrollY >= bottom - 1) return rows.at(-1)?.messageId
  const first = view.findItemIndex(window.scrollY + inset.top + 1)
  for (let i = first; i < rows.length; i++) {
    const id = rows[i]?.messageId
    if (id && indices.has(id)) return id
  }
}

/** Keep an explicit selection through the asynchronous window swap and alignment. */
export function useMessageDestinations(props: MessageNavigationProps) {
  const {
    sessionId,
    requestScrollToMessage,
    onNavigate,
    rows,
    virtualizer,
    inset,
    atTail,
  } = props
  const { items, indices } = useHistory(sessionId)
  const [selected, setSelected] = useState<string>()
  const pending = useRef<string | null>(null)

  useLayoutEffect(() => {
    const sync = () => {
      if (pending.current) return
      setSelected(readingPosition({ rows, virtualizer, inset, atTail }, indices))
    }
    sync()
    window.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    return () => {
      window.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
    }
  }, [rows, virtualizer, inset, atTail, indices])

  function jump(index: number) {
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
  }

  const active = indices.get(selected ?? '') ?? items.length - 1
  return { items, active, jump }
}
