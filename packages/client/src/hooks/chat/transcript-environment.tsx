import { createOptionalContext } from '@/hooks/context'
import { useIsDarkMode } from '@/hooks/theme'
import type { Doc } from '@cv/convex/_generated/dataModel'
import type { ResolvedSettings } from '@cv/convex/model/defaults'
import { type ReactNode, useMemo } from 'react'

import { type ActiveAgent, useActiveAgent } from './agent'
import { useUserProfile } from './profile'
import { useActiveSession, useActiveSessionId } from './session'
import { useSettings } from './settings'

export type TranscriptEnvironment = {
  session: Doc<'sessions'> | null
  profile: Doc<'users'> | null
  settings: ResolvedSettings | undefined
  activeAgent: ActiveAgent | null
  sessionId: string | null
  isDark: boolean
}

const [TranscriptEnvironmentContext, useTranscriptEnvironment] = createOptionalContext<
  TranscriptEnvironment
>()

export { useTranscriptEnvironment }

/** Subscribes to transcript-wide session and theme state once for all rows. */
export function TranscriptEnvironmentProvider({
  children,
}: {
  children: ReactNode
}) {
  const sessionId = useActiveSessionId()
  const session = useActiveSession()
  const profile = useUserProfile()
  const settings = useSettings()
  const activeAgent = useActiveAgent()
  const isDark = useIsDarkMode()

  const value = useMemo<TranscriptEnvironment>(
    () => ({ session, profile, settings, activeAgent, sessionId, isDark }),
    [session, profile, settings, activeAgent, sessionId, isDark],
  )

  return (
    <TranscriptEnvironmentContext.Provider value={value}>
      {children}
    </TranscriptEnvironmentContext.Provider>
  )
}
