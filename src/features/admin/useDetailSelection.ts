import { useRef, useState, type MouseEvent } from 'react'

/**
 * Selection state shared by a compact list and its detail sheet.
 *
 * The trigger element is remembered so closing returns focus to the row that was
 * actually pressed — not to the first row, and not to `<body>`.
 */
export function useDetailSelection() {
  const triggerRef = useRef<HTMLElement | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const openFrom = (id: string) => (event: MouseEvent<HTMLElement>) => {
    triggerRef.current = event.currentTarget
    setSelectedId(id)
  }

  return {
    selectedId,
    triggerRef,
    openFrom,
    /** Swap the open item without moving the return focus (a link inside the sheet). */
    select: setSelectedId,
    close: () => setSelectedId(null),
  }
}

/** The shape a list page passes down to the component that owns the detail. */
export type DetailSelection = ReturnType<typeof useDetailSelection>
