import { RefreshCwIcon } from '@/components/ui/icons'
import { LoadingIndicator } from '@/components/ui/loading-indicator'
import { RippleButton } from '@/components/ui/ripple-button'
import { TextPreviewSession } from '@/components/ui/text-file-viewer'
import { languageFromPath } from '@/lib/chat/tool-output'
import { formatByteLength } from '@cv/core/utils/size'
import { lineLabel, VIEWER_PATH, type ViewerFile } from '@cv/core/workspace/viewer'
import { useMemo, useState, useSyncExternalStore } from 'react'

import type { FileTab } from './file-tabs'
import { usePreview } from './use-preview'

function subscribeVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}

export function FilePanel({ tab }: { tab: FileTab }) {
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden,
    () => false)
  return visible ? <VisibleFile tab={tab} /> : null
}

function VisibleFile({ tab }: { tab: FileTab }) {
  const { file, refresh, error, offline } = usePreview(tab)
  const target = lineLabel(tab.target)
  return (
    <>
      <div className='border-border flex min-w-0 items-center gap-2 border-b px-3 py-2 text-xs'>
        <span dir='rtl' title={tab.path} className='min-w-0 flex-1 truncate text-left'>
          <bdi>{tab.path}</bdi>
        </span>
        {target && <span className='text-primary shrink-0'>{target}</span>}
        {file && (
          <span className='text-muted-foreground shrink-0'>
            {formatByteLength(file.size)}
          </span>
        )}
        <RippleButton
          variant='surface'
          size='icon'
          aria-label='Refresh file'
          title='Refresh file'
          onClick={refresh}
        >
          <RefreshCwIcon />
        </RippleButton>
      </div>
      {offline && (
        <p role='status' className='px-3 py-1 text-xs'>
          Live updates unavailable. Refresh to check for changes.
        </p>
      )}
      <div className='grid min-h-0 flex-1 grid-cols-1 grid-rows-1'>
        {error
          ? <p role='alert' className='m-auto p-4 text-sm'>{error}</p>
          : file
          ? <Preview key={file.token} tab={tab} file={file} />
          : (
            <div className='m-auto'>
              <LoadingIndicator />
            </div>
          )}
      </div>
    </>
  )
}

function Preview({ tab, file }: { tab: FileTab; file: ViewerFile }) {
  const [failed, setFailed] = useState(false)
  const location = useMemo(() => ({
    target: tab.target,
    position: tab.position,
    size: file.size,
  }), [tab, file.size])
  const source = VIEWER_PATH + file.token + '/content'
  if (file.kind === 'text') {
    return (
      <TextPreviewSession
        location={location}
        source={source}
        language={languageFromPath(file.path)}
      />
    )
  }
  if (failed) {
    return (
      <p role='alert' className='m-auto p-4 text-sm'>
        This {file.kind} cannot be previewed. Check its format and size.
      </p>
    )
  }
  const props = {
    src: source,
    onError: () => setFailed(true),
    className: 'm-auto max-h-full max-w-full object-contain',
  }
  return file.kind === 'image'
    ? <img {...props} alt={file.path} />
    : <video {...props} aria-label={file.path} controls playsInline preload='metadata' />
}
