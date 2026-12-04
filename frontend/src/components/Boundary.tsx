/**
 * Keeps one broken view from blanking the whole app: the error shows in place of
 * that view, with a retry, and every other screen keeps working.
 */
import { Component, type ReactNode } from 'react'

export class Boundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error(`[${this.props.name}]`, error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="mx-auto mt-10 max-w-[520px] rounded-2xl bg-panel p-6 text-center ring-1 ring-line">
        <div className="text-[15px] font-[560]">{this.props.name} hit a problem</div>
        <p className="mt-1 text-[13px] text-ink-2">{this.state.error.message}</p>
        <p className="mt-1 text-[12px] text-ink-3">
          If you just updated Resolute, restart the server (<code>./run.sh</code>) so the API matches this page.
        </p>
        <button
          onClick={() => this.setState({ error: null })}
          className="mt-4 h-9 rounded-full bg-ink px-4 text-[13px] font-[500] text-white"
        >
          Try again
        </button>
      </div>
    )
  }
}
