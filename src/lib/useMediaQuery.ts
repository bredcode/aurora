import { useEffect, useState } from 'react'

/**
 * Reads a CSS media query into React state so the shell can render a phone menu
 * and a desktop sidebar as two different pieces of markup instead of one that
 * pretends to be both (D-063).
 *
 * A viewport has no server-rendered size here: this is a static SPA, so the
 * first paint already knows the window. When `matchMedia` is absent (older
 * browsers, jsdom in unit tests) the hook reports `fallback` and never throws —
 * the desktop shell is the safe default because it needs no overlay to be usable.
 */
export function useMediaQuery(query: string, fallback = false): boolean {
  const [matches, setMatches] = useState(() => readMatch(query, fallback))

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const list = window.matchMedia(query)
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches)
    setMatches(list.matches)
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    }
    // Safari < 14 only has the deprecated pair.
    list.addListener(onChange)
    return () => list.removeListener(onChange)
  }, [query])

  return matches
}

function readMatch(query: string, fallback: boolean): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return fallback
  return window.matchMedia(query).matches
}
