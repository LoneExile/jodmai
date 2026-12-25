import { FOLDERS, type Folder } from '@jodmai/core/api';
import { useEffect, useState } from 'react';
import { navigate } from '../../navigate.ts';

/** A folder of mail, or what is still being written. */
export type View = Folder | 'drafts';

/** Where the reader is: `/`, `/sent`, `/drafts`, `/inbox/<conversation>`. */
export type Route = { folder: View; thread: string | null };

export function readRoute(path: string): Route {
  const [, folder, thread] = path.split('/');
  return {
    folder: folder === 'drafts' ? 'drafts' : (FOLDERS.find((known) => known === folder) ?? 'inbox'),
    thread: thread || null,
  };
}

const read = () => readRoute(window.location.pathname);

export function useRoute(): [Route, (to: Route) => void] {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const moved = () => setRoute(read());
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
  // Through `navigate`, so that whatever else follows the address hears of it too.
  const go = (to: Route) => navigate(to.thread ? `/${to.folder}/${to.thread}` : `/${to.folder}`);
  return [route, go];
}
