import { FileTextIcon, MessagesSquareIcon, PlusIcon, XIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type { SideChatListItem } from '@cv/convex/model/session/sideChats'
import { type BrowserTabInfo, browserUrl } from '@cv/core/browser'
import { closestCenter, DndContext, type DragEndEvent, type Modifier, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, useSortable } from '@dnd-kit/sortable'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

import { sidebarPanelId, sidebarTabId } from './browser/browser-tabs'
import type { FileTab } from './files/file-tabs'
import { sideChatLabel, sideChatTabId } from './side-chats/side-chat-context'
import { SideChatMenu } from './side-chats/side-chat-menu'

const restrictToHorizontalAxis: Modifier = ({ transform }) => ({
  ...transform,
  y: 0,
})

type RightSidebarTabBarProps = {
  idPrefix: string
  files: FileTab[]
  onCloseFile: (id: string) => void
  sideChats: SideChatListItem[]
  browserTabs: BrowserTabInfo[]
  selected: string
  draft: boolean
  browserControl: boolean
  canOpenNewTab: boolean
  isOpen: boolean
  onSelect: (value: string) => void
  onCloseSideChat: (sessionId: string) => void
  onCloseBrowserTab: (tabId: string) => void
  onReorderBrowserTabs: (tabId: string, index: number) => void
  onNewTab: () => void
}

function browserTabLabel(tab: BrowserTabInfo) {
  return tab.title || browserUrl(tab.url)?.host || 'Page'
}

function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
  if (!keys.includes(event.key)) return

  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  )
  const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
  if (index === -1 || !tabs.length) return

  event.preventDefault()

  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
    ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length

  tabs[next].focus()
  tabs[next].click()
}

type ContentTabProps = {
  idPrefix: string
  active: boolean
  onSelect: (value: string) => void
  onClose: (id: string) => void
} & ({ file: FileTab; chat?: never } | { chat: SideChatListItem; file?: never })

function ContentTab({
  idPrefix,
  chat,
  file,
  active,
  onSelect,
  onClose,
}: ContentTabProps) {
  const value = file ? file.id : sideChatTabId(chat._id)
  const closeId = file ? file.id : chat._id
  const label = file ? file.name : sideChatLabel(chat)

  return (
    <div
      data-slot={file ? 'file-tab' : 'side-chat-tab'}
      className={cn(
        'relative flex h-8 shrink-0 items-center rounded-full transition-colors select-none',
        active
          ? 'bg-m3-secondary text-m3-on-secondary'
          : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
      )}
    >
      <button
        type='button'
        role='tab'
        id={sidebarTabId(idPrefix, value)}
        aria-selected={active}
        aria-controls={sidebarPanelId(idPrefix, value)}
        tabIndex={active ? 0 : -1}
        title={file?.path ?? label}
        onClick={() => onSelect(value)}
        onAuxClick={(event) => {
          if (event.button === 1) {
            event.preventDefault()
            onClose(closeId)
          }
        }}
        className='focus-visible:outline-primary flex h-full min-w-18 cursor-pointer items-center gap-1.5 rounded-full pr-7 pl-2.5 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:-outline-offset-2'
      >
        {file ? <FileTextIcon className='size-3.5 shrink-0' /> : chat?.isStreaming
          ? (
            <span
              aria-hidden='true'
              className='bg-primary size-2 shrink-0 animate-pulse rounded-full'
            />
          )
          : <MessagesSquareIcon className='size-3.5 shrink-0 opacity-80' />}
        <span className='max-w-36 truncate'>{label}</span>
        {file?.dirty && (
          <span
            aria-label='Unsaved changes'
            className='size-1.5 shrink-0 rounded-full bg-current opacity-85'
          />
        )}
      </button>
      <button
        type='button'
        aria-label={`Close ${label}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onClose(closeId)
        }}
        className='focus-visible:outline-primary absolute right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full opacity-75 transition-[background-color,opacity] hover:bg-current/15 hover:opacity-100 focus-visible:outline-2'
      >
        <XIcon className='size-3' />
      </button>
    </div>
  )
}

function SortableBrowserTab({
  idPrefix,
  tab,
  active,
  control,
  draggable,
  onSelect,
  onClose,
}: {
  idPrefix: string
  tab: BrowserTabInfo
  active: boolean
  control: boolean
  draggable: boolean
  onSelect: (id: string) => void
  onClose: (id: string) => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: tab.id, disabled: !draggable })

  const tabProps = { ...attributes, role: 'tab' as const, tabIndex: active ? 0 : -1 }
  const name = browserTabLabel(tab)
  const style = {
    transform: transform ? `translate3d(${transform.x}px, 0, 0)` : undefined,
    transition,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-slot='browser-tab'
      className={cn(
        'relative flex h-8 shrink-0 items-center rounded-full transition-colors select-none',
        active
          ? 'bg-m3-secondary text-m3-on-secondary'
          : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
        isDragging && 'z-10 shadow-sm',
      )}
    >
      <button
        type='button'
        {...tabProps}
        {...(draggable ? listeners : undefined)}
        id={sidebarTabId(idPrefix, tab.id)}
        aria-selected={active}
        aria-controls={sidebarPanelId(idPrefix, tab.id)}
        title={tab.url}
        onClick={() => onSelect(tab.id)}
        onAuxClick={(event) => {
          if (control && event.button === 1) {
            event.preventDefault()
            onClose(tab.id)
          }
        }}
        className={cn(
          'focus-visible:outline-primary flex h-full min-w-16 items-center rounded-full pl-3 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:-outline-offset-2',
          control ? 'pr-7' : 'pr-3',
          draggable ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer',
        )}
      >
        <span className='max-w-36 truncate'>{name}</span>
      </button>
      {control && (
        <button
          type='button'
          aria-label={`Close ${name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onClose(tab.id)
          }}
          className='focus-visible:outline-primary absolute right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full opacity-75 transition-[background-color,opacity] hover:bg-current/15 hover:opacity-100 focus-visible:outline-2'
        >
          <XIcon className='size-3' />
        </button>
      )}
    </div>
  )
}

function StaticTab({
  idPrefix,
  value,
  label,
  active,
  onSelect,
}: {
  idPrefix: string
  value: string
  label: string
  active: boolean
  onSelect: (value: string) => void
}) {
  return (
    <button
      type='button'
      role='tab'
      id={sidebarTabId(idPrefix, value)}
      aria-selected={active}
      aria-controls={sidebarPanelId(idPrefix, value)}
      tabIndex={active ? 0 : -1}
      onClick={() => onSelect(value)}
      className={cn(
        'focus-visible:outline-primary flex h-8 shrink-0 cursor-pointer items-center rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2',
        active
          ? 'bg-m3-secondary text-m3-on-secondary'
          : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
}

function scrollActiveTabIntoView(list: HTMLElement | null) {
  const active = list?.querySelector<HTMLElement>('[aria-selected="true"]')
  if (!list || !active) return
  const listRect = list.getBoundingClientRect()
  const tabRect = active.getBoundingClientRect()
  const pad = 4
  if (tabRect.left < listRect.left + pad) {
    list.scrollLeft -= listRect.left + pad - tabRect.left
  } else if (tabRect.right > listRect.right - pad) {
    list.scrollLeft += tabRect.right - (listRect.right - pad)
  }
}

export function RightSidebarTabBar({
  idPrefix,
  sideChats,
  files,
  onCloseFile,
  browserTabs,
  selected,
  draft,
  browserControl,
  canOpenNewTab,
  isOpen,
  onSelect,
  onCloseSideChat,
  onCloseBrowserTab,
  onReorderBrowserTabs,
  onNewTab,
}: RightSidebarTabBarProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const [optimistic, setOptimistic] = useState<{
    base: BrowserTabInfo[]
    items: BrowserTabInfo[]
  }>()

  const orderedBrowserTabs = optimistic?.base === browserTabs
    ? optimistic.items
    : browserTabs
  const canReorder = browserControl && orderedBrowserTabs.length > 1

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  )

  useEffect(() => {
    if (!isOpen) return
    scrollActiveTabIntoView(listRef.current)
  }, [selected, isOpen])

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    const from = orderedBrowserTabs.findIndex((tab) => tab.id === active.id)
    const to = orderedBrowserTabs.findIndex((tab) => tab.id === over.id)
    if (from === -1 || to === -1 || from === to) return
    setOptimistic({
      base: browserTabs,
      items: arrayMove(orderedBrowserTabs, from, to),
    })
    onReorderBrowserTabs(String(active.id), to)
  }

  return (
    <div className='bg-muted mx-3 mt-2 flex min-w-0 items-center gap-1 rounded-full p-1'>
      <div
        ref={listRef}
        role='tablist'
        aria-label='Session workspace'
        onKeyDown={handleTabListKeyDown}
        onWheel={(event) => {
          const el = event.currentTarget
          if (!event.deltaY || el.scrollWidth <= el.clientWidth) return
          el.scrollLeft += event.deltaY
        }}
        className='flex min-w-0 scrollbar-none items-center gap-1 overflow-x-auto rounded-full [&::-webkit-scrollbar]:hidden'
      >
        <StaticTab
          idPrefix={idPrefix}
          value='session'
          label='Session'
          active={selected === 'session'}
          onSelect={onSelect}
        />
        {sideChats.map((chat) => (
          <SideChatMenu key={chat._id} sessionId={chat._id}>
            <ContentTab
              idPrefix={idPrefix}
              chat={chat}
              active={selected === sideChatTabId(chat._id)}
              onSelect={onSelect}
              onClose={onCloseSideChat}
            />
          </SideChatMenu>
        ))}
        {files.map(file => (
          <ContentTab
            key={file.id}
            file={file}
            active={selected === file.id}
            idPrefix={idPrefix}
            onSelect={onSelect}
            onClose={onCloseFile}
          />
        ))}
        {orderedBrowserTabs.length > 0 && (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToHorizontalAxis]}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={orderedBrowserTabs.map((tab) => tab.id)}
              strategy={horizontalListSortingStrategy}
            >
              {orderedBrowserTabs.map((tab) => (
                <SortableBrowserTab
                  key={tab.id}
                  idPrefix={idPrefix}
                  tab={tab}
                  active={selected === tab.id}
                  control={browserControl}
                  draggable={canReorder}
                  onSelect={onSelect}
                  onClose={onCloseBrowserTab}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>
      {canOpenNewTab && (
        <button
          type='button'
          id={sidebarTabId(idPrefix, 'new')}
          aria-label='New tab'
          aria-pressed={draft}
          onClick={onNewTab}
          className={cn(
            'focus-visible:outline-primary ml-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors outline-none focus-visible:outline-2 focus-visible:-outline-offset-2',
            draft
              ? 'bg-m3-secondary text-m3-on-secondary'
              : 'text-muted-foreground hover:bg-m3-surface-container-high hover:text-foreground',
          )}
        >
          <PlusIcon className='size-4' />
        </button>
      )}
    </div>
  )
}
