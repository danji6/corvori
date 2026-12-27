import { ContextMenu } from '@/components/ui/context-menu'
import { ExternalLinkIcon } from '@/components/ui/icons'
import { CopyLinkAction, MediaActions } from '@/components/ui/media-actions'
import { mediaLink, type MediaSource } from '@/lib/media-actions'
import { browserUrl } from '@cv/core/browser'

export type MessageTarget = {
  attachment?: HTMLElement
  anchor?: HTMLAnchorElement
  link?: string
  source?: MediaSource
  kind?: 'image' | 'video'
}

export function resolveMessageTarget(
  target: Element | null,
): MessageTarget | null {
  const attachment = target?.closest<HTMLElement>('[data-attachment-name]')
  if (attachment) {
    const { attachmentName, attachmentUrl, attachmentShareUrl, attachmentKind } =
      attachment.dataset
    const kind = attachmentKind === 'image' || attachmentKind === 'video'
      ? attachmentKind
      : undefined
    const link = mediaLink(attachmentShareUrl ?? attachmentUrl)
    const source = attachmentName && (attachmentUrl || kind)
      ? { original: attachmentUrl, filename: attachmentName, link }
      : undefined
    return { attachment, link, source, kind }
  }

  const anchor = target?.closest<HTMLAnchorElement>('a[href]:not([href=""])')
  return anchor?.href ? { anchor, link: anchor.href } : null
}

type TargetActionsProps = {
  target: MessageTarget
  onPreviewTarget?: (active: boolean, source?: unknown) => void
}

export function TargetActions({ target, onPreviewTarget }: TargetActionsProps) {
  const { link, source, kind } = target
  if (source) {
    return <MediaActions source={source} kind={kind} onPreviewChange={onPreviewTarget} />
  }
  if (!link) return null

  return (
    <>
      {target.anchor && browserUrl(target.anchor.getAttribute('href') ?? '') && (
        <ContextMenu.Item
          onPreviewChange={onPreviewTarget}
          onSelect={() => {
            window.open(link, '_blank', 'noopener,noreferrer')
          }}
        >
          <ExternalLinkIcon />
          Open externally
        </ContextMenu.Item>
      )}
      <CopyLinkAction link={link} onPreviewChange={onPreviewTarget} />
    </>
  )
}
