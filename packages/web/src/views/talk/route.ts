import type { Lane } from '@jodmai/core/chat';
import { useEffect, useState } from 'react';

/** A tab of conversations, or one of the folders Talk keeps beside them. */
export const VIEWS = [
  'people',
  'updates',
  'new',
  'drafts',
  'sent',
  'archive',
  'junk',
  'trash',
] as const;
export type TalkView = (typeof VIEWS)[number];

export const isLane = (view: TalkView): view is Lane =>
  view === 'people' || view === 'updates' || view === 'new';

/** Where the reader is: `/talk/people`, `/talk/people/<conversation>/<letter>`, `/talk/sent/<thread>`. */
export type TalkRoute = { view: TalkView; id: string | null; letter: string | null };

function read(): TalkRoute {
  const [, , view, id, letter] = window.location.pathname.split('/');
  return {
    view: VIEWS.find((known) => known === view) ?? 'people',
    id: id || null,
    letter: letter || null,
  };
}

export function useTalkRoute(): [TalkRoute, (to: Partial<TalkRoute> & { view: TalkView }) => void] {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const moved = () => setRoute(read());
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
  const go = ({ view, id = null, letter = null }: Partial<TalkRoute> & { view: TalkView }) => {
    const path = ['/talk', view, id, id && letter].filter(Boolean).join('/');
    window.history.pushState(null, '', path);
    setRoute({ view, id, letter });
  };
  return [route, go];
}
