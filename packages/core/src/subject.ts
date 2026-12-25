/** Subjects, as far as threading cares about them. */

// Reply and forward marks of common mailers, Thai included: `Re:`, `RE[2]:`, `Fwd(3):`.
const MARKS =
  /^(?:(?:re|fwd?|wg|aw|sv|vs|antw|ตอบกลับ|ตอบ|ส่งต่อ)(?:\s*[[(]\d{1,4}[\])])?\s*[:：]\s*)+/i;
/** The outermost mark of a subject that answers, after any mailing-list tags. */
const REPLY =
  /^(?:\[[^\]]{0,100}\]\s*){0,5}(?:re|aw|sv|vs|antw|ตอบกลับ|ตอบ)(?:\s*[[(]\d{1,4}[\])])?\s*[:：]/i;
/** The outermost mark of a subject that sends a message on. */
const FORWARDED = /^(?:fwd?|wg|ส่งต่อ)(?:\s*[[(]\d{1,4}[\])])?\s*[:：]/i;

const spaced = (subject: string) => subject.replace(/\s+/g, ' ').trim();

/** The subject without reply and forward marks. */
export function normalizeSubject(subject: string): string {
  return spaced(subject).replace(MARKS, '');
}

/** Marks left behind mailing-list tags, as in `[list] Re: x`. */
const BEHIND_TAGS =
  /^((?:\[[^\]]{0,100}\]\s*){1,5})(?:(?:re|fwd?|wg|aw|sv|vs|antw|ตอบกลับ|ตอบ|ส่งต่อ)(?:\s*[[(]\d{1,4}[\])])?\s*[:：]\s*)+/i;

const unmarked = (subject: string) => normalizeSubject(subject).replace(BEHIND_TAGS, '$1');

/** The subject of an answer: marked once, however often it came marked. */
export function replySubject(subject: string): string {
  return `Re: ${unmarked(subject)}`.trimEnd();
}

export function forwardSubject(subject: string): string {
  return `Fwd: ${unmarked(subject)}`.trimEnd();
}

export function isReplyOrForward(subject: string): boolean {
  return MARKS.test(spaced(subject));
}

export function isReply(subject: string): boolean {
  return REPLY.test(spaced(subject));
}

export function isForward(subject: string): boolean {
  return FORWARDED.test(spaced(subject));
}
