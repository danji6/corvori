import { ArrowLeftIcon, ArrowRightIcon, RefreshCwIcon } from '@/components/ui/icons'
import { Input } from '@/components/ui/input'
import { RippleButton } from '@/components/ui/ripple-button'
import type { WorkspaceFileIndex } from '@/hooks/chat/workspace'
import { api } from '@cv/convex/_generated/api'
import { type BrowserState, type BrowserTabInfo, browserUrl, type ViewerInput } from '@cv/core/browser'
import type { FileTarget } from '@cv/core/workspace/viewer'
import { useAction } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { FileMentionPicker } from '../workspace/file-mention-picker'
import { useAddressBarFiles } from './address-bar-files'
import { BrowserViewportStatus, PendingOriginBanner } from './browser-status'
import { browserPoint, connectBrowser, keyboardInput } from './connection'
import { NativeSurface } from './native-surface'

export type Grant = NonNullable<FunctionReturnType<typeof api.sessions.browserAccess>>

type Send = (input: ViewerInput) => void
type Controls = { state: BrowserState; send: Send; active: boolean }
type ScopedBrowserState = { key?: string; value?: BrowserState }

export function useBrowser(grant?: Grant) {
  const ticket = useAction(api.actions.sessions.browserTicket)
  const grantKey = grant
    ? `${grant.sessionId}:${grant.userId}:${grant.access}`
    : undefined
  const [scopedState, setScopedState] = useState<ScopedBrowserState>({})
  const state = scopedState.key === grantKey ? scopedState.value : undefined
  const [epoch, setEpoch] = useState(0)
  const element = useRef<HTMLImageElement | null>(null)
  const frame = useRef<string | undefined>(undefined)

  const clearFrame = useCallback(() => {
    if (frame.current) URL.revokeObjectURL(frame.current)
    frame.current = undefined
    element.current?.removeAttribute('src')
  }, [])

  const image = useCallback((node: HTMLImageElement | null) => {
    element.current = node
    if (node && frame.current) node.src = frame.current
  }, [])

  const client = useRef<ReturnType<typeof connectBrowser> | null>(null)
  const selected = state?.selected
  const revision = state?.revision

  const send = useCallback<Send>(input => {
    client.current?.send(input,
      revision === undefined ? undefined : { selected, revision })
  }, [selected, revision])

  const sessionId = grant?.sessionId

  useEffect(() => {
    if (!sessionId || !grantKey) {
      clearFrame()
      return
    }
    let previous: BrowserState | undefined
    const connection = connectBrowser({
      ticket: () => ticket({ sessionId }),
      state: next => {
        if (
          !next.url || next.navigationError || next.selected !== previous?.selected
          || next.revision !== previous?.revision
        ) clearFrame()
        previous = next
        setScopedState({ key: grantKey, value: next })
      },
      frame: blob => {
        if (frame.current) URL.revokeObjectURL(frame.current)
        frame.current = URL.createObjectURL(blob)
        if (element.current) element.current.src = frame.current
      },
      offline: () => {
        clearFrame()
        previous = undefined
        setScopedState({ key: grantKey, value: undefined })
        setEpoch(n => n + 1)
      },
    })
    client.current = connection
    return () => {
      connection.close()
      client.current = null
      clearFrame()
    }
  }, [ticket, sessionId, grantKey, clearFrame])

  return { state, epoch, send, image, clearFrame }
}

type PanelProps = Pick<ReturnType<typeof useBrowser>, 'image' | 'send' | 'clearFrame'> & {
  grant: Grant
  state: BrowserState
  tab: BrowserTabInfo
  fileIndex?: WorkspaceFileIndex
  onOpenFile?: (target: FileTarget) => void
}

const minViewport = 100
const maxViewport = 4096
const resizeDebounceMs = 100

/** Sync the remote browser viewport to this pane for non-native controllers. */
function useViewportResize(
  viewportRef: React.RefObject<HTMLDivElement | null>,
  active: boolean,
  tabId: string,
  state: BrowserState,
  send: Send,
) {
  const sync = useEffectEvent((width: number, height: number) => {
    send({ action: 'resize', width, height })
  })
  const serverSize = useEffectEvent(() => ({
    width: state.width,
    height: state.height,
  }))

  useEffect(() => {
    const node = viewportRef.current
    if (!active || !node || window.corvori?.browserView) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const measure = () => {
      const rect = node.getBoundingClientRect()
      const width = Math.min(maxViewport, Math.round(rect.width))
      const height = Math.min(maxViewport, Math.round(rect.height))
      if (width < minViewport || height < minViewport) return
      const current = serverSize()
      if (current.width === width && current.height === height) return
      sync(width, height)
    }

    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(measure, resizeDebounceMs)
    })
    observer.observe(node)

    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [active, tabId, viewportRef])
}

export function BrowserPanel({
  grant,
  state,
  tab,
  send,
  image,
  clearFrame,
  fileIndex,
  onOpenFile,
}: PanelProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const ready = state.selected === tab.id
  const active = ready && grant.access === 'control'
  const addressState = ready ? state : { ...state, url: tab.url, native: undefined }
  const pending = ready ? state.pending : undefined

  const showSurface = ready
    && !state.setup
    && !state.crashed
    && !state.navigationError
    && !state.sleeping

  useViewportResize(viewportRef, active, tab.id, state, send)

  return (
    <section aria-label='Live browser' className='flex min-h-0 flex-1 flex-col gap-2 p-3'>
      <AddressBar
        key={tab.id}
        state={addressState}
        active={active}
        send={send}
        fileIndex={fileIndex}
        onOpenFile={onOpenFile}
      />
      {pending && active && (
        <PendingOriginBanner
          origin={pending.origin}
          onDismiss={() => send({ action: 'dismiss', requestId: pending.id })}
          onAllow={() => send({ action: 'allow', requestId: pending.id })}
        />
      )}
      <div
        ref={viewportRef}
        className='bg-muted relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl'
      >
        {!ready
          ? null
          : showSurface
          ? (
            <BrowserSurface
              state={state}
              active={active}
              send={send}
              image={image}
              clearFrame={clearFrame}
            />
          )
          : (
            <BrowserViewportStatus
              state={state}
              active={active}
              admin={grant.admin}
              onInstall={() => send({ action: 'install' })}
              onReload={() => send({ action: 'reload' })}
            />
          )}
      </div>
    </section>
  )
}

export type AddressBarProps = {
  state?: BrowserState
  send?: Send
  active: boolean
  fileIndex?: WorkspaceFileIndex
  onOpenFile?: (target: FileTarget) => void
}

export function AddressBar({
  state,
  send,
  active,
  fileIndex,
  onOpenFile,
}: AddressBarProps) {
  const [draft, setDraft] = useState<string>()
  const formRef = useRef<HTMLFormElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)

  const canBrowse = Boolean(send)
  const canOpenFile = Boolean(active && onOpenFile && fileIndex?.enabled)
  const filesOnly = !canBrowse && canOpenFile

  const files = useAddressBarFiles({
    draft,
    setDraft,
    filesOnly,
    enabled: canOpenFile,
    fileIndex,
    onOpenFile,
  })

  useEffect(() => {
    if (!state?.native || !send) return
    return window.corvori?.onBrowserShortcut(command => {
      if (command.token !== state.native) return
      if (command.action === 'open') return send({ action: 'open', url: command.url })
      addressRef.current?.focus()
      addressRef.current?.select()
    })
  }, [state?.native, send])

  const controls = [
    ['back', ArrowLeftIcon],
    ['forward', ArrowRightIcon],
    ['reload', RefreshCwIcon],
  ] as const

  const placeholder = canBrowse && canOpenFile
    ? 'Enter URL or %file'
    : canBrowse
    ? 'Enter URL'
    : 'Open workspace file…'

  return (
    <form
      ref={formRef}
      className={state
        ? 'flex min-w-0 shrink-0 items-center gap-1'
        : 'w-full'}
      onSubmit={event => {
        event.preventDefault()
        const field = addressRef.current
        if (field && files.submitQuery(field)) return
        if (!send) return
        const address = (draft ?? state?.url ?? '').trim()
        if (!address) return
        const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(address)
        const prefix = local ? 'http://' : 'https://'
        const url = browserUrl(address.includes('://') ? address : prefix + address)
        if (!url || url.href.length > 4096) {
          field?.setCustomValidity('Enter a valid HTTP or HTTPS address.')
          field?.reportValidity()
          return
        }
        send(
          state
            ? { action: 'navigate', url: url.href }
            : { action: 'open', url: url.href },
        )
        setDraft(undefined)
        files.reset()
      }}
    >
      {state && send && controls.map(([action, Icon]) => (
        <RippleButton
          key={action}
          aria-label={action}
          disabled={!active || !state.url}
          variant='stealth'
          size='icon'
          className='size-7 shrink-0'
          onClick={() => send({ action })}
        >
          <Icon />
        </RippleButton>
      ))}
      <div className='relative min-w-0 flex-1'>
        <Input
          ref={addressRef}
          onFocus={event => {
            event.currentTarget.select()
            files.warmIndex()
          }}
          autoFocus={!state}
          size={state ? 'sm' : undefined}
          aria-label={state ? 'Browser address' : 'New tab address'}
          placeholder={placeholder}
          readOnly={!active}
          value={draft ?? state?.url ?? ''}
          onChange={event => {
            event.currentTarget.setCustomValidity('')
            setDraft(event.target.value)
          }}
          onKeyDown={files.handleKeyDown}
          onBlur={event => {
            if (formRef.current?.contains(event.relatedTarget)) return
            event.currentTarget.setCustomValidity('')
            setDraft(undefined)
            files.reset()
          }}
        />
        {files.open && (
          <FileMentionPicker
            placement='below'
            matches={files.matches}
            selectedIndex={files.selectedIndex}
            onSelectedIndexChange={files.setSelectedIndex}
            onSelect={entry => files.selectEntry(entry, 'activate')}
          />
        )}
      </div>
    </form>
  )
}

type SurfaceProps = Controls & {
  image: React.RefCallback<HTMLImageElement>
  clearFrame: () => void
}

function BrowserSurface({ image, clearFrame, state, active, send }: SurfaceProps) {
  return (
    <NativeSurface token={state.native} send={send} clearFrame={clearFrame}>
      <img
        ref={image}
        hidden={!state.url}
        alt='Live browser page'
        tabIndex={active ? 0 : -1}
        draggable={false}
        className='focus-visible:outline-primary max-h-full max-w-full select-none [&:not([src])]:hidden'
        style={{
          aspectRatio: state.width / state.height,
          width: '100%',
          objectFit: 'contain',
        }}
        onClick={event => {
          if (!active) return
          event.currentTarget.focus()
          const point = browserPoint(event.clientX, event.clientY,
            event.currentTarget.getBoundingClientRect(), state)
          if (point) send({ action: 'click', ...point })
        }}
        onWheel={event => {
          if (!active) return
          const point = browserPoint(event.clientX, event.clientY,
            event.currentTarget.getBoundingClientRect(), state)
          if (point) {
            send({ action: 'scroll', ...point, dx: event.deltaX, dy: event.deltaY })
          }
        }}
        onPaste={event => {
          if (active) {
            const text = event.clipboardData.getData('text')
            for (let i = 0; i < text.length; i += 8192) {
              send({ action: 'type', text: text.slice(i, i + 8192) })
            }
          }
        }}
        onKeyDown={event => {
          if (!active) return
          const input = keyboardInput(event.nativeEvent)
          if (!input) return
          event.preventDefault()
          event.stopPropagation()
          send(input)
        }}
      />
    </NativeSurface>
  )
}
