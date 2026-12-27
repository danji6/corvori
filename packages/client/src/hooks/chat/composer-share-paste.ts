import type { CapturedSharePaste } from '@/lib/chat/composer-editor-runtime'
import type { SharedAttachment } from '@/lib/chat/types'
import { api } from '@cv/convex/_generated/api'
import { type RequestForQueries, useQueries } from 'convex/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const LOOKUP_TIMEOUT_MS = 5000

export function useComposerSharePaste(
  draftKey: string | undefined,
  addSharedFiles: (shares: SharedAttachment[]) => void,
) {
  const [queue, setQueue] = useState<CapturedSharePaste[]>([])
  const [activeDraftKey, setActiveDraftKey] = useState(draftKey)
  if (activeDraftKey !== draftKey) {
    setActiveDraftKey(draftKey)
    if (queue.length > 0) setQueue([])
  }
  const active = useRef(new Set<CapturedSharePaste>())
  const pending = queue[0]

  const queries = useMemo((): RequestForQueries => {
    if (!pending) return {}
    return {
      shares: {
        query: api.attachments.previewShares,
        args: { urls: pending.urls },
      },
    }
  }, [pending])

  const { shares: result } = useQueries(queries) as {
    shares?: (SharedAttachment | null)[] | Error
  }

  useLayoutEffect(() => {
    const pastes = active.current
    return () => {
      pastes.forEach((paste) => paste.dispose())
      pastes.clear()
    }
  }, [draftKey])

  useEffect(() => {
    if (!pending) return
    function complete(result: (SharedAttachment | null)[] | Error = []) {
      if (!active.current.delete(pending)) {
        setQueue((queue) => queue.slice(1))
        return
      }
      const shares = result instanceof Error
        ? []
        : result.filter((share) => share !== null)
      pending.dispose()
      pending.apply(shares)
      addSharedFiles(shares)
      setQueue((queue) => queue.slice(1))
    }
    if (result !== undefined) {
      complete(result)
      return
    }
    const timeout = window.setTimeout(complete, LOOKUP_TIMEOUT_MS)
    return () => window.clearTimeout(timeout)
  }, [addSharedFiles, pending, result])

  function enqueueSharePaste(paste: CapturedSharePaste | null | undefined) {
    if (!paste) return false
    active.current.add(paste)
    setQueue((queue) => [...queue, paste])
    return true
  }

  return { pasteShareLinks: enqueueSharePaste, isResolving: pending !== undefined }
}
