import { useEffect, useState } from 'react'

export type Breakpoint = 'sm' | 'md' | 'lg' | 'xl' | '2xl'

const breakpoints: Record<Breakpoint, number> = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  '2xl': 1536,
}

// Checked lazily
const hasWindow = () => typeof window !== 'undefined'

export function useBreakpoint(bp: Breakpoint) {
  return useMediaQuery(`(max-width: ${breakpoints[bp] - 1}px)`)
}

/** Keep precision navigation off touch and hybrid devices. */
export function useNavigationRails() {
  return useMediaQuery(
    '(hover: hover) and (pointer: fine) and (not (any-pointer: coarse))',
  )
}

function useMediaQuery(query: string) {
  const [match, setMatch] = useState(
    () => hasWindow() && window.matchMedia(query).matches,
  )

  useEffect(() => {
    if (!hasWindow()) return

    const m = window.matchMedia(query)

    function handleChange() {
      setMatch(m.matches)
    }

    handleChange()

    m.addEventListener('change', handleChange)

    return () => {
      m.removeEventListener('change', handleChange)
    }
  }, [query])

  return match
}
