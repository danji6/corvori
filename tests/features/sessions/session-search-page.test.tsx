import { usePaginationWindow } from '@/hooks/chat/pagination-window'
import type { SessionGroupPage } from '@/hooks/chat/sessions'
import type { SessionListItem } from '@/lib/chat'
import { afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { act, StrictMode, useLayoutEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let root: Root | null = null
let view: SessionGroupPage
let update: (page: SessionGroupPage) => void
let source: SessionGroupPage
let identity = 'first'
const requests = mock((_count: number) => {
  update({ ...source, status: 'LoadingMore' })
})

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  requests.mockClear()
  identity = 'first'
})

function Harness({ initial }: { initial: SessionGroupPage }) {
  const [page, setPage] = useState(initial)
  const window = usePaginationWindow({
    initialSize: 20,
    status: page.status,
    loaded: page.results.length,
    loadMore: page.loadMore,
  })
  useLayoutEffect(() => {
    source = page
    update = setPage
    view = {
      ...page,
      status: window.status,
      results: page.results.slice(0, window.visible),
      loadMore: window.showMore,
      showLess: window.showLess,
    }
  }, [page, window])
  return null
}

function items(start: number, count: number): SessionListItem[] {
  return Array.from({ length: count }, (_, i) => ({
    _id: `session-${start + i}` as SessionListItem['_id'],
    _creationTime: start + i,
    owned: true,
    participants: [],
  }))
}

async function render(initial: SessionGroupPage) {
  if (!root) {
    const element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
  }
  await act(async () => {
    root!.render(
      <StrictMode>
        <Harness key={identity} initial={initial} />
      </StrictMode>,
    )
  })
}

function initial(results: SessionListItem[] = []): SessionGroupPage {
  return { results, status: 'CanLoadMore', loadMore: requests }
}

async function resolve(count: number, exhausted = false) {
  await act(async () => {
    update({
      ...source,
      results: [...source.results, ...items(source.results.length, count)],
      status: exhausted ? 'Exhausted' : 'CanLoadMore',
    })
  })
}

test('empty and partial pages wait for one fixed-size request per click', async () => {
  await render(initial())
  expect(view.status).toBe('CanLoadMore')
  expect(requests).not.toHaveBeenCalled()
  for (const count of [0, 3, 0, 20]) {
    await act(async () => view.loadMore(20))
    expect(view.status).toBe('LoadingMore')
    await resolve(count)
    expect(view.status).toBe('CanLoadMore')
  }
  expect(requests.mock.calls).toEqual([[20], [20], [20], [20]])
  expect(view.results).toHaveLength(23)
  await act(async () => view.loadMore(20))
  await resolve(0)
  expect(view.results).toHaveLength(23)
  await act(async () => view.showLess?.())
  expect(view.results).toHaveLength(20)
})

test('stops at exhaustion, including a completely empty search', async () => {
  await render(initial())
  await resolve(0, true)
  expect(view.results).toHaveLength(0)
  expect(view.status).toBe('Exhausted')
  const count = requests.mock.calls.length
  await act(async () => view.loadMore(20))
  expect(requests).toHaveBeenCalledTimes(count)
})

test('resets the requested target when the query or visibility identity changes', async () => {
  await render(initial(items(0, 20)))
  await act(async () => view.loadMore(20))
  expect(view.status).toBe('LoadingMore')
  identity = 'second:show-hidden'
  await render(initial(items(100, 20)))
  expect(view.status).toBe('CanLoadMore')
  expect(String(view.results[0]!._id)).toBe('session-100')
  expect(view.results).toHaveLength(20)
})
