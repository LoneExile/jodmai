/** Why something he asked of a draft or a send did not happen, in words for him. */
import { ApiError } from '../api/client.ts';

const REFUSALS: Record<string, string> = {
  no_recipients: 'Add someone to send to.',
  bad_address: 'One of the addresses is not complete.',
  too_many_recipients: 'Too many addresses for one mail.',
  from_not_allowed: 'You cannot send from that address.',
  no_sender: 'Add an address of yours first: there is none to send from.',
  too_large: 'It is too big to send by mail.',
  too_complex: 'It is too complex to send as it is.',
  unconfirmed: 'An earlier send of this may have gone. Say first what became of it.',
  locked: 'It is being sent already.',
  gone: 'It is not there any more: sent or deleted elsewhere.',
  stale: 'It was changed elsewhere.',
  sent_elsewhere: 'It was sent from another window, as it stood there. What is here has not gone.',
  'not now': 'It has moved on since. Look where it stands.',
  'sending is not set up on this server': 'Sending is not set up on this server.',
};

export function why(error: unknown): string {
  if (error instanceof ApiError) {
    return REFUSALS[error.message] ?? 'The server could not do that.';
  }
  return 'The server cannot be reached.';
}

/** What Send that did not come through says; `asked` once the request to send was made. */
export function notSent(error: unknown, asked: boolean): string {
  if (error instanceof ApiError && error.status === 409 && error.message === 'locked') {
    return 'It is on its way already.';
  }
  if (error instanceof ApiError) return `Not sent. ${why(error)}`;
  return asked
    ? 'The server did not answer, so this may not have been sent. Your draft is kept, and pressing Send again never sends it twice.'
    : 'Not sent: the server cannot be reached. Your draft is kept.';
}
