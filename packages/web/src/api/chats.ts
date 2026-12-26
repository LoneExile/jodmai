import type {
  Blocked,
  ChatFile,
  ChatList,
  ChatView,
  DeskPlace,
  Draft,
  NotifyChoice,
  Replaced,
  ReplyAddress,
  TalkPlace,
} from '@jodmai/core/api';
import type { Lane } from '@jodmai/core/chat';
import type { ReplyMode } from '@jodmai/core/reply';
import { get, patch, post } from './client.ts';

export const chatsPath = (lane: Lane, cursor: string | null) =>
  `/chats?lane=${lane}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
export const listChats = (lane: Lane, cursor: string | null) =>
  get<ChatList>(chatsPath(lane, cursor));
export const chatPath = (id: string, before: string | null) =>
  `/chats/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`;
/** One page of a conversation: the newest mail, or with `before` what came before a page. */
export const fetchChat = (id: string, before: string | null) => get<ChatView>(chatPath(id, before));
export const fetchChatFiles = (id: string) => get<ChatFile[]>(`/chats/${id}/files`);
export const placeInTalk = (threadId: string) => get<TalkPlace>(`/threads/${threadId}/chat`);
export const placeInDesk = (chatId: string) => get<DeskPlace>(`/chats/${chatId}/thread`);
export const changeChat = (
  id: string,
  change: { lane?: 'people' | 'updates'; notify?: NotifyChoice | null },
) => patch(`/chats/${id}`, change);
export const acceptPerson = (id: string) => post(`/people/${id}/accept`);
export const blockPerson = (id: string) => post(`/people/${id}/block`);
export const unblockPerson = (id: string) => post(`/people/${id}/unblock`);
export const fetchBlocked = () => get<Blocked[]>('/people/blocked');
/** Whom an answer to a message goes to, asked before a word of it is written. */
export const fetchReplyAddress = (messageId: string, mode: ReplyMode) =>
  get<ReplyAddress>(`/replies?messageId=${messageId}&mode=${mode}`);
/** A draft answering a message, his words apart from what goes under them. */
export const startLine = (messageId: string, mode: ReplyMode, replaces?: Replaced) =>
  post<Draft>('/replies', {
    messageId,
    mode,
    apart: true,
    replaces,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
