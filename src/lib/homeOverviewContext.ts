import { createContext, useContext } from 'react'
import type { HomeOverviewData } from './auroraApi'
import { loadHomeOverview } from './homeOverview'
import { useEnvelope, useOperator, type EnvelopeState } from './useOperator'

/**
 * The home overview, read once and shared: the shell shows its counts on the tabs
 * and the home screen shows the items (A45). Without a provider the home reads it
 * itself.
 */
export const HomeOverviewContext = createContext<EnvelopeState<HomeOverviewData> | null>(null)

export function useHomeOverviewQuery(skip = false): EnvelopeState<HomeOverviewData> {
  const operator = useOperator()
  return useEnvelope(
    operator.client,
    'home-overview',
    () => loadHomeOverview(operator.client!),
    { enabled: !skip && operator.isAdmin, pollMs: 60_000 },
  )
}

export function useHomeOverview(): EnvelopeState<HomeOverviewData> {
  const shared = useContext(HomeOverviewContext)
  const own = useHomeOverviewQuery(shared !== null)
  return shared ?? own
}
