/** What is kept on the device to be read with no network. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kept, wipe } from '../src/api/kept.ts';
import { keepRecent, MOST_MESSAGES } from '../src/pwa/offline.ts';

/** As much of the browser's Cache Storage as is used. */
function cacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const key = (of: string | Request) => {
    if (typeof of === 'string') return of;
    const { pathname, search } = new URL(of.url);
    return pathname + search;
  };
  return {
    delete: async (name: string) => stores.delete(name),
    async open(name: string) {
      const held = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, held);
      return {
        match: async (of: string) => held.get(of)?.clone(),
        put: async (of: string, response: Response) => void held.set(of, response),
        delete: async (of: Request) => held.delete(key(of)),
        keys: async () => [...held.keys()].map((one) => new Request(`http://jodmai.example${one}`)),
      };
    },
  };
}

/** A mailbox of conversations of two mails each, listed eighty to a page. */
let layout: 'desk' | 'talk';
let conversations: string[];
let asked: string[];

function answer(path: string): unknown {
  if (path === '/api/settings') return { layout };
  if (path === '/api/drafts') return [{ id: 'd1' }];
  const [at = '', query = ''] = path.split('?');
  if (at === '/api/threads' || at === '/api/chats') {
    const lane = new URLSearchParams(query).get('lane');
    const from = Number(new URLSearchParams(query).get('cursor') ?? 0);
    const all = lane === 'updates' ? [] : conversations;
    const items = all.slice(from, from + 80).map((id) => ({ id }));
    return { items, next: from + 80 < all.length ? String(from + 80) : null };
  }
  const [, , kind, id] = at.split('/');
  if (kind === 'threads' || kind === 'chats') {
    return { messages: [{ id: `${id}-first` }, { id: `${id}-last` }] };
  }
  return { path };
}

const messagesAsked = () => asked.filter((path) => path.startsWith('/api/messages/'));

beforeEach(() => {
  layout = 'desk';
  conversations = Array.from({ length: 150 }, (_, i) => `t${i}`);
  asked = [];
  const local = new Map<string, string>([['jodmai.keep', 'yes']]);
  vi.stubGlobal('caches', cacheStorage());
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => local.get(name) ?? null,
    setItem: (name: string, value: string) => void local.set(name, value),
    removeItem: (name: string) => void local.delete(name),
  });
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path);
    return Response.json(answer(path));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the newest mail on the device', () => {
  it('is the newest so many messages, with their lists and conversations', async () => {
    await keepRecent();
    expect(messagesAsked()).toHaveLength(MOST_MESSAGES);
    expect(await kept('/messages/t99-first')).toBeDefined();
    expect(await kept('/messages/t100-last')).toBeUndefined();
    expect(await kept('/threads?folder=inbox&cursor=80')).toBeDefined();
    expect(await kept('/threads/t0?folder=inbox')).toBeDefined();
  });

  it('includes each draft that is listed', async () => {
    await keepRecent();
    expect(await kept('/drafts')).toEqual([{ id: 'd1' }]);
    expect(await kept('/drafts/d1')).toBeDefined();
  });

  it('asks again only for what changed, and drops what has left the list', async () => {
    await keepRecent();
    asked = [];
    conversations = ['new', ...conversations.slice(1)];
    await keepRecent();
    expect(messagesAsked()).toEqual(['/api/messages/new-first', '/api/messages/new-last']);
    expect(await kept('/messages/t0-last')).toBeUndefined();
    expect(await kept('/messages/new-last')).toBeDefined();
  });

  it('follows the layout in use', async () => {
    layout = 'talk';
    conversations = ['c1'];
    await keepRecent();
    for (const lane of ['people', 'updates', 'new']) {
      expect(await kept(`/chats?lane=${lane}`)).toBeDefined();
    }
    expect(await kept('/chats/c1/messages')).toBeDefined();
    expect(asked.some((path) => path.startsWith('/api/threads'))).toBe(false);
  });

  it('is gone once wiped', async () => {
    await keepRecent();
    await wipe();
    expect(await kept('/messages/t0-first')).toBeUndefined();
    expect(await kept('/me')).toBeUndefined();
  });
});

describe('whether anything stays', () => {
  it('keeps nothing until he says so', async () => {
    for (const said of ['no', null]) {
      if (said) localStorage.setItem('jodmai.keep', said);
      else localStorage.removeItem('jodmai.keep');
      await keepRecent();
      expect(asked).toEqual([]);
      expect(await kept('/me')).toBeUndefined();
    }
  });

  it('gives up what it kept after two weeks without the server, and not before', async () => {
    await keepRecent();
    const alone = (days: number) =>
      localStorage.setItem('jodmai.contact', String(Date.now() - days * 24 * 60 * 60_000));
    alone(13);
    expect(await kept('/me')).toEqual({ path: '/api/me' });
    alone(15);
    expect(await kept('/me')).toBeUndefined();
    alone(0);
    expect(await kept('/me')).toBeUndefined();
  });
});
