import { FilePickerDialog } from '@/components/file-picker/file-picker-dialog'
import { RippleButton } from '@/components/ui'
import { FileTextIcon, MessagesSquareIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import type { WorkspaceFileIndex } from '@/hooks/chat/workspace'
import type { ViewerInput } from '@cv/core/browser'
import type { FileTarget } from '@cv/core/workspace/viewer'
import { useState } from 'react'
import { useOpenFile } from './files/file-tabs'

import { AddressBar } from './browser/browser-panel'
import { useOptionalSideChats } from './side-chats/side-chat-context'
import { SideChatList } from './side-chats/side-chat-list'

type RightSidebarNewTabProps = {
  canStartSideChat: boolean
  browserControl: boolean
  sendBrowser?: (input: ViewerInput) => void
  fileIndex?: WorkspaceFileIndex
  onOpenFile?: (target: FileTarget) => void
}

export function RightSidebarNewTab({
  canStartSideChat,
  browserControl,
  sendBrowser,
  fileIndex,
  onOpenFile,
}: RightSidebarNewTabProps) {
  const [picking, setPicking] = useState(false)
  const openFile = useOpenFile()
  const sideChatCtx = useOptionalSideChats()
  const sideChats = sideChatCtx?.sideChats ?? []
  const isCreating = sideChatCtx?.isCreating ?? false
  const startSideChat = sideChatCtx?.startSideChat

  const canBrowse = Boolean(browserControl && sendBrowser)
  const showAddressBar = canBrowse || Boolean(onOpenFile && fileIndex?.enabled)

  return (
    <OverlayScrollArea
      className='flex-1'
      contentClassName='mx-auto flex min-h-full w-full max-w-xl flex-col justify-center gap-6 px-5 py-8'
    >
      {showAddressBar && (
        <AddressBar
          active
          send={canBrowse ? sendBrowser : undefined}
          fileIndex={fileIndex}
          onOpenFile={onOpenFile}
        />
      )}

      <section aria-label='Open'>
        <div className='grid grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3'>
          {canStartSideChat && startSideChat && (
            <RippleButton
              type='button'
              variant='input'
              disabled={isCreating}
              onClick={() => void startSideChat()}
              className='h-auto min-w-0 flex-col items-start justify-start gap-2 rounded-2xl p-4 text-left whitespace-normal'
            >
              <MessagesSquareIcon className='text-primary mb-1 size-5' />
              <span className='font-medium wrap-anywhere'>
                {isCreating ? 'Opening side chat…' : 'Side chat'}
              </span>
              <span className='text-muted-foreground text-xs font-normal wrap-anywhere'>
                Branch into a parallel chat
              </span>
            </RippleButton>
          )}
          {openFile && (
            <>
              <FilePickerDialog
                mode='file'
                title='Open file'
                confirmLabel='Open'
                readOnly
                open={picking}
                onOpenChange={setPicking}
                onSelect={path => openFile('picker', { path })}
              />
              <RippleButton
                type='button'
                variant='input'
                onClick={() => setPicking(true)}
                className='h-auto min-w-0 flex-col items-start justify-start gap-2 rounded-2xl p-4 text-left whitespace-normal'
              >
                <FileTextIcon className='text-primary mb-1 size-5' />
                <span className='font-medium wrap-anywhere'>File</span>
                <span className='text-muted-foreground text-xs font-normal wrap-anywhere'>
                  View or edit a file
                </span>
              </RippleButton>
            </>
          )}
        </div>
      </section>

      {canStartSideChat && sideChats.length > 0 && (
        <section aria-label='Side chats' className='flex flex-col gap-2'>
          <h3 className='text-muted-foreground px-1 text-xs font-medium'>
            Side chats
          </h3>
          <SideChatList items={sideChats} />
        </section>
      )}
    </OverlayScrollArea>
  )
}
