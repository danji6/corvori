import { BookOpenIcon } from '@/components/ui/icons'
import type { SkillLinkPart } from '@/lib/chat/parts'

export type SkillLinkBlockProps = {
  part: SkillLinkPart
}

export function SkillLinkBlock({ part }: SkillLinkBlockProps) {
  const details = [
    part.path,
    part.origin ? `(${part.origin})` : undefined,
    part.skippedReason ? `— skipped: ${part.skippedReason}` : undefined,
  ].filter(Boolean).join(' ')

  return (
    <span
      data-slot='skill-link-block'
      className='bg-m3-surface-container text-muted-foreground inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 align-middle font-mono text-xs'
      title={details}
    >
      <BookOpenIcon className='size-3.5 shrink-0' />
      <span className='truncate'>${part.name}</span>
      {part.skippedReason && (
        <span className='text-muted-foreground/70 shrink-0 font-sans'>
          (skipped)
        </span>
      )}
    </span>
  )
}
