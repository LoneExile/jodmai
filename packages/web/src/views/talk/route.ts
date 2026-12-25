import type { Lane } from '@jodmai/core/chat';
import { useEffect, useState } from 'react';
import { navigate } from '../../navigate.ts';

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

export function readTalkRoute(path: string): TalkRoute {
  const [, , view, id, letter] = path.split('/');
  return {
    view: VIEWS.find((known) => known === view) ?? 'people',
    id: id || null,
    letter: letter || null,
  };
}

const read = () => readTalkRoute(window.location.pathname);

export function useTalkRoute(): [TalkRoute, (to: Partial<TalkRoute> & { view: TalkView }) => void] {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const moved = () => setRoute(read());
    window.addEventListener('popstate', moved);
    return () => window.removeEventListener('popstate', moved);
  }, []);
  const go = ({ view, id = null, letter = null }: Partial<TalkRoute> & { view: TalkView }) =>
    navigate(['/talk', view, id, id && letter].filter(Boolean).join('/'));
  return [route, go];
}
