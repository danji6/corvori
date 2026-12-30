import type { MessageStore } from '@/lib/chat/message-store'
import { stableMessageKey } from '@/lib/chat/rows'
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'

const versionOf = (store: MessageStore, id: string): number =>
  store.getMessageMetadata(id)?.selectedVersion ?? 1

/**
 * Fires `onChange` with the ids of already-loaded turns whose selected version
 * changed. Newly added or removed messages are ignored, so stream growth and
 * fresh sends never trip it — only an in-place (or CoW) version switch does.
 */
export function useVersionChange(
  messageIds: string[],
  messageStore: MessageStore,
  onChange: (changedIds: string[]) => void,
) {
  const prevVersionsRef = useRef<Map<string, number>>(new Map())
  const onChangeRef = useRef(onChange)
  useLayoutEffect(() => {
    onChangeRef.current = onChange
  })

  const signature = useSyncExternalStore(messageStore.subscribe,
    () => messageIds.map((id) => versionOf(messageStore, id)).join(','))

  useLayoutEffect(() => {
    const prev = prevVersionsRef.current
    const next = new Map<string, number>()
    const changed: string[] = []

    for (const id of messageIds) {
      const meta = messageStore.getMessageMetadata(id)
      const stableKey = stableMessageKey(id, meta)
      const version = meta?.selectedVersion ?? 1
      next.set(stableKey, version)
      const previous = prev.get(stableKey)
      if (previous !== undefined && previous !== version) changed.push(id)
    }

    prevVersionsRef.current = next
    if (changed.length) onChangeRef.current(changed)
  }, [signature, messageIds, messageStore])
}
