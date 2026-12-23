/** Which thread a message belongs to. */
import { addressKey } from './address.ts';
import { isReplyOrForward, normalizeSubject } from './subject.ts';

export type ThreadRef = {
  threadId: string;
  lastAt: Date;
  /**
   * Who takes part, without the owner's own addresses: who sent into the thread and whom
   * the owner wrote to in it. Being named in another's To or Cc makes nobody part of it,
   * and neither does mail that was marked as a newcomer's or failed the sender check.
   */
  participants: string[];
};

/** How long a subject alone still joins a thread. */
const SUBJECT_WINDOW = 30 * 86_400_000;

export type ThreadDecision = {
  /** The thread to join, or null for a new one. */
  threadId: string | null;
  /** Threads to merge into it. */
  merge: string[];
  /** Joined by its headers from somebody who takes no part: to be shown as new there. */
  newcomer: boolean;
};

/**
 * Threads are derived from the stored mail, so a decision can always be taken again.
 *
 * @param found threads holding a referenced message, the one to keep first, and threads
 * with the same normalised subject.
 */
export function threadDecision(
  message: {
    from: string | null;
    /** To, Cc and Bcc. They count for the owner's own mail only. */
    recipients: string[];
    /** The owner sent it. */
    own: boolean;
    /** It failed the sender check: who it is from is not known. */
    unverified: boolean;
    subject: string;
    at: Date;
  },
  found: { byRef: ThreadRef[]; bySubject: ThreadRef[] },
): ThreadDecision {
  // The other side of the message: its sender, or whom the owner writes to.
  const others = message.own ? message.recipients : message.from ? [message.from] : [];
  const theirs = new Set(others.map(addressKey));
  const takesPart = (ref: ThreadRef) =>
    ref.participants.some((address) => theirs.has(addressKey(address)));

  if (found.byRef.length > 0) {
    // Only somebody who is verifiably in two conversations may draw them into one.
    const mayMerge = message.own
      ? found.byRef
      : message.unverified
        ? []
        : found.byRef.filter(takesPart);
    const chosen = mayMerge.length > 0 ? mayMerge : found.byRef;
    const [first = null, ...rest] = [...new Set(chosen.map((ref) => ref.threadId))];
    return {
      threadId: first,
      merge: mayMerge.length > 0 ? rest : [],
      newcomer: !message.own && !found.byRef.some((r) => r.threadId === first && takesPart(r)),
    };
  }

  // Without headers only a reply or forward joins, and only from someone taking part.
  let best: ThreadRef | null = null;
  if (
    !message.unverified &&
    isReplyOrForward(message.subject) &&
    normalizeSubject(message.subject)
  ) {
    for (const ref of found.bySubject) {
      const near = Math.abs(message.at.getTime() - ref.lastAt.getTime()) <= SUBJECT_WINDOW;
      if (near && takesPart(ref) && (!best || ref.lastAt > best.lastAt)) best = ref;
    }
  }
  return { threadId: best?.threadId ?? null, merge: [], newcomer: false };
}
