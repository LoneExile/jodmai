/** Subjects, as far as threading cares about them. */

// Reply and forward marks of common mailers, Thai included: `Re:`, `RE[2]:`, `Fwd(3):`.
const MARKS = /^(?:(?:re|fwd?|aw|sv|vs|antw|ตอบกลับ|ตอบ|ส่งต่อ)(?:\s*[[(]\d{1,4}[\])])?\s*[:：]\s*)+/i;

const spaced = (subject: string) => subject.replace(/\s+/g, ' ').trim();

/** The subject without reply and forward marks. */
export function normalizeSubject(subject: string): string {
  return spaced(subject).replace(MARKS, '');
}

export function isReplyOrForward(subject: string): boolean {
  return MARKS.test(spaced(subject));
}
