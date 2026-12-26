import { ChevronDownIcon, FolderIcon, GlobeIcon, LockKeyholeIcon, TerminalIcon, WrenchIcon } from '@/components/ui/icons'
import { RippleButton } from '@/components/ui/ripple-button'
import { useClampedText } from '@/hooks/clamped-text'
import { cn } from '@/lib/utils'
import { APPROVAL_GRANT_DESCRIPTIONS, type ApprovalGrantDetails } from '@cv/core/approval-presentation'

const permissionIcons = {
  command: TerminalIcon,
  path: FolderIcon,
  site: GlobeIcon,
  details: WrenchIcon,
}

const permissionFormats: Record<
  ApprovalGrantDetails['kind'],
  keyof typeof permissionIcons
> = {
  paths: 'path',
  shell: 'command',
  browser: 'site',
  mcpRequest: 'details',
  mcpTool: 'details',
  tool: 'details',
}

type RequiredPermissionProps = {
  value: string
  kind: ApprovalGrantDetails['kind']
}

export function RequiredPermission({ value, kind }: RequiredPermissionProps) {
  const format = permissionFormats[kind]
  const Icon = permissionIcons[format]

  return (
    <div className='border-m3-primary/40 bg-m3-primary/10 min-w-0 space-y-1.5 rounded-lg border px-2.5 py-2'>
      <div className='text-muted-foreground flex items-center gap-2 text-xs'>
        <Icon className='size-4 shrink-0' />
        <span className='wrap-anywhere'>{APPROVAL_GRANT_DESCRIPTIONS[kind]}</span>
        <span className='text-m3-primary ml-auto flex shrink-0 items-center gap-1'>
          <LockKeyholeIcon className='size-3.5' />
          Required
        </span>
      </div>
      <PermissionValue value={value} kind={format} />
    </div>
  )
}

type PermissionValueProps = {
  value: string
  kind: keyof typeof permissionIcons
}

function PermissionValue({ value, kind }: PermissionValueProps) {
  const { text, expanded, setExpanded, overflow } = useClampedText<HTMLElement>(value)
  const previewPath = kind === 'path' && overflow && !expanded

  return (
    <div className='relative'>
      <code
        ref={text}
        tabIndex={expanded ? 0 : undefined}
        className={cn(
          'font-mono wrap-anywhere whitespace-pre-wrap',
          expanded ? 'block max-h-40 overflow-y-auto' : 'line-clamp-2',
          previewPath && 'invisible absolute inset-x-0',
        )}
      >
        {value}
      </code>
      {previewPath && <PathPreview path={value} />}
      {overflow && (
        <RippleButton
          variant='stealth'
          size={null}
          className='text-m3-primary mt-1 -ml-1 h-6 gap-1 px-1 text-xs'
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : `Show full ${kind}`}
          <ChevronDownIcon className={cn('size-3.5', expanded && 'rotate-180')} />
        </RippleButton>
      )}
    </div>
  )
}

function PathPreview({ path }: { path: string }) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const split = Math.max(separator, Math.floor(path.length / 2))

  return (
    <code className='flex font-mono whitespace-pre'>
      <span className='overflow-hidden'>{path.slice(0, split)}</span>
      <span aria-hidden>…</span>
      <span className='flex max-w-3/4 shrink-0 justify-end overflow-hidden'>
        {path.slice(split)}
      </span>
    </code>
  )
}
