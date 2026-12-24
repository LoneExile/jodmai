import type { Folder, Listed, MessageView, ThreadView } from '@jodmai/core/api';
import { get } from './client.ts';

export type Page = { items: Listed[]; next: string | null; seq: number };

export const listThreads = (folder: Folder, cursor: string | null) =>
  get<Page>(`/threads?folder=${folder}${cursor ? `&cursor=${cursor}` : ''}`);
/** One page of a conversation: the newest mail, or with `before` what came before a page. */
export const fetchThread = (id: string, folder: Folder, before: string | null) =>
  get<ThreadView>(
    `/threads/${encodeURIComponent(id)}?folder=${folder}${before ? `&before=${before}` : ''}`,
  );
export const fetchMessage = (id: string) => get<MessageView>(`/messages/${id}`);
export const fetchUnread = () => get<{ inbox: number; updates: number }>('/folders');
