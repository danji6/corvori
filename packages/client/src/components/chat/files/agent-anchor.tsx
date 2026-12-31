import { DefaultAnchor } from '@/components/markdown/variants'
import { QuickTooltip } from '@/components/ui/quick-tooltip'
import { useActiveSession } from '@/hooks/chat/session'
import { type FileTarget, lineLabel, parseFileTarget } from '@cv/core/workspace/viewer'
import type { ComponentProps } from 'react'
import { visit } from 'unist-util-visit'

import { useOpenFile } from './file-tabs'

/** Preserve Windows drive paths through Markdown's protocol sanitizer. */
export function remarkDriveLinks() {
  return (tree: Parameters<typeof visit>[0]) => {
    visit(tree, node => {
      if (node.type !== 'link') return
      if (!('url' in node) || typeof node.url !== 'string') return
      if (/^[A-Za-z]:[\\/]/.test(node.url)) {
        node.url = '/' + node.url.replaceAll('\\', '/')
      }
    })
  }
}

type AnchorProps = ComponentProps<'a'>

export function AgentAnchor(props: AnchorProps) {
  const href = props.href ?? ''
  const target = parseFileTarget(href.replace(/^\/(?=[a-z]:\/)/i, ''))
  if (!target) return <DefaultAnchor {...props} />
  return <FileReference anchor={props} target={target} />
}

function withinSource(path: string, root: string) {
  const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/'
  return /^[a-z]:/i.test(prefix)
    ? path.toLowerCase().startsWith(prefix.toLowerCase())
    : path.startsWith(prefix)
}

function FileReference({ anchor, target }: { anchor: AnchorProps; target: FileTarget }) {
  const open = useOpenFile()
  const workspace = useActiveSession()?.workspace
  const path = target.path
  const local = workspace && (withinSource(path, workspace.path)
    || workspace.sources?.some(source => withinSource(path, source.path)))
  if (!local && !target.start) return <DefaultAnchor {...anchor} />
  const label = lineLabel(target)
  return (
    <QuickTooltip text={path}>
      <button
        type='button'
        role='link'
        disabled={!open}
        onClick={() => open?.('link', target)}
        className='text-primary inline cursor-pointer text-left underline decoration-current/40 underline-offset-2 hover:decoration-current disabled:cursor-default disabled:opacity-70'
      >
        {anchor.children}
        {label && <span className='text-muted-foreground text-[0.9em]'> ({label})</span>}
      </button>
    </QuickTooltip>
  )
}
