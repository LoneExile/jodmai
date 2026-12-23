import { ApiError } from './client.ts';

/** What to tell a person about a failed request or a passkey prompt that ended. */
export function explain(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Too many attempts. Try again in 15 minutes.';
    if (error.status === 403) return 'That was not accepted.';
    return 'The server could not do that. Try again.';
  }
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'The passkey prompt was closed or timed out.';
  }
  if (name === 'InvalidStateError') return 'This device already has a passkey for this server.';
  if (error instanceof TypeError) return 'The server cannot be reached.';
  return 'Your browser could not use a passkey here.';
}
