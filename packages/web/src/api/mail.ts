import type { Folder, Listed, MessageView, ThreadView } from '@jodmai/core/api';
import { get } from './client.ts';

export type Page = { items: Listed[]; next: string | null; seq: number };

export const listThreads = (folder: Folder, cursor: string | null) =>
  get<Page>(`/threads?folder=${folder}${cursor ? `&cursor=${cursor}` : ''}`);
export const fetchThread = (id: string, folder: Folder) =>
  get<ThreadView>(`/threads/${encodeURIComponent(id)}?folder=${folder}`);
export const fetchMessage = (id: string) => get<MessageView>(`/messages/${id}`);
export const fetchUnread = () => get<{ inbox: number; updates: number }>('/folders');
