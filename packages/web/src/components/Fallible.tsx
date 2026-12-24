/** What throws while it is drawn is replaced, so the rest of the app stays on the screen. */
import { Component, type ReactNode } from 'react';

export class Fallible extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
