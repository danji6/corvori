import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ContextMenu } from '@/components/ui/context-menu'
import { Sidebar, useSidebar } from '@/components/ui/sidebar'
import { useEffect, useRef, useState } from 'react'
import '@/globals.css'

function RevealBridge({
  revealRef,
}: {
  revealRef: React.RefObject<(() => void) | null>
}) {
  const { reveal } = useSidebar()
  useEffect(() => {
    revealRef.current = reveal
    return () => {
      revealRef.current = null
    }
  }, [reveal, revealRef])
  return null
}

export function SidebarFixture() {
  const params = new URLSearchParams(location.search)
  const side = params.get('side') === 'right' ? 'right' : 'left'
  const resizable = params.get('resizable') === '1'
  const defaultCollapsed = params.get('collapsed') === '1'
  const initialWidth = Number(params.get('initial') ?? '') || 520
  const [browserTab, setBrowserTab] = useState(params.get('tab') === 'browser')
  const [savedWidth, setSavedWidth] = useState<number | null>(null)
  const [lastAction, setLastAction] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const revealRef = useRef<(() => void) | null>(null)

  if (resizable) {
    return (
      <Sidebar.Shell className='h-dvh'>
        <main
          data-slot='fixture-main'
          className='flex min-w-0 flex-1 flex-col p-4'
        >
          <span data-testid='saved-width'>{savedWidth ?? ''}</span>
          <span data-testid='last-action'>{lastAction}</span>
          <button
            type='button'
            data-testid='reveal-sidebar'
            className='mt-4 self-start'
            onClick={() => {
              setBrowserTab(true)
              revealRef.current?.()
            }}
          >
            Reveal sidebar
          </button>
        </main>
        <Sidebar
          side={side}
          width={80}
          collapsedWidth={side === 'right' ? 0 : undefined}
          defaultCollapsed={defaultCollapsed}
        >
          <RevealBridge revealRef={revealRef} />
          <div className='sticky top-0 z-45 h-0 w-0 shrink-0'>
            <div className='absolute top-2 right-2'>
              <Sidebar.Toggle />
            </div>
          </div>
          <Sidebar.Panel
            resize={browserTab
              ? { initial: initialWidth, save: setSavedWidth }
              : undefined}
          >
            <Sidebar.Expanded>
              <Sidebar.Header>
                <div className='flex gap-2'>
                  <button
                    type='button'
                    role='tab'
                    aria-selected={!browserTab}
                    onClick={() => setBrowserTab(false)}
                  >
                    Session
                  </button>
                  <button
                    type='button'
                    role='tab'
                    aria-selected={browserTab}
                    onClick={() => setBrowserTab(true)}
                  >
                    Browser
                  </button>
                </div>
              </Sidebar.Header>
              <Sidebar.Content>
                <ContextMenu>
                  <ContextMenu.Trigger>
                    <div data-testid='sidebar-context-target' className='p-4'>
                      {browserTab ? 'Browser content' : 'Session content'}
                    </div>
                  </ContextMenu.Trigger>
                  <ContextMenu.Content>
                    <ContextMenu.Item onSelect={() => setLastAction('pin')}>
                      Pin item
                    </ContextMenu.Item>
                    <ContextMenu.Item onSelect={() => setLastAction('duplicate')}>
                      Duplicate item
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu>
                <button
                  type='button'
                  data-testid='sidebar-delete-trigger'
                  className='mx-4 self-start'
                  onClick={() => setConfirmOpen(true)}
                >
                  Delete item
                </button>
                <ConfirmDialog
                  open={confirmOpen}
                  onOpenChange={setConfirmOpen}
                  title='Delete item?'
                  description='This cannot be undone.'
                  confirmText='Delete'
                  variant='destructive'
                  onConfirm={() => setLastAction('delete')}
                />
              </Sidebar.Content>
            </Sidebar.Expanded>
          </Sidebar.Panel>
        </Sidebar>
      </Sidebar.Shell>
    )
  }

  return (
    <Sidebar.Shell className='h-dvh'>
      <Sidebar side={side} width={80} defaultCollapsed={false}>
        <Sidebar.Panel>
          <Sidebar.Collapsed>
            <Sidebar.Header className='items-center'>
              <Sidebar.Toggle />
            </Sidebar.Header>
            <Sidebar.Content>Icons</Sidebar.Content>
            <Sidebar.Footer>Settings</Sidebar.Footer>
          </Sidebar.Collapsed>
          <Sidebar.Expanded>
            <Sidebar.Header>
              <Sidebar.Toggle />
              <button className='h-10'>New session</button>
            </Sidebar.Header>
            <Sidebar.Content>
              {Array.from({ length: 40 },
                (_, index) => (
                  <div key={index} className='h-10 shrink-0'>
                    Session {index + 1}
                  </div>
                ))}
            </Sidebar.Content>
            <Sidebar.Footer>
              <button className='h-10'>Agents</button>
              <button className='h-10'>Settings</button>
            </Sidebar.Footer>
          </Sidebar.Expanded>
        </Sidebar.Panel>
      </Sidebar>
    </Sidebar.Shell>
  )
}
