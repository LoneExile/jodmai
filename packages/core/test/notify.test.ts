import { type NotifyInput, notifyDecision } from '@jodmai/core/notify';
import { describe, expect, it } from 'vitest';

/** A first mail from a stranger, nothing wrong with it. */
const arriving: NotifyInput = {
  quiet: false,
  choice: null,
  inHisThread: false,
  category: 'new',
  imitation: false,
  failed: false,
  spam: false,
  timeCritical: null,
};
const decide = (more: Partial<NotifyInput> = {}) => notifyDecision({ ...arriving, ...more });

const silent = { push: false, mark: null };
const plain = { push: true, mark: null };
const unverified = { push: true, mark: 'unverified' };
const newSender = { push: true, mark: 'new' };

describe('what reaches the phone', () => {
  it('nothing for history, his own copy or a blocked sender, whatever else holds', () => {
    expect(decide({ quiet: true, choice: 'always', category: 'person' })).toEqual(silent);
  });

  it('nothing from whoever passes itself off, even where a known sender would ring', () => {
    for (const more of [
      {},
      { inHisThread: true },
      { category: 'person' as const },
      { choice: 'always' as const },
      { category: 'update' as const, timeCritical: 'code' as const },
    ]) {
      expect(decide({ imitation: true, ...more })).toEqual(silent);
    }
  });

  it('what he chose for the sender, before anything the mail is', () => {
    expect(decide({ choice: 'never', category: 'person', inHisThread: true })).toEqual(silent);
    expect(decide({ choice: 'always', category: 'update', spam: true })).toEqual(plain);
    expect(decide({ choice: 'always', failed: true })).toEqual(unverified);
  });

  it('a reply where he has written, and a person, even when the sender check fails', () => {
    expect(decide({ inHisThread: true, category: 'update' })).toEqual(plain);
    expect(decide({ category: 'person' })).toEqual(plain);
    expect(decide({ category: 'person', failed: true })).toEqual(unverified);
    expect(decide({ inHisThread: true, failed: true, spam: true })).toEqual(unverified);
  });

  it('a first contact, marked as one, unless it failed the check or looks like spam', () => {
    expect(decide()).toEqual(newSender);
    expect(decide({ failed: true })).toEqual(silent);
    expect(decide({ spam: true })).toEqual(silent);
  });

  it('an update only when it cannot wait, and not then if it failed or looks like spam', () => {
    const update = { category: 'update' as const };
    expect(decide(update)).toEqual(silent);
    for (const timeCritical of ['code', 'security', 'deadline'] as const) {
      expect(decide({ ...update, timeCritical })).toEqual(plain);
    }
    expect(decide({ ...update, timeCritical: 'code', failed: true })).toEqual(silent);
    expect(decide({ ...update, timeCritical: 'security', spam: true })).toEqual(silent);
  });
});
