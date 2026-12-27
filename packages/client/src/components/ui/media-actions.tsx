import { copyImage, copyLink, downloadMedia, type MediaSource, saveMediaAs } from '@/lib/media-actions'

import { ContextMenu } from './context-menu'
import { CopyIcon, DownloadIcon, LinkIcon, SaveIcon } from './icons'

type ActionProps = {
  onPreviewChange?: (active: boolean, source?: unknown) => void
}

export function CopyLinkAction(
  { link, onPreviewChange }: ActionProps & { link: string },
) {
  return (
    <ContextMenu.Item
      onPreviewChange={onPreviewChange}
      onSelect={() => void copyLink(link)}
    >
      <LinkIcon />
      Copy Link
    </ContextMenu.Item>
  )
}

type MediaActionsProps = ActionProps & {
  source: MediaSource
  kind?: 'image' | 'video'
}

export function MediaActions(
  { source, kind, onPreviewChange }: MediaActionsProps,
) {
  const { original, link } = source
  return (
    <>
      {kind === 'image' && (
        <ContextMenu.Item
          disabled={!original}
          onPreviewChange={onPreviewChange}
          onSelect={() => original && void copyImage(original)}
        >
          <CopyIcon />
          Copy image
        </ContextMenu.Item>
      )}
      <ContextMenu.Item
        disabled={!original}
        onPreviewChange={onPreviewChange}
        onSelect={() => void downloadMedia(source)}
      >
        <DownloadIcon />
        Download
      </ContextMenu.Item>
      <ContextMenu.Item
        disabled={!original}
        onPreviewChange={onPreviewChange}
        onSelect={() => void saveMediaAs(source)}
      >
        <SaveIcon />
        Save as…
      </ContextMenu.Item>
      {link && <CopyLinkAction link={link} onPreviewChange={onPreviewChange} />}
    </>
  )
}
