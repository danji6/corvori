import { SettingsAlert } from '@/components/ui'
import type { ToolkitFeedback as Feedback } from '@/lib/chat/toolkits'
import { extractErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'

type Props = { feedback?: Feedback; className?: string }

/** Displays command feedback next to the control that initiated it. */
export function ToolkitFeedback({ feedback, className }: Props) {
  if (!feedback) return null

  if (feedback.error) {
    return (
      <SettingsAlert inline role='alert' className={cn('w-full', className)}>
        {extractErrorMessage(feedback.message)}
      </SettingsAlert>
    )
  }

  return (
    <p
      role='status'
      className={cn(
        'text-muted-foreground w-full text-xs wrap-break-word',
        className,
      )}
    >
      {feedback.message}
    </p>
  )
}
