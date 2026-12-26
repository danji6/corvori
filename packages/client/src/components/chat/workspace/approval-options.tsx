import { BookmarkIcon, CheckIcon, ChevronDownIcon, MessageSquareIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import type { ApprovalMenuOption } from '@/hooks/chat/tool-approval'
import { APPROVAL_ACTION_LABELS, APPROVAL_GRANT_DESCRIPTIONS } from '@cv/core/approval-presentation'
import { type KeyboardEvent, useRef } from 'react'

import { RequiredPermission } from './required-permission'

type ApprovalOptionsProps = {
  options: ApprovalMenuOption[]
  requiredPaths: string[]
  onSelect: (option?: ApprovalMenuOption) => void
  onHighlight: () => void
  canHighlightOnPointer: () => boolean
}

export function ApprovalOptions(
  {
    options,
    requiredPaths,
    onSelect,
    onHighlight,
    canHighlightOnPointer,
  }: ApprovalOptionsProps,
) {
  return (
    <Popover>
      <Popover.Trigger
        aria-label='More approval options'
        onFocus={onHighlight}
        onKeyDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => {
          if (event.pointerType !== 'touch' && canHighlightOnPointer()) onHighlight()
        }}
        render={
          <RippleButton
            variant='plain'
            size={null}
            className='h-10 rounded-lg rounded-l-none px-3'
          />
        }
      >
        <span className='hidden @3xs/approval-actions:inline'>More</span>
        <ChevronDownIcon className='size-3.5' aria-hidden='true' />
      </Popover.Trigger>
      <PermissionChoices
        paths={requiredPaths}
        options={options}
        onSelect={onSelect}
      />
    </Popover>
  )
}

function handlePermissionKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === 'Escape' || event.key === 'Tab') return

  // Keep the approval action list from handling keys inside the popup.
  event.stopPropagation()
  if (!(event.target instanceof HTMLButtonElement)) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  if (
    event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
    || event.shiftKey
  ) return

  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled, [aria-disabled="true"])',
    ),
  )
  if (!buttons.length) return

  event.preventDefault()
  const index = buttons.findIndex(button => button === event.target)
  const direction = event.key === 'ArrowDown' ? 1 : -1
  const next = index < 0
    ? (direction === 1 ? 0 : buttons.length - 1)
    : (index + direction + buttons.length) % buttons.length
  buttons[next]?.focus()
}

type PermissionChoicesProps = {
  paths: string[]
  options: ApprovalMenuOption[]
  onSelect: (option?: ApprovalMenuOption) => void
}

function PermissionChoices({
  paths,
  options,
  onSelect,
}: PermissionChoicesProps) {
  const allowOnce = useRef<HTMLButtonElement>(null)

  return (
    <Popover.Content
      initialFocus={allowOnce}
      align='end'
      sideOffset={8}
      className='max-h-(--available-height) w-88 gap-3 overflow-y-auto rounded-xl p-3'
      onKeyDown={handlePermissionKeyDown}
    >
      <Popover.Title className='px-1 pt-0.5 text-sm font-semibold'>
        Permissions
      </Popover.Title>
      <div className='grid min-h-0 gap-2 overflow-y-auto p-0.5'>
        {paths.map(path => <RequiredPermission key={path} value={path} kind='paths' />)}
        <GrantDetails paths={paths} options={options} />
      </div>
      <div className='border-border grid shrink-0 gap-0.5 border-t pt-2'>
        <PermissionAction ref={allowOnce} onSelect={() => onSelect()} />
        {options.map(option => (
          <PermissionAction
            key={option.label}
            option={option}
            onSelect={() => onSelect(option)}
          />
        ))}
      </div>
    </Popover.Content>
  )
}

type PermissionActionProps = {
  ref?: React.RefObject<HTMLButtonElement | null>
  option?: ApprovalMenuOption
  onSelect: () => void
}

function PermissionAction({ ref, option, onSelect }: PermissionActionProps) {
  const Icon = !option
    ? CheckIcon
    : option.memory.rememberAgent
    ? BookmarkIcon
    : MessageSquareIcon
  return (
    <Popover.Close
      ref={ref}
      onClick={onSelect}
      render={
        <RippleButton
          variant={option ? 'stealth' : 'surface'}
          size={null}
          className='min-h-10 justify-start rounded-lg px-2.5 text-left'
        />
      }
    >
      <Icon className='text-muted-foreground size-4' />
      {option?.label ?? APPROVAL_ACTION_LABELS.once}
    </Popover.Close>
  )
}

function GrantDetails(
  { paths, options }: Pick<PermissionChoicesProps, 'paths' | 'options'>,
) {
  const first = options[0]?.details
  if (!first) return null
  const sharedValues = options.every(({ details }) =>
    details.kind === first.kind
    && details.values.length === first.values.length
    && first.values.every((value, i) => value === details.values[i])
  )
  const groups = sharedValues
    ? [{ label: '', details: first }]
    : options

  return groups.map(({ label, details }) => (
    <GrantGroup
      key={label}
      label={label}
      details={details}
      paths={paths}
    />
  ))
}

type GrantGroupProps = {
  label: string
  details: ApprovalMenuOption['details']
  paths: string[]
}

function GrantGroup({ label, details, paths }: GrantGroupProps) {
  const values = details.values.filter(value => !paths.includes(value))
  if (!values.length) {
    return paths.length ? null : (
      <p className='text-muted-foreground px-2.5 py-1 text-xs'>
        {APPROVAL_GRANT_DESCRIPTIONS[details.kind]}
      </p>
    )
  }

  return (
    <div className='grid gap-1'>
      {label && (
        <h3 className='text-muted-foreground px-2.5 text-xs font-medium'>{label}</h3>
      )}
      {values.map(value => (
        <RequiredPermission key={value} value={value} kind={details.kind} />
      ))}
    </div>
  )
}
