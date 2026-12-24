import { FOLDERS, type Folder } from '@jodmai/core/api';
import { useEffect, useState } from 'react';

/** Where the reader is: `/`, `/sent`, `/inbox/<conversation>`. */
export type Route = { folder: Folder; thread: string | null };

function read(): Route {
  const [, folder, thread] = window.location.pathname.split('/');
  return {
    folder: FOLDERS.find((known) => known === folder) ?? 'inbox',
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
