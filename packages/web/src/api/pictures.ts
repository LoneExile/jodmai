import type { Blocked } from '@jodmai/core/api';
import { get, patch } from './client.ts';

/** Each address of a mail's pictures from elsewhere, to where the server serves it. */
export const fetchPictureLinks = (messageId: string) =>
  get<Record<string, string>>(`/messages/${messageId}/images`);
export const allowPictures = (personId: string, imagesAllowed: boolean) =>
  patch(`/people/${personId}`, { imagesAllowed });
export const fetchAllowed = () => get<Blocked[]>('/people/pictures');
