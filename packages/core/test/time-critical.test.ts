import { parseMail } from '@jodmai/core/mime';
import { findCodes, timeCritical } from '@jodmai/core/time-critical';
import { describe, expect, it } from 'vitest';

const mail = (subject: string, body: string, headers: string[] = []) =>
  parseMail(
    new TextEncoder().encode(
      [
        'From: Example <robot@example.com>',
        `Subject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=`,
        'Content-Type: text/plain; charset=utf-8',
        ...headers,
        '',
        body,
      ].join('\r\n'),
    ),
  );
const kind = async (subject: string, body: string, headers: string[] = []) =>
  timeCritical(await mail(subject, body, headers));

const LIST = 'List-Unsubscribe: <mailto:leave@example.com>';

describe('a code that cannot wait', () => {
  it.each([
    ['Sign in', 'Your code is 482913.'],
    ['Hello', 'Use 7301 to verify your address.'],
    ['Your OTP', 'A1B2C3 is valid for ten minutes.'],
    ['Your one-time password', '90210455'],
    ['ยืนยันการเข้าใช้', 'รหัส OTP ของคุณคือ 551204 ห้ามบอกผู้อื่น'],
    ['แจ้งเตือน', 'รหัสยืนยัน123456ใช้ได้5นาที'],
    ['Passcode', 'G-204881 is your passcode.'],
    ['Sign in', '123 456 is your verification code.'],
    ['Sign in', 'Your code: 123-456'],
    ['Sign in', 'รหัส OTP 4829 13'],
  ])('%s: %s', async (subject, body) => {
    expect(await kind(subject, body)).toBe('code');
  });

  it.each([
    ['Delivery', 'Our postal code 10110 and area code 0812 are on the box.'],
    ['ที่อยู่', 'รหัสไปรษณีย์ 10110'],
    ['Sale', 'Use discount code SAVE2026 at the till, or promo code 4521.'],
    ['Party', 'The dress code is black tie, from 1900 onwards.'],
    ['Trip', 'Your booking code is 88213.'],
    ['Paid', 'ยืนยันการชำระเงิน 1500 บาท แล้ว'],
    ['Meet', 'The code review is on 2026-12-24 at 10:30.'],
    ['Hi', 'No code here, call 0812345678 to verify.'],
    ['Long', `Your code is 482913. ${'and much more to read. '.repeat(120)}`],
    ['Far', `Please verify. ${'x '.repeat(150)}482913`],
  ])('is not one: %s: %s', async (subject, body) => {
    expect(await kind(subject, body)).toBeNull();
  });

  it('counts behind an unsubscribe header only when the subject says what it is', async () => {
    const body = 'Enter 482913 as your code.';
    expect(await kind('Your verification code', body, [LIST])).toBe('code');
    expect(await kind('รหัส OTP ของคุณ', 'รหัส 482913', [LIST])).toBe('code');
    expect(await kind('Weekly news', body, [LIST])).toBeNull();
  });

  it('never counts from a list', async () => {
    expect(await kind('Your sign-in code', 'code 482913', ['List-Id: <x.example.com>'])).toBeNull();
  });

  it('is found whole when written in two groups', () => {
    expect(findCodes('Code', 'Your code is 123 456.')).toEqual(['123 456']);
    expect(findCodes('Code', 'รหัส 4829-13')).toEqual(['4829-13']);
    expect(findCodes('Code', 'code 2026-12-24')).toEqual([]);
    // Years, hours and dates beside a code are none, and do not hide it.
    expect(findCodes('Code', 'Your code is 4829. (c) 2010-2026')).toEqual(['4829']);
    expect(findCodes('Code', 'Code desk open 09-18, closed 24 12')).toEqual([]);
  });

  it('is found however long the mail is, and only next to a word for it', () => {
    const long = `${'word '.repeat(2000)}your code is 112233 ${'word '.repeat(2000)}445566`;
    expect(findCodes('Hello', long)).toEqual(['112233']);
    expect(findCodes('Your code 9981', 'no more')).toEqual(['9981']);
    expect(findCodes('Codes', 'code 111111 or code 222222')).toEqual(['111111', '222222']);
  });
});

describe('what else cannot wait', () => {
  it.each([
    'New sign-in to your account',
    'A new device signed in',
    'Your password was changed',
    'Reset your password',
    'Security alert',
    'Unusual activity on your card',
    'แจ้งเตือนความปลอดภัย',
    'มีการเข้าสู่ระบบจากอุปกรณ์ใหม่',
    'เปลี่ยนรหัสผ่านแล้ว',
  ])('security: %s', async (subject) => {
    expect(await kind(subject, 'See inside.')).toBe('security');
  });

  it.each([
    'Payment failed',
    'Your card was declined',
    'Action required: confirm your details',
    'Your domain expires soon',
    'Your booking was cancelled',
    'Service outage',
    'Backup failed',
    'Reminder: dentist tomorrow',
    'ชำระเงินไม่สำเร็จ',
    'โดเมนของคุณใกล้หมดอายุ',
    'ยกเลิกเที่ยวบิน',
    'เตือน: นัดพรุ่งนี้',
  ])('deadline: %s', async (subject) => {
    expect(await kind(subject, 'See inside.')).toBe('deadline');
  });

  it('is nothing for marketing that borrows the words, or for ordinary mail', async () => {
    expect(await kind('Offer expires tonight', 'Buy now.', [LIST])).toBeNull();
    expect(await kind('Lunch on Friday?', 'At the usual place.')).toBeNull();
  });
});
