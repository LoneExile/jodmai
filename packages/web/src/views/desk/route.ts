import { FOLDERS, type Folder } from '@jodmai/core/api';
import { useEffect, useState } from 'react';

/** A folder of mail, or what is still being written. */
export type View = Folder | 'drafts';

/** Where the reader is: `/`, `/sent`, `/drafts`, `/inbox/<conversation>`. */
export type Route = { folder: View; thread: string | null };

function read(): Route {
  const [, folder, thread] = window.location.pathname.split('/');
  return {
    folder: folder === 'drafts' ? 'drafts' : (FOLDERS.find((known) => known === folder) ?? 'inbox'),
    thread: thread || null,
  };
}

export function useRoute(): [Route, (to: Route) => void] {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const moved = () => setRoute(read());
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
  const go = (to: Route) => {
    const path = to.thread ? `/${to.folder}/${to.thread}` : `/${to.folder}`;
    window.history.pushState(null, '', path);
    setRoute(to);
  };
  return [route, go];
}
