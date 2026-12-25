/**
 * Moves within the app; whoever shows a page listens for `popstate`. `replace` leaves no step
 * to go back to; `at` names a mail the page shows should scroll to.
 */
export function navigate(path: string, { replace = false, at = '' } = {}): void {
  window.history[replace ? 'replaceState' : 'pushState'](at ? { at } : null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
