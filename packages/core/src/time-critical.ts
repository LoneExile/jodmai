/**
 * Whether mail nobody would otherwise be told of cannot wait: a sign-in code, a security
 * alert or a deadline. Fixed English and Thai lists; mail from a list never counts.
 */
import { splitText, visibleText } from './quote.ts';
import type { ParsedMail } from './types.ts';

export type TimeCritical = 'code' | 'security' | 'deadline';

/** A code is only looked for in a mail this short, and only this near a word for it. */
const SHORT = 2_000;
const NEAR = 200;

/** A word that says the number near it is a code; not the codes of post, dress or a sale. */
const CODE_WORD =
  /\bcodes?\b(?<!\b(?:postal|zip|area|country|promo|promotion|promotional|coupon|discount|dress|booking|qr|source)[\s-]{0,3}codes?)|\b(?:verify|verification|otp|one[- ]time|passcode)\b|รหัส(?!ไปรษณีย์|ส่วนลด|โปร|การจอง)|ยืนยัน/giu;

/**
 * 4 to 8 digits, 6 to 8 letters and digits, or two groups of 2 to 4 digits with one space or
 * hyphen between, one of them 3 digits or more and not a span of years: no part of a longer
 * number, date, time or sum.
 */
const TOKEN =
  /(?<![a-z0-9]|\d[.,:/-]|[฿$€£]\s?)(?:(?<!\d[ \u00a0\u202f])(?!(?:19|20)\d\d[ \u00a0\u202f-](?:19|20)\d\d(?!\d))(?=\d{3}|\d\d[ \u00a0\u202f-]\d{3})\d{2,4}[ \u00a0\u202f-]\d{2,4}(?![ \u00a0\u202f]\d)|\d{4,8}|(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{6,8})(?![a-z0-9]|[.,:/-]\d|\s?(?:บาท|thb|usd|eur|baht))/giu;

/** A subject that says outright a code is inside: it counts even beside an unsubscribe header. */
const SAYS_CODE = /\b(?:verification|sign[- ]?in|security) code\b|\botp\b|รหัสยืนยัน/iu;

const SECURITY =
  /\bnew (?:sign[- ]?in|log[- ]?in|device)\b|\bpassword (?:was |has been )?(?:changed|reset)\b|\breset (?:your )?password\b|\bsecurity alert\b|\b(?:unusual|suspicious) (?:sign[- ]?in )?activity\b|อุปกรณ์ใหม่|เข้าสู่ระบบใหม่|(?:เปลี่ยน|รีเซ็ต|ตั้ง)รหัสผ่าน|ความปลอดภัย|กิจกรรมผิดปกติ/iu;

const DEADLINE =
  /\b(?:declined payment|card (?:was |has been )?declined|payment (?:was )?(?:declined|unsuccessful)|action (?:is )?(?:required|needed)|required action|expir(?:e|es|ed|ing|y|ation)|cancel(?:l?ed|l?ation)|outage|failed|failure)\b|\breminder\b[^\n]{0,80}\b(?:today|tomorrow)\b|\b(?:today|tomorrow)\b[^\n]{0,80}\breminder\b|ไม่สำเร็จ|ถูกปฏิเสธ|ล้มเหลว|ดำเนินการด่วน|ต้องดำเนินการ|หมดอายุ|ยกเลิก|ขัดข้อง|ระบบล่ม|เตือน[^\n]{0,80}(?:วันนี้|พรุ่งนี้)/iu;

/** What looks like a code, next to a word for one, however long the mail is. */
export function findCodes(subject: string, text: string): string[] {
  const all = `${subject}\n${text}`;
  const words = Array.from(all.matchAll(CODE_WORD), (word) => ({
    start: word.index,
    end: word.index + word[0].length,
  }));
  if (words.length === 0) return [];
  const found = new Set<string>();
  let at = 0;
  for (const token of all.matchAll(TOKEN)) {
    // The first word that does not end too far before this; both only move forward.
    while ((words[at]?.end ?? Infinity) < token.index - NEAR) at++;
    const word = words[at];
    if (word && word.start <= token.index + token[0].length + NEAR) found.add(token[0]);
  }
  return [...found];
}

export function timeCritical(
  mail: Pick<ParsedMail, 'subject' | 'text' | 'listId' | 'listUnsubscribe'>,
): TimeCritical | null {
  if (mail.listId !== null) return null;
  // Marketing uses all these words; only a subject naming a code gets past its header.
  if (!mail.listUnsubscribe || SAYS_CODE.test(mail.subject)) {
    const text = visibleText(mail.text, splitText(mail.text, mail.subject));
    if (text.length < SHORT && findCodes(mail.subject, text).length > 0) return 'code';
  }
  if (mail.listUnsubscribe) return null;
  if (SECURITY.test(mail.subject)) return 'security';
  return DEADLINE.test(mail.subject) ? 'deadline' : null;
}
