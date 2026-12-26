/**
 * Which of the two layouts shows the mail. The account keeps the choice; an address of the
 * other layout, such as a notification's, is read as the same place in this one.
 */

import type { Settings } from '@jodmai/core/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, use, useEffect, useRef, useState } from 'react';
import { placeInDesk, placeInTalk } from './api/chats.ts';
import { explain } from './api/errors.ts';
import { isReachable, subscribe } from './api/kept.ts';
import { fetchSettings, saveLayout } from './api/settings.ts';
import { navigate } from './navigate.ts';
import { useKeys } from './views/desk/keys.ts';
import { readRoute } from './views/desk/route.ts';
import { isLane, readTalkRoute } from './views/talk/route.ts';

export type Layout = Settings['layout'];
type Place = { path: string; at?: string };

const layoutOf = (path: string): Layout => (path.split('/')[1] === 'talk' ? 'talk' : 'desk');
/** Settings and setup belong to neither layout. */
const neither = (path: string) => path.startsWith('/settings') || path === '/setup';

/** Where what a Desk address shows stands in Talk. */
async function inTalk(path: string): Promise<Place> {
  const { folder, thread } = readRoute(path);
  if (folder === 'drafts') return { path: '/talk/drafts' };
  // Talk has these two folders as well, and its conversations leave their mail out.
  if (folder === 'junk' || folder === 'trash') {
    return { path: thread ? `/talk/${folder}/${thread}` : `/talk/${folder}` };
  }
  const found = thread ? await placeInTalk(thread).catch(() => null) : null;
  if (found) return { path: `/talk/${found.lane}/${found.chatId}`, at: found.messageId };
  if (folder === 'sent' || folder === 'archive') return { path: `/talk/${folder}` };
  return { path: folder === 'updates' ? '/talk/updates' : '/talk/people' };
}

/** Where what a Talk address shows stands in Desk. */
async function inDesk(path: string): Promise<Place> {
  const { view, id } = readTalkRoute(path);
  if (!isLane(view)) return { path: id && view !== 'drafts' ? `/${view}/${id}` : `/${view}` };
  const found = id ? await placeInDesk(id).catch(() => null) : null;
  if (found) return { path: `/${found.folder}/${found.threadId}` };
  return { path: view === 'updates' ? '/updates' : '/inbox' };
}

const across = (to: Layout, path: string) => (to === 'talk' ? inTalk(path) : inDesk(path));

type Chosen = {
  layout: Layout;
  /** Changes the layout at once, with what is open staying open. */
  choose(to: Layout): void;
  /** The address the reader was at before going to the settings. */
  mail: string;
};

const Context = createContext<Chosen | null>(null);

export function useLayout(): Chosen {
  const chosen = use(Context);
  if (!chosen) throw new Error('no layout to choose outside the signed-in app');
  return chosen;
}

export function LayoutProvider({ path, children }: { path: string; children: ReactNode }) {
  const queries = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const [picked, setPicked] = useState<Layout | null>(null);
  const [failed, setFailed] = useState('');
  const mail = useRef('/');
  if (!neither(path)) mail.current = path;
  // Not told, the address says which: the mail still shows.
  const layout = picked ?? settings.data?.layout ?? (settings.isError ? layoutOf(path) : null);
  const astray = !!layout && !neither(path) && layoutOf(path) !== layout;

  useEffect(() => {
    if (!astray || !layout) return;
    let left = false;
    across(layout, path).then(({ path: to, at }) => {
      if (!left) navigate(to, { replace: true, at });
    });
    return () => {
      left = true;
    };
  }, [astray, layout, path]);

  // What was said while the server was out of reach is over once it answers.
  useEffect(() => subscribe(() => isReachable() && setFailed('')), []);
  const choose = async (to: Layout) => {
    if (to === layout) return;
    if (!isReachable()) return setFailed('You are offline, so the layout stays as it is.');
    const place = neither(path) ? null : await across(to, path);
    // Both at once, so the old layout is never shown the new address.
    setPicked(to);
    // Where he went meanwhile is where he is, and that is what gets carried over.
    if (place && window.location.pathname === path) {
      navigate(place.path, { replace: true, at: place.at });
    }
    setFailed('');
    saveLayout(to).then(
      () => queries.setQueryData<Settings>(['settings'], (was) => was && { ...was, layout: to }),
      (error) => setFailed(`The layout is not saved. ${explain(error)}`),
    );
  };
  useKeys({ 'g l': () => void choose(layout === 'talk' ? 'desk' : 'talk') });

  if (!layout || astray) return <p className="p-8 text-text-muted">Loading…</p>;
  return (
    <Context value={{ layout, choose: (to) => void choose(to), mail: mail.current }}>
      {children}
      {failed && (
        <p
          role="alert"
          className="fixed inset-x-3 top-3 z-50 mx-auto max-w-sm rounded-lg bg-text p-3 text-small text-bg shadow-lg"
        >
          {failed}
        </p>
      )}
    </Context>
  );
}
