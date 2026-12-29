import { filterParticipantMentions } from '@/lib/chat/participant-mentions'
import type { SessionParticipant } from '@/lib/chat/types'
import type { MessageMentionHint } from '@cv/convex/validators/messages'
import { type ActiveParticipantMention, participantMentionToken } from '@cv/core/mentions/participants'
import type { Editor } from '@tiptap/react'
import type { RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const MENTION_KEYS = new Set(['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'Escape'])

type UseComposerParticipantMentionsOptions = {
  activeMention: ActiveParticipantMention | null
  editorRef: RefObject<Editor | null>
  enabled: boolean
  participants?: readonly SessionParticipant[]
  resetKey?: string
}

/** Owns `@participant` autocomplete matching, navigation, and disambiguation hints. */
export function useComposerParticipantMentions({
  activeMention: candidate,
  editorRef,
  enabled,
  participants,
  resetKey,
}: UseComposerParticipantMentionsOptions) {
  const [dismissedMention, setDismissedMention] = useState<string | null>(null)
  const [activeResetKey, setActiveResetKey] = useState(resetKey)
  const selectedHintsRef = useRef<Map<string, MessageMentionHint>>(new Map())

  if (activeResetKey !== resetKey) {
    setActiveResetKey(resetKey)
    if (dismissedMention !== null) setDismissedMention(null)
  }

  useEffect(() => {
    selectedHintsRef.current.clear()
  }, [resetKey])

  const activeMention = enabled ? candidate : null

  const matches = useMemo(
    () =>
      activeMention && participants?.length
        ? filterParticipantMentions(participants, activeMention.query)
        : [],
    [activeMention, participants],
  )

  const signature = activeMention
    ? `${activeMention.start}:${activeMention.query}`
    : null
  const open = matches.length > 0 && signature !== dismissedMention

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [previousMatches, setPreviousMatches] = useState(matches)
  if (previousMatches !== matches) {
    setPreviousMatches(matches)
    setSelectedIndex(0)
  }

  const select = useCallback(
    (entry: SessionParticipant) => {
      const editor = editorRef.current
      if (!activeMention || !editor) return
      const token = participantMentionToken(entry.name)
      const to = editor.state.selection.from
      const from = to - (activeMention.end - activeMention.start)
      selectedHintsRef.current.set(entry.name.trim().toLowerCase(), {
        kind: entry.kind,
        id: entry.id,
        name: entry.name,
      })
      editor.chain().insertContentAt({ from, to }, `${token} `).focus().run()
    },
    [activeMention, editorRef],
  )

  const handleKey = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!open) return false
      if (!MENTION_KEYS.has(event.key)) return false
      if (event.key === 'Enter' && event.shiftKey) return false

      const count = matches.length
      if (event.key === 'ArrowDown') {
        setSelectedIndex((index) => (index + 1) % count)
      } else if (event.key === 'ArrowUp') {
        setSelectedIndex((index) => (index - 1 + count) % count)
      } else if (event.key === 'Tab' || event.key === 'Enter') {
        select(matches[selectedIndex] ?? matches[0]!)
      } else if (event.key === 'Escape') {
        setDismissedMention(signature)
      }
      return true
    },
    [matches, open, select, selectedIndex, signature],
  )

  const getHints = useCallback((): MessageMentionHint[] | undefined => {
    if (selectedHintsRef.current.size === 0) return undefined
    return [...selectedHintsRef.current.values()]
  }, [])

  const clearHints = useCallback(() => {
    selectedHintsRef.current.clear()
  }, [])

  return {
    clearHints,
    getHints,
    handleKey,
    matches,
    open,
    select,
    selectedIndex,
    setSelectedIndex,
  }
}
