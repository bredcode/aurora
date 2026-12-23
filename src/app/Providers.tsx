import type { ReactNode } from 'react'
import { HomeOverviewContext, useHomeOverviewQuery } from '../lib/homeOverviewContext'
import { OperatorContext } from '../lib/operatorContext'
import { useOperatorState } from '../lib/useOperator'

/** App-wide answers: who is signed in, and what waits for them (A45). */
export function Providers({ children }: { children: ReactNode }) {
  const operator = useOperatorState()
  return (
    <OperatorContext.Provider value={operator}>
      <HomeOverviewProvider>{children}</HomeOverviewProvider>
    </OperatorContext.Provider>
  )
}

function HomeOverviewProvider({ children }: { children: ReactNode }) {
  const overview = useHomeOverviewQuery()
  return <HomeOverviewContext.Provider value={overview}>{children}</HomeOverviewContext.Provider>
}
