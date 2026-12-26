import { useLayoutEffect, useRef, useState } from 'react'

/** Measures overflow while collapsed so the toggle stays available when expanded. */
export function useClampedText<T extends HTMLElement>(value: string) {
  const text = useRef<T>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    const element = text.current
    if (!element || expanded) return
    const measure = () => {
      setOverflow(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [value, expanded])

  return { text, expanded, setExpanded, overflow }
}
