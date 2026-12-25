/** The life of one send. What is not listed here does not happen. */
export const OUTBOX_STATES = [
  'queued',
  'sending',
  'sent',
  'failed',
  'unknown',
  'cancelled',
] as const;
export type OutboxState = (typeof OUTBOX_STATES)[number];

export const OUTBOX_EVENTS = [
  /** The sender takes it. */
  'claim',
  /** Undone, while it waits. */
  'cancel',
  /** It is found undone before, in a database put back from a backup. */
  'withdraw',
  'accept',
  'refuse',
  /** Provably not sent: it goes back to wait. */
  'retry',
  /** It may have been sent. Never sent again by itself. */
  'lose',
  'give_up',
  /** The owner's word that it arrived. */
  'confirm',
  /** Another send takes its place: sent again, or edited and sent. */
  'replace',
  'discard',
] as const;
export type OutboxEvent = (typeof OUTBOX_EVENTS)[number];

const NEXT: Record<OutboxState, Partial<Record<OutboxEvent, OutboxState>>> = {
  queued: { claim: 'sending', cancel: 'cancelled', give_up: 'failed' },
  sending: {
    accept: 'sent',
    refuse: 'failed',
    retry: 'queued',
    lose: 'unknown',
    give_up: 'failed',
    withdraw: 'cancelled',
  },
  sent: {},
  failed: { replace: 'cancelled', discard: 'cancelled' },
  // Discarded only with its mail, when he deletes that for good.
  unknown: { confirm: 'sent', replace: 'cancelled', discard: 'cancelled' },
  cancelled: {},
};

export function nextOutbox(state: OutboxState, event: OutboxEvent): OutboxState | null {
  return NEXT[state][event] ?? null;
}
