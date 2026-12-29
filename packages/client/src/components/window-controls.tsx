import { CopyIcon, MinusIcon, SquareIcon, XIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { hasCustomWindowControls } from '@/lib/desktop-titlebar'
import { cn } from '@/lib/utils'
import type { WindowControlsBridge } from '@cv/core/desktop'
import { type ReactNode, useEffect, useState } from 'react'

/** Render integrated window caption buttons when custom titlebar buttons are enabled. */
export function WindowControls() {
  const controls = hasCustomWindowControls ? window.corvoriWindow : undefined
  if (!controls) return null
  return <WindowControlsBar controls={controls} />
}

function useWindowMaximized(controls: WindowControlsBridge) {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let active = true
    let pushed = false
    const unsubscribe = controls.onMaximizedChange((next) => {
      pushed = true
      setMaximized(next)
    })
    void controls.isMaximized()
      .then((initial) => {
        if (active && !pushed) setMaximized(initial)
      })
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [controls])

  return maximized
}

function WindowControlsBar({ controls }: { controls: WindowControlsBridge }) {
  const maximized = useWindowMaximized(controls)
  const maximizeLabel = maximized ? 'Restore' : 'Maximize'

  return (
    <div
      data-slot='window-controls'
      className='fixed top-0 right-0 z-80 flex h-(--bar-height) w-(--bar-right) items-center justify-end pr-1.5 pl-2.5 select-none [app-region:no-drag]'
    >
      <WindowControlButton
        label='Minimize'
        onClick={() => void controls.minimize()}
      >
        <MinusIcon className='size-4' />
      </WindowControlButton>
      <WindowControlButton
        label={maximizeLabel}
        onClick={() => void controls.toggleMaximize()}
      >
        {maximized
          ? <CopyIcon className='size-3.5 rotate-180' />
          : <SquareIcon className='size-3.5' />}
      </WindowControlButton>
      <WindowControlButton
        label='Close'
        destructive
        onClick={() => void controls.close()}
      >
        <XIcon className='size-4.5' />
      </WindowControlButton>
    </div>
  )
}

type WindowControlButtonProps = {
  label: string
  destructive?: boolean
  onClick: () => void
  children: ReactNode
}

function WindowControlButton({
  label,
  destructive = false,
  onClick,
  children,
}: WindowControlButtonProps) {
  return (
    <RippleButton
      variant='stealth'
      rippleVariant={destructive ? 'destructive' : undefined}
      size='icon'
      aria-label={label}
      title={label}
      className={cn(
        'text-muted-foreground size-10 rounded-full',
        destructive
          ? 'hover:bg-m3-error-container hover:text-m3-on-error-container'
          : 'hover:text-foreground',
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </RippleButton>
  )
}
