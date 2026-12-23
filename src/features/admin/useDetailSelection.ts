import { useRef, type MouseEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'

const PARAM = 'open'

/**
 * Selection state shared by a list and its detail sheet, kept in the address
 * (`?open=<id>`).
 *
 * On a phone the sheet covers the screen, so the back gesture has to close it
 * instead of leaving the page (A45). The address does that without extra code, and
 * another screen can link straight to one item.
 *
 * The trigger element is remembered so closing returns focus to the row that was
 * actually pressed — not to the first row, and not to `<body>`.
 */
export function useDetailSelection() {
  const triggerRef = useRef<HTMLElement | null>(null)
  const pushed = useRef(false)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const selectedId = params.get(PARAM)

  const select = (id: string | null) => {
    if (id === selectedId) return
    const next = new URLSearchParams(params)
    if (id === null) next.delete(PARAM)
    else next.set(PARAM, id)
    // The first sheet is one step to go back from; swapping items is not another.
    const replace = selectedId !== null
    if (!replace) pushed.current = true
    setParams(next, { replace })
  }

  return {
    selectedId,
    triggerRef,
    openFrom: (id: string) => (event: MouseEvent<HTMLElement>) => {
      triggerRef.current = event.currentTarget
      select(id)
    },
    /** Swap the open item without moving the return focus (a link inside the sheet). */
    select,
    close: () => {
      if (pushed.current) {
        pushed.current = false
        navigate(-1)
      } else {
        select(null)
      }
    },
  }
}

/** The shape a list page passes down to the component that owns the detail. */
export type DetailSelection = ReturnType<typeof useDetailSelection>
