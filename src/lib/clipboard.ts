/**
 * Clipboard helper for the copy buttons on `/agent`.
 *
 * A low-performance AI app drives this page through plain clicks, so "copy"
 * must never silently do nothing. `navigator.clipboard` is unavailable on
 * http origins and inside some embedded browsers; the fallback selects the
 * text in a temporary textarea. The returned status tells the page what
 * happened so it can show the real result instead of assuming success.
 */
export type CopyResult = 'copied' | 'unavailable'

function fallbackCopy(text: string): CopyResult {
  if (typeof document === 'undefined') return 'unavailable'

  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', 'readonly')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    document.body.removeChild(area)
    return ok ? 'copied' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export async function copyText(text: string): Promise<CopyResult> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return 'copied'
    } catch {
      return fallbackCopy(text)
    }
  }

  return fallbackCopy(text)
}
