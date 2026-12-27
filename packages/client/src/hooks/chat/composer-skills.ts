import { useCachedQuery } from '@/hooks/convex-cache'
import { ambiguousSkillNames, filterSkillMentions } from '@/lib/chat/skill-mentions'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type ActiveSkillMention, skillMentionToken } from '@cv/core/mentions/skills'
import type { ComposerSkillEntry } from '@cv/core/skills/types'
import type { Editor } from '@tiptap/react'
import { useAction } from 'convex/react'
import type { RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

const SKILL_INDEX_RESCAN_COOLDOWN_MS = 2_000
const MENTION_KEYS = new Set(['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'Escape'])

export type ComposerSkillIndex = {
  skills: ComposerSkillEntry[]
  ensureLoaded: () => void
  refresh: () => void
  enabled: boolean
}

function useLazySkillIndex(
  key: string | null,
  enabled: boolean,
  load: () => Promise<ComposerSkillEntry[]>,
): ComposerSkillIndex {
  const [skills, setSkills] = useState<ComposerSkillEntry[]>([])
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const initialized = useRef(false)
  const loadingFor = useRef<string | null>(null)
  const requestId = useRef(0)
  const lastRefreshAt = useRef(0)

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true
      return
    }
    setSkills([])
    setLoadedFor(null)
  }, [key])

  const loadIndex = useCallback(
    (force: boolean) => {
      if (!enabled || !key || loadingFor.current === key) return
      if (!force && loadedFor === key) return

      const now = Date.now()
      if (
        force
        && loadedFor === key
        && now - lastRefreshAt.current < SKILL_INDEX_RESCAN_COOLDOWN_MS
      ) {
        return
      }

      if (force) lastRefreshAt.current = now
      loadingFor.current = key
      const currentRequestId = ++requestId.current
      const currentKey = key

      load()
        .then((result) => {
          if (requestId.current !== currentRequestId) return
          setSkills(result)
          setLoadedFor(currentKey)
          lastRefreshAt.current = Date.now()
        })
        .catch(() => {
          // Keep any previously loaded list; autocomplete fails quietly.
        })
        .finally(() => {
          if (requestId.current === currentRequestId) loadingFor.current = null
        })
    },
    [enabled, key, loadedFor, load],
  )

  const ensureLoaded = useCallback(() => loadIndex(false), [loadIndex])
  const refresh = useCallback(() => loadIndex(true), [loadIndex])

  return {
    skills: loadedFor === key ? skills : [],
    ensureLoaded,
    refresh,
    enabled: enabled && Boolean(key),
  }
}

/** Lazily loads available skills for an active session (any session member). */
export function useSessionSkillIndex(
  sessionId: Id<'sessions'> | undefined,
  enabled = true,
): ComposerSkillIndex {
  const session = useCachedQuery(
    api.sessions.get,
    sessionId ? { sessionId } : 'skip',
  )
  const listComposerSkills = useAction(api.actions.skills.listComposerSkills)

  const load = useCallback(
    () => listComposerSkills({ sessionId: sessionId! }),
    [listComposerSkills, sessionId],
  )

  const key = sessionId
    ? `${sessionId}:${session?.workspace?.workspaceId ?? ''}:${
      session?.workspace?.revision ?? 0
    }:${session?.activeAgentId ?? ''}`
    : null

  return useLazySkillIndex(key, enabled && Boolean(session), load)
}

/** Lazily loads available skills on EmptyChat before a session is created. */
export function useDraftSkillIndex(
  agentId: Id<'agents'> | undefined,
  folderId: Id<'sessionFolders'> | null | undefined,
  workspaceRevision?: number,
): ComposerSkillIndex {
  const listComposerSkills = useAction(api.actions.skills.listComposerSkills)

  const load = useCallback(
    () =>
      listComposerSkills({
        ...(agentId && { agentId }),
        ...(folderId && { folderId }),
      }),
    [agentId, folderId, listComposerSkills],
  )

  const hasTarget = Boolean(agentId || folderId)
  const key = hasTarget
    ? `draft:${agentId ?? ''}:${folderId ?? ''}:${workspaceRevision ?? 0}`
    : null

  return useLazySkillIndex(key, hasTarget, load)
}

type UseComposerSkillMentionsOptions = {
  activeSkillMention: ActiveSkillMention | null
  editorRef: RefObject<Editor | null>
  enabled: boolean
  skillIndex?: ComposerSkillIndex
  resetKey?: string
}

/** Owns `$skill` mention matching, keyboard navigation, and lazy index refresh. */
export function useComposerSkillMentions({
  activeSkillMention: candidate,
  editorRef,
  enabled,
  skillIndex,
  resetKey,
}: UseComposerSkillMentionsOptions) {
  const [dismissedMention, setDismissedMention] = useState<string | null>(null)
  const [activeResetKey, setActiveResetKey] = useState(resetKey)
  if (activeResetKey !== resetKey) {
    setActiveResetKey(resetKey)
    if (dismissedMention !== null) setDismissedMention(null)
  }

  const activeSkillMention = enabled ? candidate : null

  const ambiguous = useMemo(
    () => (skillIndex ? ambiguousSkillNames(skillIndex.skills) : new Set<string>()),
    [skillIndex],
  )

  const matches = useMemo(
    () =>
      activeSkillMention && skillIndex
        ? filterSkillMentions(skillIndex.skills, activeSkillMention.query)
        : [],
    [activeSkillMention, skillIndex],
  )

  const signature = activeSkillMention
    ? `${activeSkillMention.start}:${activeSkillMention.query}`
    : null
  const open = matches.length > 0 && signature !== dismissedMention

  const [selectedIndex, setSelectedIndex] = useState(0)
  const [previousMatches, setPreviousMatches] = useState(matches)
  if (previousMatches !== matches) {
    setPreviousMatches(matches)
    setSelectedIndex(0)
  }

  const ensureLoaded = skillIndex?.ensureLoaded
  const refresh = skillIndex?.refresh
  const mentionStart = activeSkillMention?.start ?? null
  const lastRefreshedStart = useRef<number | null>(null)

  useEffect(() => {
    lastRefreshedStart.current = null
  }, [resetKey])

  useEffect(() => {
    if (mentionStart === null) {
      lastRefreshedStart.current = null
      return
    }
    if (!ensureLoaded && !refresh) return
    if (lastRefreshedStart.current === mentionStart) return

    lastRefreshedStart.current = mentionStart
    ensureLoaded?.()
    refresh?.()
  }, [ensureLoaded, mentionStart, refresh])

  const select = useCallback(
    (entry: ComposerSkillEntry) => {
      const editor = editorRef.current
      if (!activeSkillMention || !editor) return
      const token = skillMentionToken(entry, ambiguous.has(entry.name))
      const to = editor.state.selection.from
      const from = to - (activeSkillMention.end - activeSkillMention.start)
      editor.chain().insertContentAt({ from, to }, `${token} `).focus().run()
    },
    [activeSkillMention, ambiguous, editorRef],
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

  return {
    ambiguous,
    handleKey,
    matches,
    open,
    select,
    selectedIndex,
    setSelectedIndex,
  }
}
