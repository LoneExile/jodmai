import type { Draft, DraftListed, DraftMode, QueuedSend, Replaced } from '@jodmai/core/api';
import { ApiError, del, get, post, request } from './client.ts';

/** What he writes of a draft. */
export type Fields = Pick<Draft, 'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'html'>;

export const fetchDrafts = () => get<DraftListed[]>('/drafts');
export const fetchDraft = (id: string) => get<Draft>(`/drafts/${id}`);
/** `apart` keeps the signature from his words; `replaces` names a draft this one takes over. */
export const createDraft = (
  fields: Partial<Fields> & { apart?: boolean; replaces?: Replaced } = {},
) => post<Draft>('/drafts', fields);

const at = (method: string, version: number, body?: unknown): RequestInit => ({
  method,
  headers: {
    'if-match': `"${version}"`,
    ...(body !== undefined && { 'content-type': 'application/json' }),
  },
  ...(body !== undefined && { body: JSON.stringify(body) }),
});

export const updateDraft = (id: string, version: number, fields: Partial<Fields>) =>
  request<Draft>(`/drafts/${id}`, at('PUT', version, fields));
export const sendDraft = (id: string, version: number) =>
  request<QueuedSend>(`/drafts/${id}/send`, at('POST', version));
/** Refused when the draft has changed since `version`: another device's words are not deleted. */
export const deleteDraft = (id: string, version: number) =>
  request<void>(`/drafts/${id}`, at('DELETE', version));
export const removeFile = (id: string, fileId: string) =>
  del<{ version: number }>(`/drafts/${id}/files/${fileId}`);

export const startReply = (messageId: string, mode: Exclude<DraftMode, 'new'>) =>
  post<Draft>('/replies', {
    messageId,
    mode,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

export type SendAction = 'cancel' | 'resend' | 'confirm' | 'discard';
export const actOnSend = (outboxId: string, action: SendAction) =>
  post(`/outbox/${outboxId}/${action}`);

/** By `XMLHttpRequest`, which says how far the upload is. */
export function uploadFile(
  id: string,
  file: File,
  onProgress: (part: number) => void,
): Promise<{ id: string; version: number }> {
  return new Promise((resolve, reject) => {
    const sending = new XMLHttpRequest();
    sending.open('POST', `/api/drafts/${id}/files`);
    sending.setRequestHeader('content-type', file.type || 'application/octet-stream');
    sending.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    sending.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    sending.onload = () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(sending.responseText);
      } catch {
        // Not the server's own answer: the status says it.
      }
      if (sending.status === 201) resolve(body as { id: string; version: number });
      else reject(new ApiError(sending.status, String(body.error ?? sending.status), body));
    };
    sending.onerror = () => reject(new TypeError('the server cannot be reached'));
    sending.send(file);
  });
}
