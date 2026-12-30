import { paginationOptsValidator } from 'convex/server'
import { type Infer, v } from 'convex/values'

import { approvalModeValidator, exactShellDetailsValidator, toolApprovalsValidator } from './approvals'
import { queuedCommandValidator } from './commands'
import { modelSelectionValidator, tokenUsageValidator } from './providers'
import { sessionSegmentSliceValidator } from './segments'
import { sessionArchiveValidator } from './sessionArchives'
import { sessionModeValidator } from './sessionModes'
import { toolManifestValidator } from './tools'

export const listSessionsArgsValidator = v.object({
  paginationOpts: paginationOptsValidator,
  groupKey: v.optional(v.string()),
  search: v.optional(v.string()),
  showHidden: v.optional(v.boolean()),
})
export type ListSessionsArgs = Infer<typeof listSessionsArgsValidator>

export const sessionSettingsValidator = v.object({
  disabled: v.optional(v.boolean()),
  slowModeMs: v.optional(v.number()), // minimum gap between a user's sends
  agentDebounceMs: v.optional(v.number()), // delay before the agent responds
  passiveSend: v.optional(v.boolean()), // invoking the agent requires a modifier
  yieldConfirmMs: v.optional(v.number()), // wait before a yield is accepted
})

/** Prompt interpreter variables for one session. */
export const environmentValidator = v.record(v.string(), v.any())

/** Presentation choices that affect the provider's existing history. */
export const historyPresentationValidator = v.object({
  maskOtherAgents: v.boolean(),
  shareUserDisplayNames: v.boolean(),
  shareAgentDisplayNames: v.boolean(),
})

/** Marks a session as a sub-agent child of another session's turn. */
export const sessionParentValidator = v.object({
  sessionId: v.id('sessions'),
  streamId: v.id('streams'),
  toolCallId: v.string(),
  agentId: v.id('agents'), // parent agent, for the back-link label
})

/** Records the source session and cutoff message a session branched from. */
export const sessionBranchSourceValidator = v.object({
  sessionId: v.id('sessions'),
  messageId: v.id('messages'),
})
export type SessionBranchSource = Infer<typeof sessionBranchSourceValidator>

/** Links an active side chat to its root parent session until promoted. */
export const sessionSideChatValidator = v.object({
  parentSessionId: v.id('sessions'),
  /** Position of the last copied message; auto-titling starts after this point. */
  branchPosition: v.optional(v.string()),
})
export type SessionSideChat = Infer<typeof sessionSideChatValidator>

export const capabilityCacheFields = {
  effectiveTools: v.optional(toolManifestValidator),
  capabilitySource: v.optional(v.string()),
}

export const saveSessionCacheArgsValidator = v.object({
  promptEvaluationId: v.optional(v.id('promptEvaluations')),
  ...capabilityCacheFields,
  filesystemAccess: v.optional(v.boolean()),
  sessionId: v.id('sessions'),
  agentId: v.id('agents'),
  tools: v.optional(toolManifestValidator),
  historyPresentation: v.optional(historyPresentationValidator),
})
export type SaveSessionCacheArgs = Infer<typeof saveSessionCacheArgsValidator>

export const createSessionArgsValidator = v.object({
  activeAgentId: v.optional(v.id('agents')),
  folderId: v.optional(v.id('sessionFolders')),
  /** Only meaningful together with workspaceRoot. */
  mode: v.optional(sessionModeValidator),
  /** Only meaningful together with workspaceRoot. */
  approvalMode: v.optional(approvalModeValidator),
})

export const updateSessionArgsValidator = v.object({
  sessionId: v.id('sessions'),
  title: v.optional(v.string()),
  activeAgentId: v.optional(v.union(v.id('agents'), v.null())),
  settings: v.optional(sessionSettingsValidator),
})
export type UpdateSessionArgs = Infer<typeof updateSessionArgsValidator>

export const importSessionArgsValidator = v.object({
  payload: sessionArchiveValidator,
  subject: v.string(),
  avatars: v.record(v.string(), v.id('_storage')),
})
export type ImportSessionArgs = Infer<typeof importSessionArgsValidator>

export const branchSessionArgsValidator = v.object({
  sessionId: v.id('sessions'),
  upToMessageId: v.id('messages'),
  title: v.optional(v.string()),
})
export type BranchSessionArgs = Infer<typeof branchSessionArgsValidator>

export const createSideChatArgsValidator = v.object({
  sessionId: v.id('sessions'),
  upToMessageId: v.optional(v.id('messages')),
  prompt: v.optional(v.string()),
})
export type CreateSideChatArgs = Infer<typeof createSideChatArgsValidator>

export const beginSessionCopyArgsValidator = v.object({
  sessionId: v.id('sessions'),
  upToMessageId: v.optional(v.id('messages')),
  title: v.optional(v.string()),
  mode: v.optional(v.union(v.literal('duplicate'), v.literal('branch'))),
  subject: v.string(),
  token: v.string(),
})
export type BeginSessionCopyArgs = Infer<typeof beginSessionCopyArgsValidator>

/** A conversation and its settings. */
export const sessionSchema = v.object({
  scheduledTaskId: v.optional(v.id('scheduledTasks')),
  taskRunId: v.optional(v.id('scheduledTaskRuns')),
  ownerId: v.id('users'),
  title: v.optional(v.string()),
  titleGenerationJobId: v.optional(v.id('_scheduled_functions')),
  activeAgentId: v.optional(v.id('agents')),
  mode: v.optional(sessionModeValidator),
  settings: v.optional(sessionSettingsValidator),
  /** Selected model, resolved against the active agent owner's providers. */
  model: v.optional(modelSelectionValidator),
  reasoningEffort: v.optional(v.string()),
  folderId: v.optional(v.id('sessionFolders')),
  contextLock: v.optional(v.string()),
  sessionFilesPending: v.optional(v.boolean()),
  taskDirectory: v.optional(v.string()),
  parent: v.optional(sessionParentValidator),
  branchedFrom: v.optional(sessionBranchSourceValidator),
  branchRootId: v.optional(v.id('sessions')),
  sideChat: v.optional(sessionSideChatValidator),
  /** Ordered chain of message segment slices visible to this session. */
  segments: v.optional(v.array(sessionSegmentSliceValidator)),
  /** Writable tail segment for new messages and streams. */
  tailSegmentId: v.optional(v.id('messageSegments')),
  lastShellJobNumber: v.optional(v.number()),
  lastExecResultNumber: v.optional(v.number()),
  lastMessageAt: v.optional(v.number()),
  lastMessagePreview: v.optional(v.string()),
  /** Title fallback. */
  firstMessagePreview: v.optional(v.string()),
})

/**
 * A session's frequently changing state. It lives outside the session doc
 * because every one of these fields is rewritten during stream turns and would
 * otherwise make client session subscriptions unstable.
 */
export const sessionStateSchema = v.object({
  pathApprovalRevision: v.optional(v.string()),
  sessionId: v.id('sessions'),
  environment: v.optional(environmentValidator),
  toolApprovals: v.optional(toolApprovalsValidator),
  /** Display details indexed by the digest in toolApprovals.shellExact. */
  exactShellDetails: v.optional(v.record(v.string(), exactShellDetailsValidator)),
  /** Successful provider steps completed by invoke streams. */
  stepCount: v.number(),
  completedHistoryRevision: v.optional(v.number()),
  /** (reminderId, stepCount) at last injection, or baseline when first seen. */
  reminderState: v.optional(v.record(v.string(), v.number())),
  /** Deferred (slash) commands. */
  commandQueue: v.optional(v.array(queuedCommandValidator)),
  usage: v.optional(tokenUsageValidator),
  /** Last provider request/response body. */
  log: v.optional(v.id('_storage')),
  cacheId: v.optional(
    v.object({
      agentId: v.id('agents'),
      prefixDigest: v.string(),
      switchedAgents: v.boolean(),
      /** Inherited routing key when branched from a warmed parent session. */
      route: v.optional(v.string()),
    }),
  ),
  updatedAt: v.number(),
})

/**
 * Cold session membership authorization record. Kept separate from
 * `userSessions` because hot activity/sidebar updates (`lastMessageAt`,
 * `lastSendAt`, `title`, `pinned`, `folderId`) would otherwise invalidate
 * every mounted session query that only checks access.
 */
export const sessionMemberSchema = v.object({
  sessionId: v.id('sessions'),
  userId: v.id('users'),
  role: v.union(v.literal('owner'), v.literal('member')),
})

export const sessionMuteModeValidator = v.union(
  v.literal('all'),
  v.literal('mentions_only'),
)
export type SessionMuteMode = Infer<typeof sessionMuteModeValidator>

/** A user’s membership and personal listing state for a session. */
export const userSessionSchema = v.object({
  browserAccess: v.optional(v.union(v.literal('view'), v.literal('control'))),
  /** Personal organization for joined sessions. */
  folderId: v.optional(v.id('sessionFolders')),
  groupKey: v.optional(v.string()),
  pinned: v.optional(v.boolean()),
  sessionId: v.id('sessions'),
  userId: v.id('users'),
  role: v.union(v.literal('owner'), v.literal('member')),
  lastMessageAt: v.optional(v.number()),
  /** This user's last send, for slow mode. */
  lastSendAt: v.optional(v.number()),
  /** Session title denormalized for search. */
  title: v.optional(v.string()),
  /** Always excluded from listing (e.g. sub-agent child sessions). */
  hidden: v.optional(v.boolean()),
  /** True when the user manually hid this session. */
  userHidden: v.optional(v.boolean()),
  /** Notification mute preference for this user in this session. */
  muted: v.optional(sessionMuteModeValidator),
})

/** A revocable invitation to a session. */
export const sessionShareSchema = v.object({
  sessionId: v.id('sessions'),
  tokenHash: v.string(),
  createdBy: v.id('users'),
  revokedAt: v.optional(v.number()),
})

/** An agent’s membership in a session. */
export const sessionAgentSchema = v.object({
  sessionId: v.id('sessions'),
  agentId: v.id('agents'),
  addedBy: v.id('users'),
})

/** The captured prompt and tool configuration for a session and agent. */
export const sessionCacheSchema = v.object({
  ...capabilityCacheFields,
  historyPresentation: v.optional(historyPresentationValidator),
  homeId: v.optional(v.id('agentHomes')),
  filesystemAccess: v.optional(v.boolean()),
  homeRevision: v.optional(v.number()),
  workspaceRevision: v.optional(v.string()),
  sessionId: v.id('sessions'),
  agentId: v.id('agents'),
  promptEvaluationId: v.optional(v.id('promptEvaluations')),
  /** Tool set shape. Their behavior is kept volatile. */
  tools: v.optional(toolManifestValidator),
  capturedAt: v.number(),
})
