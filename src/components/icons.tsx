/**
 * Line icons for the shell (D-063).
 *
 * One visual language: 24px grid, 1.75 stroke, round caps, `currentColor`, no
 * fills. They are decorative — the accessible name always comes from the text
 * next to them, so every icon is `aria-hidden` and never the only label of a
 * control (the bottom tabs and the collapsed sidebar both keep real text in the
 * DOM, clipped rather than removed).
 */
export interface IconProps {
  size?: number
  className?: string
}

function base(size: number, className?: string) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className,
    'aria-hidden': true,
    focusable: 'false' as const,
  }
}

export function IconHome({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 10.6 12 4l8 6.6" />
      <path d="M6.2 9.9V19a1 1 0 0 0 1 1H10v-4.4h4V20h2.8a1 1 0 0 0 1-1V9.9" />
    </svg>
  )
}

export function IconChat({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M20 12.4c0 3.4-3.6 6.1-8 6.1-1 0-2-.14-2.9-.4L4.6 20l.9-3.2A5.7 5.7 0 0 1 4 12.4C4 9 7.6 6.3 12 6.3s8 2.7 8 6.1Z" />
      <path d="M9 12h.01M12 12h.01M15 12h.01" />
    </svg>
  )
}

export function IconChecklist({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m3.8 7.2 1.9 1.9 3.1-3.4" />
      <path d="m3.8 14.6 1.9 1.9 3.1-3.4" />
      <path d="M12.4 7.4H20M12.4 14.8H20M12.4 20H17" />
    </svg>
  )
}

export function IconShield({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M12 3.6 19 6v5.5c0 4-2.9 7.2-7 8.9-4.1-1.7-7-4.9-7-8.9V6l7-2.4Z" />
      <path d="m8.9 12.1 2.1 2.1 4.1-4.3" />
    </svg>
  )
}

export function IconLayers({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m12 3.8 8 4.1-8 4.1-8-4.1 8-4.1Z" />
      <path d="m4 12.4 8 4.1 8-4.1" />
      <path d="m4 16.6 8 4.1 8-4.1" />
    </svg>
  )
}

export function IconTarget({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 8v1.4M16 12h-1.4M12 16v-1.4M8 12h1.4" />
    </svg>
  )
}

export function IconReport({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M6 3.8h8l4 4V19a1.2 1.2 0 0 1-1.2 1.2H6A1.2 1.2 0 0 1 4.8 19V5A1.2 1.2 0 0 1 6 3.8Z" />
      <path d="M13.6 3.9V8h4.1" />
      <path d="M8 12.4h7M8 16h5" />
    </svg>
  )
}

export function IconMemory({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <ellipse cx="12" cy="6.4" rx="7" ry="2.8" />
      <path d="M5 6.4v11.2c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8V6.4" />
      <path d="M5 12c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8" />
    </svg>
  )
}

export function IconAgents({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="9" cy="8.4" r="3.2" />
      <path d="M3.6 19.4c0-3 2.4-5.1 5.4-5.1s5.4 2.1 5.4 5.1" />
      <path d="M15.6 6.2h4.6a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1.3" />
      <path d="M18.6 6.2V4.4" />
    </svg>
  )
}

export function IconPlug({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M9 3.6v4M15 3.6v4" />
      <path d="M6.4 7.6h11.2v2.6a5.6 5.6 0 0 1-11.2 0V7.6Z" />
      <path d="M12 15.8v4.6" />
    </svg>
  )
}

export function IconMessages({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 6.6A1.6 1.6 0 0 1 5.6 5h8.8A1.6 1.6 0 0 1 16 6.6v5.2a1.6 1.6 0 0 1-1.6 1.6H8.4L5 16.5v-3.1H5.6A1.6 1.6 0 0 1 4 11.8V6.6Z" />
      <path d="M18.4 9.4H20v5.2a1.6 1.6 0 0 1-1.6 1.6h-.5v2.3l-3.1-2.3" />
    </svg>
  )
}

export function IconBell({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M6.4 16.4V11a5.6 5.6 0 0 1 11.2 0v5.4l1.4 1.9H5l1.4-1.9Z" />
      <path d="M10 20.2a2.2 2.2 0 0 0 4 0" />
    </svg>
  )
}

export function IconPulse({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M3.4 12.4h3.3l2.2-5.6 3.3 10.4 2.2-6.2 1.4 1.4h4.8" />
    </svg>
  )
}

export function IconBranch({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="7" cy="5.6" r="1.9" />
      <circle cx="7" cy="18.4" r="1.9" />
      <circle cx="17" cy="9.4" r="1.9" />
      <path d="M7 7.5v8.9" />
      <path d="M17 11.3c0 3-2.6 4.4-5.4 4.7" />
    </svg>
  )
}

export function IconGear({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="2.9" />
      <path d="M12 3.6v2M12 18.4v2M4.9 7.9l1.7 1M17.4 15.1l1.7 1M4.9 16.1l1.7-1M17.4 8.9l1.7-1" />
    </svg>
  )
}

export function IconWorker({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="6.4" y="6.8" width="11.2" height="10.4" rx="2.2" />
      <path d="M12 3.6v3.2M9.6 12h.01M14.4 12h.01M9.6 15h4.8" />
      <path d="M4.4 10.4h2M17.6 10.4h2M4.4 13.8h2M17.6 13.8h2" />
    </svg>
  )
}

export function IconFlow({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="3.6" y="4" width="6" height="4.4" rx="1.2" />
      <rect x="14.4" y="15.6" width="6" height="4.4" rx="1.2" />
      <path d="M6.6 8.4v5.4a2 2 0 0 0 2 2h5.8" />
      <path d="M8.8 12.6h3" />
    </svg>
  )
}

export function IconLearning({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 5.6A1.6 1.6 0 0 1 5.6 4h4.6A2.8 2.8 0 0 1 13 6.8V20a2.4 2.4 0 0 0-2.4-2.4H4V5.6Z" />
      <path d="M20 5.6A1.6 1.6 0 0 0 18.4 4h-4.6A2.8 2.8 0 0 0 11 6.8V20a2.4 2.4 0 0 1 2.4-2.4H20V5.6Z" />
    </svg>
  )
}

export function IconSwitch({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4 8.2h13.2" />
      <path d="m14.6 5.4 2.8 2.8-2.8 2.8" />
      <path d="M20 15.8H6.8" />
      <path d="m9.4 13 2.8 2.8L9.4 18.6" />
    </svg>
  )
}

export function IconMenu({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <rect x="4.2" y="4.2" width="6" height="6" rx="1.4" />
      <rect x="13.8" y="4.2" width="6" height="6" rx="1.4" />
      <rect x="4.2" y="13.8" width="6" height="6" rx="1.4" />
      <rect x="13.8" y="13.8" width="6" height="6" rx="1.4" />
    </svg>
  )
}

export function IconSearch({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <circle cx="11" cy="11" r="6.2" />
      <path d="m15.6 15.6 3.8 3.8" />
    </svg>
  )
}

export function IconClose({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="m6.4 6.4 11.2 11.2M17.6 6.4 6.4 17.6" />
    </svg>
  )
}

export function IconCollapse({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4.6 5.2v13.6" />
      <path d="m18.6 8.4-3.4 3.6 3.4 3.6" />
      <path d="M15.2 12H8.6" />
    </svg>
  )
}

export function IconExpand({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M4.6 5.2v13.6" />
      <path d="m12.6 8.4 3.4 3.6-3.4 3.6" />
      <path d="M16 12H8.6" />
    </svg>
  )
}

export function IconStar({ size = 24, className, filled = false }: IconProps & { filled?: boolean }) {
  return (
    <svg {...base(size, className)} fill={filled ? 'currentColor' : 'none'}>
      <path d="m12 3.8 2.6 5.4 5.8.7-4.3 4 1.1 5.8L12 16.9l-5.2 2.8 1.1-5.8-4.3-4 5.8-.7L12 3.8Z" />
    </svg>
  )
}

export function IconLogout({ size = 24, className }: IconProps) {
  return (
    <svg {...base(size, className)}>
      <path d="M14.5 4.2h2.3a1.5 1.5 0 0 1 1.5 1.5v12.6a1.5 1.5 0 0 1-1.5 1.5h-2.3" />
      <path d="m9.6 8.2-3.8 3.8 3.8 3.8" />
      <path d="M6.4 12h8.4" />
    </svg>
  )
}
