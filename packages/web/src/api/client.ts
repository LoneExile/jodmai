/** Requests to our own server, the only one the page talks to. */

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
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    const words = body?.error ?? `the server answered ${response.status}`;
    throw new ApiError(response.status, words, { ...body });
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const get = <T>(path: string) => request<T>(path);
const sending =
  (method: string) =>
  <T = void>(path: string, body: unknown = {}) =>
    request<T>(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

export const post = sending('POST');
export const patch = sending('PATCH');
export const del = sending('DELETE');
