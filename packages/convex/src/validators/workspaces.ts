import { type Infer, v } from 'convex/values'

export const listDirectoriesArgsValidator = v.object({
  path: v.optional(v.string()),
  showHidden: v.optional(v.boolean()),
  includeFiles: v.optional(v.boolean()),
  extensions: v.optional(v.array(v.string())),
})
export type ListDirectoriesArgs = Infer<typeof listDirectoriesArgsValidator>

export const completePathArgsValidator = v.object({
  query: v.string(),
  showHidden: v.optional(v.boolean()),
  includeFiles: v.optional(v.boolean()),
  extensions: v.optional(v.array(v.string())),
  limit: v.optional(v.number()),
})
export type CompletePathArgs = Infer<typeof completePathArgsValidator>

export const folderSourceValidator = v.object({
  id: v.string(),
  path: v.string(),
  label: v.string(),
  discoverToolkits: v.optional(v.boolean()),
  discoverSkills: v.optional(v.boolean()),
})

export const workspaceRefValidator = v.object({
  /** The personal folder assigned to the active agent, when available. */
  agentHome: v.optional(
    v.object({
      /** Owner of the personal folder. */
      ownerId: v.string(),
      /** Shared home identity used to coordinate filesystem access. */
      homeId: v.optional(v.string()),
      /** Original agent identity used to locate a managed folder after sharing. */
      originAgentId: v.optional(v.string()),
      /** Active agent accessing the personal folder. */
      agentId: v.string(),
      /** Absolute personal folder path. */
      path: v.string(),
      /** Shared content revision used to invalidate stale context. */
      revision: v.number(),
    }),
  ),
  /** True when this context has only a personal folder and no project workspace. */
  agentOnly: v.optional(v.boolean()),
  /** The scope explicitly selected for this tool invocation; omitted means workspace. */
  sessionFiles: v.optional(v.boolean()),
  sessionOnly: v.optional(v.boolean()),
  fileScope: v.optional(
    v.union(v.literal('workspace'), v.literal('agent'), v.literal('session')),
  ),
  /** The original workspace base used to resolve relative path approvals. */
  approvalRoot: v.optional(v.string()),
  /** Ordered project sources, or the selected personal root for agent scope. */
  sources: v.optional(v.array(folderSourceValidator)),
  /** The revision of the project folder’s source configuration. */
  revision: v.optional(v.number()),
  /** The session folder that supplies the project workspace. */
  folderId: v.optional(v.id('sessionFolders')),
  /** Stable identity of the effective workspace. */
  workspaceId: v.string(),
  /** Human-readable name of the effective workspace. */
  label: v.string(),
  /** Absolute primary root of the effective workspace. */
  path: v.string(),
})

export const viewerArgs = v.object({
  sessionId: v.id('sessions'),
  path: v.string(),
  previous: v.optional(v.string()),
})
export type ViewerArgs = Infer<typeof viewerArgs>
