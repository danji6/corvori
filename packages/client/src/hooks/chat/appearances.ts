import { useIsDarkMode } from '@/hooks/theme'
import { resolveMessageTheme } from '@/lib/chat/message-theme'
import type { Look } from '@/lib/chat/scoped-appearance'
import type { MessageRecord } from '@/lib/chat/types'
import { schemeToCssVars, themeVars } from '@/lib/theme'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { DEFAULT_SETTINGS, type ResolvedSettings, SOURCE_COLOR } from '@cv/convex/model/defaults'
import { useQuery } from 'convex-helpers/react/cache/hooks'
import { useMemo } from 'react'

import { type ActiveAgent, useActiveAgent } from './agent'
import { useActiveSessionId } from './session'
import { useSettings } from './settings'
import type { TranscriptEnvironment } from './transcript-environment'

type AppearanceRecord = Pick<MessageRecord, 'sender' | 'type'>

type AgentAppearance = Pick<
  ActiveAgent,
  'theme' | 'customCss' | 'codeBlockHighlighting' | 'codeBlockLineNumbers'
>

type AppearanceEnv = Pick<
  TranscriptEnvironment,
  'settings' | 'activeAgent' | 'sessionId' | 'isDark'
>

/** Resolves sender styling for message rows using standalone subscriptions. */
export function useMessageAppearance(role: string, record?: AppearanceRecord) {
  const settings = useSettings()
  const activeAgent = useActiveAgent()
  const sessionId = useActiveSessionId()
  const isDark = useIsDarkMode()
  return useMessageAppearanceWithEnv(role, record, {
    settings,
    activeAgent,
    sessionId,
    isDark,
  })
}

/** Resolves sender styling using shared transcript-wide environment values. */
export function useMessageAppearanceWithEnv(
  role: string,
  record: AppearanceRecord | undefined,
  env: AppearanceEnv,
) {
  const { settings, activeAgent, sessionId, isDark } = env
  const fromAgent = record
    ? record.sender.type === 'agent'
    : role === 'assistant'
  const agentId = record?.type !== 'summary' && record?.sender.type === 'agent'
    ? record.sender.id
    : undefined
  const appearance = useQuery(
    api.appearances.get,
    agentId
      ? {
        agentId,
        sessionId: (sessionId as Id<'sessions'> | null) ?? undefined,
      }
      : 'skip',
  )
  // Prompt previews have no persisted sender; only those use the picked agent
  const agent = record ? appearance : fromAgent ? activeAgent : null

  return useResolvedAppearance({
    record,
    settings,
    agent,
    activeAgent,
    fromAgent,
    isDark,
  })
}

type ResolveAppearanceInput = {
  record?: AppearanceRecord
  settings: ResolvedSettings | undefined
  agent: AgentAppearance | null | undefined
  activeAgent: ActiveAgent | null
  fromAgent: boolean
  isDark: boolean
}

function useResolvedAppearance({
  record,
  settings,
  agent,
  activeAgent,
  fromAgent,
  isDark,
}: ResolveAppearanceInput) {
  // Summaries inherit the chat theme.
  const inheritsTheme = record?.type === 'summary'

  const theme = resolveMessageTheme({
    fromAgent,
    followAgentThemeColor: settings?.followAgentThemeColor ?? false,
    userTheme: settings?.theme,
    agentTheme: fromAgent ? agent?.theme : activeAgent?.theme,
  })

  const vars = useMemo(() => {
    if (inheritsTheme) return
    const scheme = theme && (isDark ? theme.dark : theme.light)
    if (scheme) return schemeToCssVars(scheme)
    return themeVars(SOURCE_COLOR, isDark)
  }, [inheritsTheme, theme, isDark])

  const look: Look = {
    css: [settings?.customCss, agent?.customCss],
    vars,
    isDark,
  }
  const code = inheritsTheme
    ? undefined
    : {
      highlighting: agent?.codeBlockHighlighting
        ?? settings?.codeBlockHighlighting
        ?? DEFAULT_SETTINGS.codeBlockHighlighting,
      lineNumbers: agent?.codeBlockLineNumbers
        ?? settings?.codeBlockLineNumbers
        ?? DEFAULT_SETTINGS.codeBlockLineNumbers,
    }
  return { look, code }
}
