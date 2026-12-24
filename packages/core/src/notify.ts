/**
 * What of an arriving mail reaches the phone. Silence must never hide something that
 * matters: where a rule is unsure, it notifies. The first that applies decides.
 */
import type { Category } from './sender.ts';
import type { TimeCritical } from './time-critical.ts';

export type NotifyInput = {
  /** Imported history, the copy of something he sent from here, or from a blocked sender. */
  quiet: boolean;
  /** What he chose for the sender. */
  choice: 'always' | 'never' | null;
  /** A reply in a conversation he has written in. */
  inHisThread: boolean;
  category: Category;
  /** Passes itself off: as somebody he knows, or as him. */
  imitation: boolean;
  /** Its sender check failed. */
  failed: boolean;
  spam: boolean;
  timeCritical: TimeCritical | null;
};

export type Notify = { push: boolean; mark: 'new' | 'unverified' | null };

const SILENT: Notify = { push: false, mark: null };

export function notifyDecision(mail: NotifyInput): Notify {
  if (mail.quiet || mail.imitation || mail.choice === 'never') return SILENT;
  // A friend whose mail server is badly set up must not go quiet: it rings, and says so.
  if (mail.choice === 'always' || mail.inHisThread || mail.category === 'person') {
    return { push: true, mark: mail.failed ? 'unverified' : null };
  }
  if (mail.failed || mail.spam) return SILENT;
  if (mail.category === 'new') return { push: true, mark: 'new' };
  return { push: mail.timeCritical !== null, mark: null };
}
