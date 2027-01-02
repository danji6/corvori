import { mergeProps } from '@base-ui/react/merge-props'
import type { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip'

import { RippleButton, type RippleButtonProps } from './ripple-button'
import { Tooltip } from './tooltip'

export type TooltipButtonProps =
  & RippleButtonProps
  & Pick<TooltipPrimitive.Trigger.Props, 'onMouseEnter' | 'onMouseLeave' | 'render'>
  & {
    tooltip?: string
    tooltipSide?: 'top' | 'bottom' | 'left' | 'right' | 'inline-end' | 'inline-start'
    onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
  }

export function TooltipButton(props: TooltipButtonProps) {
  const {
    tooltip,
    tooltipSide,
    children,
    onMouseEnter,
    onMouseLeave,
    onClick,
    render,
    ...rest
  } = props

  const button = (
    <RippleButton size='icon' aria-label={tooltip} {...rest} onClick={onClick}>
      {children}
    </RippleButton>
  )

  return (
    <Tooltip.Provider delay={200}>
      <Tooltip longPress>
        <Tooltip.Trigger
          {...mergeProps(
            { onMouseEnter, onMouseLeave, render },
            { render: button },
          )}
        />
        <Tooltip.Content side={tooltipSide}>
          <p>{tooltip}</p>
        </Tooltip.Content>
      </Tooltip>
    </Tooltip.Provider>
  )
}
