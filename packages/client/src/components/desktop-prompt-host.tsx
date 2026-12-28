import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type { DesktopPrompt, DesktopPromptResponse } from '@cv/core/desktop'
import { useEffect, useRef, useState } from 'react'

/** Renders desktop main-process confirmation prompts inside the active window. */
export function DesktopPromptHost() {
  const [prompt, setPrompt] = useState<DesktopPrompt | null>(null)
  const [displayed, setDisplayed] = useState<DesktopPrompt | null>(null)
  const promptRef = useRef<DesktopPrompt | null>(null)
  const answeredRef = useRef<number | null>(null)

  useEffect(() => {
    const desktop = window.corvori
    if (!desktop) return
    return desktop.onPrompt(next => {
      promptRef.current = next
      if (next) {
        answeredRef.current = null
        setDisplayed(next)
      }
      setPrompt(next)
    })
  }, [])

  function respond(response: DesktopPromptResponse) {
    const active = promptRef.current
    if (!active || answeredRef.current === active.id) return
    answeredRef.current = active.id
    void window.corvori?.respondPrompt(active.id, response)
  }

  if (!displayed) return null

  return (
    <ConfirmDialog
      className='max-h-(--dialog-max-height,calc(100dvh-2rem)) overflow-y-auto'
      open={!!prompt}
      onOpenChange={open => {
        if (!open) respond(false)
      }}
      onOpenChangeComplete={open => {
        if (!open && !promptRef.current) setDisplayed(null)
      }}
      variant={displayed.variant}
      title={displayed.title}
      description={
        <span className='block max-h-60 overflow-y-auto wrap-anywhere whitespace-pre-line'>
          {displayed.description}
          {displayed.copyFailed && (
            <span role='alert' className='text-destructive mt-2 block'>
              Could not copy the link. Try again or choose Open.
            </span>
          )}
        </span>
      }
      confirmText={displayed.confirmText}
      cancelText={displayed.cancelText}
      extraAction={displayed.canCopyLink
        ? {
          text: 'Copy Link',
          variant: 'input',
          onConfirm: () => respond('copyLink'),
        }
        : undefined}
      onConfirm={() => respond(true)}
      onCancel={() => respond(false)}
      layer={60}
    />
  )
}
