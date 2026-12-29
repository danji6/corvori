import type { AgentItem } from '@/components/chat/sessions/agent-combobox'
import type { PickerModelSettings } from '@/components/chat/sessions/picker/footer'
import { useAccountId } from '@/hooks/account-scope'
import { useLinkedAgentsState, useOwnedAgents } from '@/hooks/chat/agent'
import { normalizeReasoningEffort, useActiveModelSettings } from '@/hooks/chat/model-settings'
import { findOverrideModel, useModels } from '@/hooks/chat/models'
import { useAgentPicker } from '@/hooks/chat/participants'
import { useActiveSession } from '@/hooks/chat/session'
import type { ReasoningEffort, UIModel } from '@/lib/chat'
import { readRewordSettings, rememberRewordSettings, type RewordSettings } from '@/lib/chat/reword-store'
import type { Id } from '@cv/convex/_generated/dataModel'
import { COLD_REWORD_CONTEXT, DEFAULT_REWORD_CONTEXT } from '@cv/core/reword'
import { useEffect, useMemo, useState } from 'react'

export function useRewordSettings(sessionId: string) {
  const userId = useAccountId()
  const active = useActiveModelSettings()
  const agentPicker = useAgentPicker()
  const ownedAgents = useOwnedAgents()
  const { agents: linkedAgents } = useLinkedAgentsState()
  const session = useActiveSession()
  const { models, isLoading: modelsLoading } = useModels()

  const sessionAgentId = session?.activeAgentId
  const sessionModel = active.model ?? session?.model ?? null
  const sessionModelId = sessionModel?.id ?? ''

  const [saved, setSaved] = useState(() => readRewordSettings(userId, sessionId))

  const savedAgentAvailable = Boolean(
    saved?.agentId && agentPicker.options.some((option) => option.id === saved.agentId),
  )
  const agentId = (savedAgentAvailable ? saved?.agentId : undefined) ?? sessionAgentId

  const selectedOption = agentPicker.options.find((option) => option.id === agentId)
  const ownedSummary = ownedAgents?.find((agent) => agent._id === agentId)
  const linkedSummary = linkedAgents.find((agent) => agent._id === agentId)

  const editable = Boolean(ownedSummary)
  const override = ownedSummary?.modelOverride ?? linkedSummary?.modelOverride
  const modelOverridden = Boolean(override)
  const reasoningOverridden = override?.reasoningEffort !== undefined

  const modelId = override
    ? override.modelId
    : (editable && saved?.modelId) || sessionModelId

  const model = useMemo<UIModel | null>(() => {
    if (override) {
      return findOverrideModel(models, override.modelId, linkedSummary?.overrideModel)
    }
    if (!modelId) return null
    if (modelId === sessionModelId && sessionModel) return sessionModel
    return models.find((candidate) => candidate.id === modelId) ?? { id: modelId }
  }, [
    override,
    models,
    linkedSummary?.overrideModel,
    modelId,
    sessionModelId,
    sessionModel,
  ])

  const effort = normalizeReasoningEffort(
    override?.reasoningEffort !== undefined
      ? override.reasoningEffort
      : editable && saved?.modelId === modelId && saved?.effort !== undefined
      ? saved.effort
      : active.reasoningEffort,
    model?.reasoning,
  )

  const context = saved?.context ?? DEFAULT_REWORD_CONTEXT

  useEffect(() => {
    if (!saved && modelId) {
      rememberRewordSettings(userId, sessionId, { agentId, modelId, effort, context })
    }
  }, [saved, agentId, modelId, effort, context, sessionId, userId])

  function matchesSessionCache(nextAgentId: string | undefined, nextModelId: string) {
    return Boolean(sessionAgentId)
      && nextAgentId === sessionAgentId
      && nextModelId === sessionModelId
  }

  function update(patch: Partial<RewordSettings>, commit = true) {
    const next: RewordSettings = { agentId, modelId, effort, context, ...patch }
    setSaved(next)
    if (commit) rememberRewordSettings(userId, sessionId, next)
  }

  function pickAgent(nextId: string) {
    if (!nextId || nextId === agentId) return
    const nextOwned = ownedAgents?.find((agent) => agent._id === nextId)
    const nextLinked = linkedAgents.find((agent) => agent._id === nextId)
    const nextOverride = nextOwned?.modelOverride ?? nextLinked?.modelOverride

    // Don't carry a previous agent's model override onto a different agent.
    const baseModelId = modelOverridden ? sessionModelId : modelId
    const nextModelId = nextOverride
      ? nextOverride.modelId
      : nextOwned
      ? (baseModelId || sessionModelId)
      : sessionModelId

    const nextModel = nextOverride
      ? findOverrideModel(models, nextOverride.modelId, nextLinked?.overrideModel)
      : models.find((candidate) => candidate.id === nextModelId) ?? sessionModel

    const nextEffort = normalizeReasoningEffort(
      nextOverride?.reasoningEffort ?? effort,
      nextModel?.reasoning,
    )
    const nextContext = matchesSessionCache(nextId, nextModelId)
      ? DEFAULT_REWORD_CONTEXT
      : COLD_REWORD_CONTEXT

    update({
      agentId: nextId,
      modelId: nextModelId,
      effort: nextEffort,
      context: nextContext,
    })
  }

  function pickModel(value: UIModel | string) {
    if (!editable || modelOverridden) return
    const nextModelId = typeof value === 'string' ? value : value.id
    if (nextModelId === modelId) return
    const candidate = models.find(({ id }) => id === nextModelId)
    const nextEffort = normalizeReasoningEffort(effort, candidate?.reasoning)
    const nextContext = matchesSessionCache(agentId, nextModelId)
      ? DEFAULT_REWORD_CONTEXT
      : COLD_REWORD_CONTEXT

    update({
      modelId: nextModelId,
      effort: nextEffort,
      context: nextContext,
    })
  }

  function pickEffort(nextEffort: ReasoningEffort) {
    if (!editable || reasoningOverridden) return
    update({ effort: nextEffort })
  }

  const isCurrentAgent = Boolean(sessionAgentId && agentId === sessionAgentId)
  const isCached = isCurrentAgent
    && modelId === sessionModelId
    && context.before === 'full'
  const agentDisplayName = isCurrentAgent
    ? (isCached ? 'Current agent (cached)' : 'Current agent')
    : (selectedOption?.name ?? 'Select agent')

  const selectedAgent: AgentItem | undefined = selectedOption
    ? {
      id: selectedOption.id,
      name: selectedOption.name,
      avatarId: selectedOption.avatarId,
    }
    : undefined
  const headerAgent: AgentItem | undefined = selectedAgent
    ? { ...selectedAgent, name: agentDisplayName }
    : undefined

  const pickerModelSettings: PickerModelSettings = {
    model,
    setModel: async (value) => pickModel(value),
    reasoningEffort: effort,
    setReasoningEffort: async (value) => pickEffort(value),
    editable,
    loading: active.loading || modelsLoading,
    modelOverridden,
    reasoningOverridden,
  }

  return {
    agentId: agentId as Id<'agents'> | undefined,
    modelId,
    model,
    effort,
    context,
    agentDisplayName,
    selectedAgent,
    headerAgent,
    agentPicker,
    pickerModelSettings,
    pickAgent,
    update,
  }
}
