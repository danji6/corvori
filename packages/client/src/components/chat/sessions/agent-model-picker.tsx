import './picker/picker.css'

import { Popover } from '@/components/ui/popover'
import { Sheet } from '@/components/ui/sheet'
import { useBreakpoint } from '@/hooks/breakpoint'
import type { AgentPickerOption } from '@/hooks/chat/participants'
import { usePickerOrganization } from '@/hooks/chat/picker-data'
import { useProviderDiscoveryCoordinator } from '@/hooks/chat/provider-discovery'
import { useKeyboardViewport } from '@/hooks/keyboard-inset'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

import type { AgentItem } from './agent-combobox'
import { PickerFooter, type PickerModelSettings } from './picker/footer'
import type { PickerEntry } from './picker/groups'
import { PickerHeader, type PickerPane } from './picker/header'
import { usePickerListState } from './picker/list-position'
import { PickerPanes } from './picker/panes'
import { AgentsPickerView, ModelsPickerView } from './picker/views'

export type AgentModelPickerAgentState = {
  options: AgentPickerOption[]
  linkedIds: ReadonlySet<Id<'agents'>>
  selectedId?: string
  selectedAgent?: AgentItem
  /** Optional display label for the selected agent in the picker header. */
  headerAgent?: AgentItem
  inSession: boolean
  loading: boolean
  allowDeselect?: boolean
  onSelect: (id: string) => unknown
}

export type AgentModelPickerProps = {
  agent: AgentModelPickerAgentState
  modelSettings: PickerModelSettings
  sessionId?: Id<'sessions'>
  /** Resets open state and pane navigation when this key changes (e.g. session switch). */
  resetKey?: string | null
  trigger: React.ReactElement
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  ariaLabel?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  onOpenChange?: (open: boolean) => void
}

/** Combined two-pane/collapsible Agent, Model, and Reasoning picker shared by composer and Reword. */
export function AgentModelPicker({
  agent,
  modelSettings,
  sessionId,
  resetKey,
  trigger,
  triggerRef,
  ariaLabel = 'Composer picker',
  side = 'top',
  align = 'start',
  onOpenChange,
}: AgentModelPickerProps) {
  const organization = usePickerOrganization()
  const mobile = useBreakpoint('md')
  const keyboard = useKeyboardViewport()
  const [trackedKey, setTrackedKey] = useState(resetKey)
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [pane, setPane] = useState<PickerPane>('agents')
  const [showAll, setShowAll] = useState(false)
  const [changing, setChanging] = useState<'agent' | 'model'>()

  if (trackedKey !== resetKey) {
    setTrackedKey(resetKey)
    if (open) setOpen(false)
    if (pane !== 'agents') setPane('agents')
    if (showAll) setShowAll(false)
    if (changing !== undefined) setChanging(undefined)
  }

  const agentList = usePickerListState()
  const modelList = usePickerListState()
  const modelButtonRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)

  const singlePane = mobile || collapsed
  const showingModels = singlePane && pane === 'models'
  const agentsVisible = open && !showingModels
  const modelsVisible = open && (!singlePane || showingModels)
  useProviderDiscoveryCoordinator(modelsVisible)

  const modelLoading = agent.loading || modelSettings.loading
  const modelPending = Boolean(changing) || modelLoading
  const modelLocked = modelPending || !modelSettings.editable
    || modelSettings.modelOverridden

  function changeOpen(
    nextOpen: boolean,
    details: { reason: string; cancel: () => void },
  ) {
    if (!nextOpen && showingModels && details.reason === 'escape-key') {
      details.cancel()
      setPane('agents')
      modelButtonRef.current?.focus({ preventScroll: true })
      return
    }
    if (nextOpen) {
      setPane('agents')
      agentList.reset()
      modelList.reset()
    }
    setOpen(nextOpen)
    onOpenChange?.(nextOpen)
  }

  const chooseStateRef = useRef({
    changing,
    modelLocked,
    selectedId: agent.selectedId,
    allowDeselect: agent.allowDeselect ?? true,
    selectAgent: agent.onSelect,
    setModel: modelSettings.setModel,
  })
  useLayoutEffect(() => {
    chooseStateRef.current = {
      changing,
      modelLocked,
      selectedId: agent.selectedId,
      allowDeselect: agent.allowDeselect ?? true,
      selectAgent: agent.onSelect,
      setModel: modelSettings.setModel,
    }
  })

  const choose = useCallback((entry: PickerEntry) => {
    const current = chooseStateRef.current
    if (current.changing) return
    const { kind, ref } = entry.identity
    if (kind === 'model' && current.modelLocked) return
    if (kind === 'agent' && ref === current.selectedId && !current.allowDeselect) {
      return
    }
    setChanging(kind)
    const result = kind === 'agent'
      ? current.selectAgent(ref === current.selectedId ? '' : ref)
      : current.setModel(ref)
    void Promise.resolve(result)
      .catch((error) => toastError(error, `Could not select the ${kind}`))
      .finally(() => setChanging(undefined))
  }, [])

  const content = (
    <>
      <PickerHeader
        agent={agent.headerAgent ?? agent.selectedAgent}
        agentLoading={agent.loading}
        model={modelLoading ? null : modelSettings.model}
        modelLoading={modelLoading || changing === 'agent'}
        modelOverridden={!modelLoading && modelSettings.modelOverridden}
        activePane={singlePane ? pane : undefined}
        onNavigate={setPane}
        modelButtonRef={modelButtonRef}
      />
      <PickerPanes
        compact={singlePane}
        showModels={showingModels}
        agents={
          <AgentsPickerView
            options={agent.options}
            sessionId={sessionId}
            canFilter={agent.inSession && agent.linkedIds.size > 0}
            showAll={showAll}
            onScopeChange={setShowAll}
            selected={agent.selectedId}
            organization={organization?.agent}
            loading={agent.loading}
            pending={Boolean(changing)}
            visible={agentsVisible}
            state={agentList}
            onSelect={choose}
          />
        }
        models={
          <ModelsPickerView
            organization={organization?.model}
            selected={modelLoading ? undefined : modelSettings.model?.id}
            selectionReady={!modelLoading}
            pending={modelLocked}
            visible={modelsVisible}
            state={modelList}
            onSelect={choose}
          />
        }
      />
      <PickerFooter
        settings={modelLoading ? undefined : modelSettings}
        disabled={modelPending}
        expanded={!singlePane}
        mobile={mobile}
        onToggleLayout={mobile ? undefined : () => setCollapsed((value) => !value)}
      />
    </>
  )

  if (mobile) {
    return (
      <Sheet.Root open={open} onOpenChange={changeOpen}>
        <Sheet.Trigger render={trigger} />
        <Sheet.Content
          side='bottom'
          aria-label={ariaLabel}
          className='gap-0 rounded-t-2xl pb-[env(safe-area-inset-bottom)]'
          finalFocus={triggerRef}
          initialFocus={false}
          showCloseButton={false}
          style={{
            bottom: keyboard.bottomInset,
            height: `min(31rem, ${keyboard.height ? `${keyboard.height}px` : '90dvh'})`,
          }}
        >
          {content}
        </Sheet.Content>
      </Sheet.Root>
    )
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <Popover.Trigger render={trigger} />
      <Popover.Content
        ref={popupRef}
        align={align}
        side={side}
        aria-label={ariaLabel}
        initialFocus={(type) => {
          if (type === 'touch') return false
          const search = popupRef.current?.querySelector<HTMLInputElement>(
            'section:not([inert]) [type="search"]',
          )
          if (!search) return true
          search.focus({ preventScroll: true })
          return false
        }}
        finalFocus={triggerRef}
        className={cn(
          'h-[min(31rem,var(--available-height,31rem))] gap-0 overflow-hidden rounded-2xl p-0',
          collapsed ? 'w-97.5' : 'w-170',
        )}
      >
        {content}
      </Popover.Content>
    </Popover>
  )
}
