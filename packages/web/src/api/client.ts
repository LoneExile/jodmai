/** Requests to our own server, the only one the page talks to. */
import { contacted, kept, leaveBehind, setReachable } from './kept.ts';

export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  /** What the answer held beside the words, such as the draft as it now stands. */
  readonly body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    setReachable(false);
    // What only reads is answered by what was kept.
    const held = init?.method ? undefined : await kept(path);
    if (held !== undefined) return held as T;
    throw error;
  }
  setReachable(true);
  // The app's own answers alone: a proxy that says the server is down is no contact with it.
  if (response.ok || response.status === 401) contacted();
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      ended?: boolean;
    } | null;
    // Signed out, here or from elsewhere: his mail does not stay behind. A device that could
    // not be emptied or cannot say so tries again at the next answer.
    if (response.status === 401) await leaveBehind(body?.ended === true).catch(() => {});
    const words = body?.error ?? `the server answered ${response.status}`;
    throw new ApiError(response.status, words, { ...body });
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const get = <T>(path: string, init?: Pick<RequestInit, 'signal'>) => request<T>(path, init);
const sending =
  (method: string) =>
  <T = void>(path: string, body: unknown = {}) =>
    request<T>(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

export const post = sending('POST');
export const put = sending('PUT');
export const patch = sending('PATCH');
export const del = sending('DELETE');
