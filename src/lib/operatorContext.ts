import { createContext } from 'react'
import type { OperatorState } from './useOperator'

/**
 * The identity resolved once for the whole app (A45).
 *
 * Every page used to run its own `getSession` + `v1_whoami`, so each screen change
 * showed "로그인이 필요합니다" or a loading line before the real content. `App` puts
 * one answer here; a page mounted without a provider (tests, isolated renders)
 * still resolves its own.
 */
export const OperatorContext = createContext<OperatorState | null>(null)
