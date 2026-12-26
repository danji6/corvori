import { useClampedText } from '@/hooks/clamped-text'
import { cn } from '@/lib/utils'

/** Shows a two-line description with an explicit control for the full text. */
export function ExpandableDescription({
  description,
  className,
}: {
  description: string
  className?: string
}) {
  const { text, expanded, setExpanded, overflow } = useClampedText<HTMLParagraphElement>(
    description,
  )

  return (
    <>
      <p
        ref={text}
        className={cn(
          'text-muted-foreground text-sm wrap-anywhere',
          !expanded && 'line-clamp-2',
          className,
        )}
      >
        {description}
      </p>
      {(overflow || expanded) && (
        <button
          type='button'
          className='text-muted-foreground text-xs underline'
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  )
}
