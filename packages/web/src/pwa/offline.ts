/**
 * Keeps the newest mail on this device, under the addresses the pages ask for it at, so that
 * it can be read with no network. What was held and has not changed is not asked for again.
 */
import type { ChatList, ChatView, DraftListed, Settings, ThreadView } from '@jodmai/core/api';
import { chatPath, chatsPath } from '../api/chats.ts';
import { keeping, openKept, savedNow, wipe } from '../api/kept.ts';
import { messagePath, type Page, threadPath, threadsPath } from '../api/mail.ts';

export const MOST_MESSAGES = 200;
/** What the pages need besides the mail itself to show it. */
const ALWAYS = ['/setup/state', '/me', '/folders', '/addresses'];
/** Where is noted what each kept answer was asked for. */
const NOTES = '/api/kept';

export async function keepRecent(): Promise<void> {
  if (keeping() !== true) return;
  const store = await openKept();
  if (!store) return;
  const before: Record<string, string> = (await (await store.match(NOTES))?.json()) ?? {};
  const notes: Record<string, string> = {};
  const wanted = new Set([NOTES]);

  /**
   * Keeps the answer for `path` without reading it: a mail may be megabytes, and the page is
   * in use. Where `of` reads as it did last time, what is held stands.
   */
  async function keep(path: string, of?: unknown): Promise<void> {
    const key = `/api${path}`;
    wanted.add(key);
    if (of !== undefined) {
      notes[key] = JSON.stringify(of);
      if (before[key] === notes[key] && (await store?.match(key, { ignoreVary: true }))) return;
    }
    const response = await fetch(key);
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    await store?.put(key, response);
  }

  /** Keeps it and says what it was: for a list, or a conversation. */
  async function ask<T>(path: string, of?: unknown): Promise<T> {
    await keep(path, of);
    const held = await store?.match(`/api${path}`, { ignoreVary: true });
    return held?.json() as Promise<T>;
  }

  const { layout } = await ask<Settings>('/settings');
  for (const path of ALWAYS) await keep(path);
  // Each draft too, so that one listed as kept can be opened.
  for (const draft of await ask<DraftListed[]>('/drafts')) await keep(`/drafts/${draft.id}`, draft);
  let left = MOST_MESSAGES;

  /** One list page by page, each conversation of it with the whole text of its newest mail. */
  async function list(
    page: (cursor: string | null) => string,
    open: (id: string) => string,
  ): Promise<void> {
    let cursor: string | null = null;
    do {
      const listed: Page | ChatList = await ask(page(cursor));
      for (const item of listed.items) {
        if (left <= 0) return;
        const view = await ask<ThreadView | ChatView>(open(item.id), item);
        const newest = view.messages.slice(-left);
        left -= newest.length;
        for (const message of newest) await keep(messagePath(message.id), message);
      }
      cursor = listed.next;
    } while (cursor && left > 0);
  }

  if (layout === 'talk') {
    for (const lane of ['people', 'updates', 'new'] as const) {
      await list(
        (cursor) => chatsPath(lane, cursor),
        (id) => chatPath(id, null),
      );
    }
  } else {
    await list(
      (cursor) => threadsPath('inbox', cursor),
      (id) => threadPath(id, 'inbox', null),
    );
  }

  await store.put(NOTES, new Response(JSON.stringify(notes)));
  for (const request of await store.keys()) {
    const { pathname, search } = new URL(request.url);
    if (!wanted.has(pathname + search)) await store.delete(request);
  }
  // Said no while it was being kept: what was written since goes too.
  if (keeping() !== true) return wipe();
  savedNow();
}

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let again = false;

async function run(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  // With no network, or signed out meanwhile, what is held stays as it is.
  await keepRecent().catch(() => {});
  running = false;
  if (again) {
    again = false;
    keepSoon();
  }
}

/** Keeps the newest mail once things have been quiet for a moment. */
export function keepSoon(): void {
  clearTimeout(timer);
  timer = setTimeout(run, 3_000);
}
