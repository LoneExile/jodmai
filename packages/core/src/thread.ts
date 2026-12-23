/** Which thread a message belongs to. */
import { addressKey } from './address.ts';
import { isReplyOrForward, normalizeSubject } from './subject.ts';

export type ThreadRef = {
  threadId: string;
  lastAt: Date;
  /** Those taking part, without the owner's own addresses. */
  addresses: string[];
};

/** How long a subject alone still joins a thread. */
const SUBJECT_WINDOW = 30 * 86_400_000;

/**
 * @param found threads holding a referenced message, the one to keep first, and threads
 * with the same normalised subject.
 * @returns the thread to join (null for a new one) and the threads to merge into it.
 */
export function threadDecision(
  message: {
    references: string[];
    inReplyTo: string[];
    subject: string;
    addresses: string[];
    at: Date;
  },
  found: { byRef: ThreadRef[]; bySubject: ThreadRef[] },
): { threadId: string | null; merge: string[] } {
  const [first, ...rest] = [...new Set(found.byRef.map((ref) => ref.threadId))];
  if (first !== undefined) return { threadId: first, merge: rest };

  // Without headers only a reply or forward joins, and only with someone in common.
  if (!isReplyOrForward(message.subject) || !normalizeSubject(message.subject)) {
    return { threadId: null, merge: [] };
  }
  const mine = new Set(message.addresses.map(addressKey));
  let best: ThreadRef | null = null;
  for (const ref of found.bySubject) {
    const near = Math.abs(message.at.getTime() - ref.lastAt.getTime()) <= SUBJECT_WINDOW;
    const shared = near && ref.addresses.some((address) => mine.has(addressKey(address)));
    if (shared && (!best || ref.lastAt > best.lastAt)) best = ref;
  }
  return { threadId: best?.threadId ?? null, merge: [] };
}
