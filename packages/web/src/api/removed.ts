import { stored } from './stored.ts';

/**
 * Signed out from elsewhere, a page that was open then writes nothing back: it still holds his
 * words in memory, and its savers would put them where they were just removed from.
 */
const REMOVED = 'jodmai.removed';
const last = () => stored(REMOVED);
const atLoad = last();

/** Whether this browser was signed out from elsewhere since the page was loaded. */
export const removedSince = () => last() !== atLoad;
export const noteRemoval = () => localStorage.setItem(REMOVED, String(Date.now()));
