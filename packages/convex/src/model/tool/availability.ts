'use node'

import type { ActionCtx } from '../../_generated/server'
import type { Session } from '../session/types'
import type { PreparedSkillCatalog } from '../skills/runtime'
import type { StreamContext } from '../stream/types'
import { skillCatalogSource } from './capabilitySource'
import type { ToolAvailability } from './manifest'

export type PreparedAvailability = ToolAvailability & {
  catalog?: PreparedSkillCatalog
  source: string
}

/** Scans once per invocation, repeating only when managed skill configuration changes. */
export async function prepareToolAvailability(
  ctx: ActionCtx,
  data: StreamContext,
  skillWorkspace: Session['workspace'] = data.session.workspace,
): Promise<PreparedAvailability> {
  const source = skillCatalogSource(data)

  const availability: PreparedAvailability = {
    source,
    skills: false,
    memories: data.memoryReady,
    storedMcpOutput: data.hasStoredMcpOutput,
  }

  const readsSkills = Boolean(data.agent.tools?.includes('skills'))
    && data.hasSkillAccess !== false
  if (!readsSkills) return availability

  if (
    data.sessionCache?.tools?.contextId
    && data.stream.skillCatalogSource === source
  ) {
    return { ...availability, ...data.stream.skillAvailability }
  }

  const { compactSkillCatalog } = await import('../skills/runtime')

  const catalog = await compactSkillCatalog(
    ctx,
    data.agent,
    skillWorkspace,
    data.session._id,
    data.toolkits,
  )

  availability.catalog = catalog

  availability.skills = catalog.availability?.skills
    ?? catalog.entries.some((entry) => !entry.error)

  return availability
}
