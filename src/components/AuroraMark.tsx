import { useId } from 'react'

interface AuroraMarkProps {
  size?: number
  /** Decorative by default; pass a title to expose it as an image. */
  title?: string
}

/**
 * The AURORA wave mark. Gradient ids are per-instance (useId) so multiple
 * marks on one page never fight over <defs>.
 */
export function AuroraMark({ size = 40, title }: AuroraMarkProps) {
  const uid = useId().replace(/:/g, '')
  const auraId = `aura-${uid}`
  const veilId = `veil-${uid}`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <defs>
        <linearGradient id={auraId} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#8A5CFF" />
          <stop offset="0.45" stopColor="#4DA8FF" />
          <stop offset="1" stopColor="#2EE6C8" />
        </linearGradient>
        <linearGradient id={veilId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFB3E8" stopOpacity="0.9" />
          <stop offset="1" stopColor="#8A5CFF" stopOpacity="0.15" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="#0F1230" />
      <path
        d="M12 42c7-1 10-16 19-16 8 0 8 13 21 9"
        fill="none"
        stroke={`url(#${auraId})`}
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M13 47c9-2 12-12 20-12 9 0 10 8 18 6"
        fill="none"
        stroke={`url(#${veilId})`}
        strokeWidth="3"
        strokeLinecap="round"
        opacity="0.7"
      />
    </svg>
  )
}
