import type { ComponentType } from 'react'
import {
  IconAgents,
  IconBell,
  IconBranch,
  IconChat,
  IconChecklist,
  IconFlow,
  IconGear,
  IconHome,
  IconLayers,
  IconLearning,
  IconMemory,
  IconMenu,
  IconMessages,
  IconPlug,
  IconPulse,
  IconReport,
  IconShield,
  IconSwitch,
  IconTarget,
  IconWorker,
  type IconProps,
} from '../components/icons'

/**
 * One icon per menu path. The shell shows the icon alone in the collapsed
 * desktop sidebar and next to the label everywhere else, so every path in
 * `navigation.ts` must have an entry — an unmapped path falls back to the grid
 * icon instead of an empty slot.
 */
const MENU_ICONS: Record<string, ComponentType<IconProps>> = {
  '/home': IconHome,
  '/chat': IconChat,
  '/workspaces': IconLayers,
  '/goals': IconTarget,
  '/tasks': IconChecklist,
  '/approvals': IconShield,
  '/reports': IconReport,
  '/memory': IconMemory,
  '/agents': IconAgents,
  '/meeting-room': IconAgents,
  '/apps': IconPlug,
  '/collaboration': IconMessages,
  '/notifications': IconBell,
  '/ops': IconPulse,
  '/development': IconBranch,
  '/settings': IconGear,
  '/agent': IconWorker,
  '/planning': IconFlow,
  '/learning': IconLearning,
  '/migration': IconSwitch,
  '/notices': IconMessages,
  '/entries': IconReport,
}

export function menuIcon(path: string): ComponentType<IconProps> {
  return MENU_ICONS[path] ?? IconMenu
}
