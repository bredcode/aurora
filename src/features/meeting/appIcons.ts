import type { BindingSummary } from '../../lib/auroraApi'

export const appLabels = {
  pickle: '피클', keyring: '키링', vooy: '부이', muse: '뮤즈', cue: '큐',
} as const
export type RoomApp = keyof typeof appLabels

const aliases = new Map<string, RoomApp>()
for (const key of Object.keys(appLabels) as RoomApp[]) {
  aliases.set(key, key)
  aliases.set(appLabels[key], key)
}

type SeatBinding = Pick<BindingSummary, 'agentId' | 'appName' | 'userDisabled' | 'lifecycle'>

// v1_list_bindings orders active registrations first. Keep that order, and
// collapse accounts for the same app without guessing from a person's name.
export function appsByAgent(bindings: readonly SeatBinding[]) {
  const byAgent = new Map<string, RoomApp[]>()
  for (const { agentId, appName, userDisabled, lifecycle } of bindings) {
    if (!agentId || !appName || userDisabled || lifecycle === 'disabled' || lifecycle === 'eos') continue
    const tokens = appName.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const app = tokens.map(token => aliases.get(token)).find(value => value !== undefined)
    if (!app) continue
    const apps = byAgent.get(agentId) ?? []
    if (!apps.includes(app)) apps.push(app)
    byAgent.set(agentId, apps)
  }
  return byAgent
}
