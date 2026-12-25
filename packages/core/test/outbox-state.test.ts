import { nextOutbox, OUTBOX_EVENTS, OUTBOX_STATES } from '@jodmai/core/outbox-state';
import { describe, expect, it } from 'vitest';

describe('nextOutbox', () => {
  it('allows these changes of a send and no other', () => {
    const allowed: string[] = [];
    for (const state of OUTBOX_STATES) {
      for (const event of OUTBOX_EVENTS) {
        const next = nextOutbox(state, event);
        if (next) allowed.push(`${state} ${event} ${next}`);
      }
    }
    expect(allowed.sort()).toEqual(
      [
        'queued claim sending',
        'queued cancel cancelled',
        'queued give_up failed',
        'sending accept sent',
        'sending refuse failed',
        'sending retry queued',
        'sending lose unknown',
        'sending give_up failed',
        'sending withdraw cancelled',
        'unknown confirm sent',
        'unknown replace cancelled',
        'unknown discard cancelled',
        'failed replace cancelled',
        'failed discard cancelled',
      ].sort(),
    );
  });
});
