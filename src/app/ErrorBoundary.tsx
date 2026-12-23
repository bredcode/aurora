import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** Changing it (the route path) clears the error: another screen may be fine. */
  resetKey: string
  children: ReactNode
}

/**
 * One broken screen must not blank the whole app (A45). The tabs and the menu stay
 * usable, and a chunk that a new deployment removed is fixed by the reload this
 * offers.
 */
export class ErrorBoundary extends Component<Props, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: { error: Error | null; key: string }) {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('screen failed', error.message, info.componentStack?.split('\n')[1]?.trim())
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <section className="card" role="alert" aria-labelledby="screen-error-title">
        <h1 id="screen-error-title" className="page-title">
          화면을 표시하지 못했습니다
        </h1>
        <p className="card-text">
          새로고침하면 대부분 다시 열립니다. 계속 같은 화면이 나오면 아래 메뉴로 다른 화면은 쓸 수 있습니다.
        </p>
        <div className="btn-row">
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
            새로고침
          </button>
        </div>
      </section>
    )
  }
}
