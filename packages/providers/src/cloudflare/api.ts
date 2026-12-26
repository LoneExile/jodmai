/** The Cloudflare API, as far as setup calls it. The token is the caller's and is kept nowhere. */

const API = 'https://api.cloudflare.com/client/v4';
const TIMEOUT_MS = 30_000;
const PER_PAGE = 50;

export class CloudflareError extends Error {
  override name = 'CloudflareError';
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Said<T> = {
  success: boolean;
  result: T;
  errors?: { message: string }[];
  result_info?: { total_pages?: number; cursor?: string };
};

export type Api = ReturnType<typeof cloudflareApi>;

export function cloudflareApi(
  token: string,
  { apiUrl = API, fetch: call = fetch }: { apiUrl?: string; fetch?: typeof fetch } = {},
) {
  async function request<T>(method: string, path: string, body?: object): Promise<Said<T>> {
    const form = body instanceof FormData;
    const response = await call(`${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body && !form && { 'content-type': 'application/json' }),
      },
      ...(body && { body: form ? body : JSON.stringify(body) }),
      // The token goes where it was meant to and nowhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const said = (await response.json().catch(() => null)) as Said<T> | null;
    if (response.ok && said?.success) return said;
    const reasons = said?.errors?.map((error) => error.message).join('; ');
    throw new CloudflareError(response.status, reasons || `it answered ${response.status}`);
  }

  return {
    /** A look that changes nothing. */
    async read<T>(path: string): Promise<T> {
      return (await request<T>('GET', path)).result;
    },
    /** Null for what is not there. */
    async find<T>(path: string): Promise<T | null> {
      try {
        return (await request<T>('GET', path)).result;
      } catch (error) {
        if (error instanceof CloudflareError && error.status === 404) return null;
        throw error;
      }
    },
    async list<T>(path: string): Promise<T[]> {
      const all: T[] = [];
      for (let page = 1; ; page++) {
        const joined = `${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`;
        const said = await request<T[]>('GET', joined);
        all.push(...said.result);
        if (page >= (said.result_info?.total_pages ?? 1)) return all;
      }
    },
    /** A list given in pieces, each naming the next by a cursor: R2's buckets. */
    async walk<R, T>(path: string, items: (result: R) => T[]): Promise<T[]> {
      const all: T[] = [];
      for (let cursor = ''; ; ) {
        const next = cursor && `&cursor=${encodeURIComponent(cursor)}`;
        const said = await request<R>('GET', `${path}?per_page=1000${next}`);
        all.push(...items(said.result));
        const after = said.result_info?.cursor;
        if (!after || after === cursor) return all;
        cursor = after;
      }
    },
    async send<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object): Promise<T> {
      return (await request<T>(method, path, body)).result;
    },
  };
}
