import { del, get, post } from './client.ts';

export type Linked = { id: string; label: string; lastUsedAt: string | null };

export const fetchSingleSignOn = () => get<{ configured: boolean; linked: Linked[] }>('/sso');
/** Where to send the browser so that the account signed in there gets linked. */
export const linkSingleSignOn = () => post<{ url: string }>('/sso/link');
export const unlinkSingleSignOn = (id: string) => del(`/sso/${id}`);
