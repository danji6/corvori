import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import type { useMessageStore } from '@/hooks/chat'
import { useMessageReveal } from '@/hooks/chat/message-list/message-reveal'
import type { MessageRow } from '@/lib/chat/rows'
import { ScrollCoordinator } from '@/lib/scroll-coordinator'
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

type HarnessOptions = {
  messageIds: string[]
  isAtLiveTail: boolean
  autoScroll: boolean
}

let root: Root
let deps: ScrollDeps
let state: HarnessOptions
let view: ReturnType<typeof useMessageReveal>
let frames: Map<number, FrameRequestCallback>
let restore: () => void

const followToBottom = mock(() => {})
const returnToLatest = mock(() => {})
const scrollToBottom = mock((_immediate?: boolean) => {})
const holdPosition = mock(() => {})
const scrollToIndex = mock(() => {})
const messageStore = {
  getMessage: () => undefined,
  getMessageMetadata: () => undefined,
} as unknown as ReturnType<typeof useMessageStore>

function Harness() {
  const value = useMessageReveal(deps, {
    returnToLatest,
    messageIds: state.messageIds,
    messageStore,
    profileId: 'user-1',
    isLoading: false,
    isAtBottom: true,
    isAtLiveTail: state.isAtLiveTail,
    followToBottom: state.autoScroll ? followToBottom : undefined,
  })
  useLayoutEffect(() => {
    view = value
  }, [value])
  return null
}

function render(patch: Partial<HarnessOptions> = {}) {
  state = { ...state, ...patch }
  deps.metaRef.current.isAtLiveTail = state.isAtLiveTail
  act(() => root.render(<Harness />))
}

function advanceFrame() {
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(performance.now())
}

beforeEach(() => {
  frames = new Map()
  let nextFrame = 0
  const request = spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
    (callback) => {
      frames.set(++nextFrame, callback)
      return nextFrame
    },
  )
  const cancel = spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(
    (id) => {
      frames.delete(id)
    },
  )
  restore = () => {
    request.mockRestore()
    cancel.mockRestore()
  }

  state = { messageIds: ['m1'], isAtLiveTail: true, autoScroll: true }
  deps = {
    scroller: {
      coordinator: new ScrollCoordinator(),
      scrollToBottom,
      holdPosition,
    } as unknown as ScrollDeps['scroller'],
    virtuaRef: { current: { scrollToIndex } },
    rowsRef: {
      current: [
        { key: 'm1', messageId: 'm1', kind: 'group' },
        { key: 'm2', messageId: 'm2', kind: 'group' },
      ] as MessageRow[],
    },
    metaRef: {
      current: {
        canLoadOlder: false,
        canLoadNewer: false,
        isAtLiveTail: true,
        isLoadingOlder: false,
        isLoadingNewer: false,
      },
    },
    topPadding: 16,
  } as unknown as ScrollDeps

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  render()
})

afterEach(() => {
  act(() => root.unmount())
  restore()
  followToBottom.mockClear()
  returnToLatest.mockClear()
  scrollToBottom.mockClear()
  holdPosition.mockClear()
  scrollToIndex.mockClear()
  document.body.replaceChildren()
})

test('follows sent messages smoothly when already at the live tail', () => {
  const finish = view.trackPendingSend('optimistic:1')
  render({ messageIds: ['m1', 'optimistic:1'] })

  expect(finish()).toBe(true)
  expect(scrollToBottom).toHaveBeenCalledTimes(1)
  expect(scrollToBottom).toHaveBeenCalledWith(false)
  expect(followToBottom).not.toHaveBeenCalled()
})

test('jumps back to the live tail when sending from an older history page', () => {
  render({ isAtLiveTail: false })
  act(() => view.revealSentMessage('m2'))

  expect(followToBottom).toHaveBeenCalledTimes(1)
  expect(scrollToBottom).not.toHaveBeenCalled()
})

test('navigates to the sent message in into-view mode', () => {
  render({ autoScroll: false })
  act(() => view.revealSentMessage('m2'))
  advanceFrame()

  expect(holdPosition).toHaveBeenCalledTimes(1)
  expect(scrollToIndex).toHaveBeenCalledWith(1, { align: 'start', offset: -64 })
  expect(scrollToBottom).not.toHaveBeenCalled()
  expect(followToBottom).not.toHaveBeenCalled()
})
