import { readFileSync } from 'node:fs';
import { parseMail } from '@jodmai/core/mime';
import {
  hasFailed,
  imitatedDomain,
  impersonationSigns,
  isAuthentic,
  listName,
  nameKeys,
  sameName,
  senderCategory,
} from '@jodmai/core/sender';
import type { AuthVerdicts, ParsedMail } from '@jodmai/core/types';
import { describe, expect, it } from 'vitest';

const corpus = (name: string) =>
  parseMail(new Uint8Array(readFileSync(new URL(`../../../test/corpus/${name}`, import.meta.url))));
const verdicts = (given: Partial<AuthVerdicts> = {}): AuthVerdicts => ({
  spf: 'unknown',
  dkim: 'unknown',
  dmarc: 'unknown',
  ...given,
});
const from = 'ann@example.com';

describe('isAuthentic and hasFailed', () => {
  it('treats missing verdicts as neither', () => {
    expect(isAuthentic(verdicts(), from)).toBe(false);
    expect(hasFailed(verdicts(), from)).toBe(false);
  });

  it('does not count a domain that only ends alike', () => {
    const passed = verdicts({ spf: 'pass', spfDomain: 'badlunch.example' });
    expect(isAuthentic(passed, 'ann@lunch.example')).toBe(false);
    expect(hasFailed(passed, 'ann@lunch.example')).toBe(false);
  });

  it.each([
    ['DMARC passed', { dmarc: 'pass' }, true, false],
    [
      'DKIM signed for the From domain',
      { dkim: 'pass', dkimDomains: ['example.com'] },
      true,
      false,
    ],
    ['SPF for a sub-domain', { spf: 'pass', spfDomain: 'bounce.example.com' }, true, false],
    [
      'both pass, only for another domain',
      {
        dmarc: 'none',
        spf: 'pass',
        spfDomain: 'evil.example',
        dkim: 'pass',
        dkimDomains: ['evil.example'],
      },
      false,
      false,
    ],
    ['a parent of the From domain', { dkim: 'pass', dkimDomains: ['com'] }, false, false],
    [
      'DMARC failed despite a signature',
      { dmarc: 'fail', dkim: 'pass', dkimDomains: ['example.com'] },
      false,
      true,
    ],
    ['SPF failed with nothing aligned', { spf: 'fail', spfDomain: 'example.com' }, false, true],
    [
      'DMARC passed, whatever SPF and DKIM say',
      { dmarc: 'pass', spf: 'fail', spfDomain: 'mta.example.com', dkim: 'fail' },
      true,
      false,
    ],
    [
      'SPF failed but DKIM aligned',
      { spf: 'fail', dkim: 'pass', dkimDomains: ['example.com'] },
      true,
      false,
    ],
  ] as const)('%s', (_what, given, authentic, failed) => {
    const a = verdicts(given as Partial<AuthVerdicts>);
    expect(isAuthentic(a, from)).toBe(authentic);
    expect(hasFailed(a, from)).toBe(failed);
  });

  it('believes a DMARC pass only from our own receiver', async () => {
    const receiver = 'mx.cloudflare.net';
    const sender = 'a@news.bank.example';
    const pass = `Authentication-Results: ${receiver}; dmarc=pass header.from=news.bank.example`;
    const fail = `Authentication-Results: ${receiver}; dmarc=fail header.from=news.bank.example`;
    const judge = async (headers: string[], trustedAuthServId?: string) => {
      const raw = [...headers, `From: ${sender}`, '', 'x', ''].join('\r\n');
      const { authResults } = await parseMail(new TextEncoder().encode(raw), {
        ...(trustedAuthServId && { trustedAuthServId }),
      });
      return [isAuthentic(authResults, sender), hasFailed(authResults, sender)];
    };
    // What our receiver wrote, on top.
    expect(await judge([`${pass}; spf=fail; dkim=fail`], receiver)).toEqual([true, false]);
    // The same words supplied by the sender: below ours, or with no receiver to believe.
    expect(await judge([fail, pass], receiver)).toEqual([false, true]);
    expect(await judge([pass])).toEqual([false, false]);
    expect(await judge([pass], 'mx.other.example')).toEqual([false, false]);
  });

  it('compares domains however they are written', () => {
    const a = verdicts({ dkim: 'pass', dkimDomains: ['xn--bcher-kva.example'] });
    expect(isAuthentic(a, 'Ann@BÜCHER.example')).toBe(true);
  });
});

describe('impersonationSigns', () => {
  /** An address whose ending is written in two pieces, around what cannot be seen. */
  const broken = (ending: string) => `support@bank.${ending}`;

  it.each([
    broken('exam\u200bple'),
    broken('exa\u00admple'),
    'support\u034f@bank.example',
    'support@bank.example\u2800',
  ])('reads an address broken up by what nobody sees: %j', (name) => {
    expect(impersonationSigns({ from: { name, address: 'x@evil.test' } })).toContain(
      'name_address_mismatch',
    );
  });

  const signs = async (header: string) =>
    impersonationSigns(await parseMail(new TextEncoder().encode(`From: ${header}\r\n\r\nx\r\n`)));

  it('sees an address in the name that is not the sender', async () => {
    expect(impersonationSigns(await corpus('spoofed-name.eml'))).toEqual(['name_address_mismatch']);
    expect(await signs('"Ann ann＠example.com" <eve@evil.example>')).toEqual([
      'name_address_mismatch',
    ]);
    expect(await signs('"ann@example.com" <Ann@Example.com>')).toEqual([]);
    expect(await signs('"Ann (work)" <ann@example.com>')).toEqual([]);
  });

  it.each([
    '"boss @ bank.example" <a@evil.test>',
    '"boss@ bank.example" <a@evil.test>',
    '"boss@bank .example" <a@evil.test>',
    '"Boss <boss＠bank．example>" <a@evil.test>',
    '"Bank service@bank。example" <a@evil.test>',
  ])('reads the address in %s however it is spaced', async (header) => {
    expect(await signs(header)).toEqual(['name_address_mismatch']);
  });

  it.each([
    '"support@shop.example" <support+t1@shop.example>',
    '"[a@example.com]" <a@example.com>',
    '"คุณ a@example.com" <a@example.com>',
    '"คุณสมชาย ใจดี" <somchai@example.com>',
    '"Ann @ Home" <ann@example.com>',
    '"Dinner @ 7.30" <ann@example.com>',
    '"Sale @ 9.am" <ann@example.com>',
    '"Tech Talks @ Node.js" <ann@example.com>',
  ])('does not suspect the name in %s', async (header) => {
    expect(await signs(header)).toEqual([]);
  });

  it.each([
    'a@examplẹ.example',
    'a@maiı.example',
    'a@ɢarden.example',
    'a@սոօ.example',
    'a@гоѕ.example',
    'a@ԁоmаin.example',
  ])('marks %s as a look-alike', async (address) => {
    expect(await signs(address)).toEqual(['lookalike_domain']);
  });

  it('sees a domain that passes for another', async () => {
    expect(impersonationSigns(await corpus('lookalike-domain.eml'))).toEqual(['lookalike_domain']);
    // Only letters that look Latin, under a Latin ending.
    expect(await signs('a@сосоа.example')).toEqual(['lookalike_domain']);
    expect(await signs('a@xn--80a1aakb.example')).toEqual(['lookalike_domain']);
  });

  // Ordinary names in their own scripts. Real-looking endings are assembled, being no
  // reserved domains.
  it.each(
    [
      'ธนาคารตัวอย่าง.example',
      'ร้านกาแฟ.example',
      'บริษัท.example',
      'bücher.example',
      'пример.ru.example',
      ...[
        ['มหาวิทยาลัย', 'ไทย'],
        ['ไทย', 'co', 'th'],
        ['сосоа', 'рф'],
        ['мир', 'com'],
        ['сайт', 'com'],
        ['почта', 'com'],
        ['гора', 'рф'],
        ['ελλάδα', 'gr'],
        ['日本', 'jp'],
        ['հայաստան', 'am'],
        ['việtnam', 'vn'],
        ['họcviện', 'vn'],
        ['ışık', 'com', 'tr'],
        ['españa', 'es'],
        ['example', 'com'],
      ].map((labels) => labels.join('.')),
    ].map((domain) => ['a', domain].join('@')),
  )('does not suspect %s', async (address) => {
    expect(await signs(address)).toEqual([]);
  });

  it('has nothing to say without a sender', async () => {
    expect(impersonationSigns(await corpus('no-from.eml'))).toEqual([]);
  });
});

describe('names that read the same', () => {
  const same = (a: string, b: string) => sameName(nameKeys(a), nameKeys(b));

  it.each([
    ['as written', 'Ann Smith', 'Ann Smith'],
    ['in capitals and spaced out', 'Ann Smith', '  ANN   SMITH '],
    ['closed up', 'Ann Smith', 'AnnSmith'],
    ['turned round', 'Ann Smith', 'Smith, Ann'],
    ['with a zero width space', 'Ann Smith', 'Ann\u200b Smith'],
    ['with a combining grapheme joiner', 'Ann Smith', 'Ann\u034f Smith'],
    ['with a variation selector', 'Ann Smith', 'Ann\ufe0f Smith'],
    ['with a Hangul filler', 'Ann Smith', 'Ann Smith\u3164'],
    ['with a blank braille cell', 'Ann Smith', 'Ann Smith\u2800'],
    ['with direction marks', 'Ann Smith', '\u202eAnn\u200f Smith\u2066'],
    ['with an emoji', 'Ann Smith', 'Ann Smith 🌸'],
    ['with a family emoji', 'Ann Smith', '👩‍👩‍👧 Ann Smith'],
    ['with a Cyrillic capital', 'Ann Smith', '\u0410nn Smith'],
    ['with Cyrillic letters inside', 'Peter Poe', 'Реtеr Рое'],
    ['with a Greek omicron', 'Bob', 'B\u03bfb'],
    ['with a full width letter', 'Ann Smith', '\uff21nn Smith'],
    ['in small capitals', 'Ann Smith', 'ᴀɴɴ sᴍɪᴛʜ'],
    ['with a Latin alpha', 'Ann Smith', 'ɑnn Smith'],
    ['with Cherokee letters', 'Ann Smith', 'Ꭺnn Ꮪmith'],
    ['with a Cyrillic i', 'Ian', 'Іan'],
    ['without its accents', 'André Müller', 'Andre Muller'],
    ['with accents put on', 'Andre', 'Ándrè'],
    ['Thai, spaced apart', 'สมชาย ใจดี', 'สมชาย  ใจดี'],
    ['Thai, turned round', 'สมชาย ใจดี', 'ใจดี สมชาย'],
    ['Thai, with a zero width space', 'สมชาย ใจดี', 'สม\u200bชาย ใจดี'],
    ['Thai, with an emoji', 'น้อย', 'น้อย 🙏'],
    ['Thai, its marks typed the other way round', 'ปู่', 'ป\u0e48\u0e39'],
  ])('%s', (_what, known, written) => {
    expect(same(known, written)).toBe(true);
  });

  it.each([
    ['another person', 'Ann Smith', 'Ann Smythe'],
    ['a first name alone', 'Ann Smith', 'Ann'],
    // Plain letters and digits are what they are in a name: these pairs count in addresses.
    ['one letter apart', 'Ian', 'Lan'],
    ['a capital I where an l would be', 'Alice', 'AIice'],
    ['a digit for a letter', 'Bob', 'B0b'],
    ['a one for an l', 'Alice', 'A1ice'],
    ['Thai with another tone mark', 'น้อย', 'น่อย'],
    ['Thai with another vowel', 'ดี', 'ดู'],
    ['nothing but an emoji', '🌸', '🌻'],
  ])('tells apart %s', (_what, known, written) => {
    expect(same(known, written)).toBe(false);
  });
});

describe('listName', () => {
  it.each([
    ["'bob@example.net' via Team", 'Bob via Team'],
    ['bob@example.net via Team', 'Bob via Team'],
    ['"mali.s@example.net" via ทีมงาน', 'Mali.s via ทีมงาน'],
  ])('reads %j as a list wrote it', (written, shown) => {
    expect(listName(written)).toBe(shown);
  });

  it.each([
    "'Ann Smith' via Team",
    'support@bank.example',
    "'bob@example.net' via help@bank.example",
    "Bank 'bob@example.net' via Team",
  ])('leaves %j as it is', (written) => {
    expect(listName(written)).toBeNull();
  });
});

describe('senderCategory', () => {
  const category = async (
    file: string,
    given: {
      known?: boolean;
      override?: 'person' | 'update' | null;
      inThreadHeWrote?: boolean;
    } = {},
  ) =>
    senderCategory({
      known: false,
      override: null,
      inThreadHeWrote: false,
      ...given,
      mail: await corpus(file),
    });

  it('is a person only for someone he knows, else new', async () => {
    expect(await category('plain.eml')).toBe('new');
    expect(await category('plain.eml', { known: true })).toBe('person');
  });

  it.each([
    'newsletter.eml',
    'mailing-list.eml',
    'no-reply-notice.eml',
    'auto-reply.eml',
    'receipt.eml',
    'code-with-unsubscribe.eml',
  ])('calls %s an update, even from someone known', async (file) => {
    expect(await category(file)).toBe('update');
    expect(await category(file, { known: true })).toBe('update');
  });

  it('keeps automatic mail inside a thread he wrote in with the sender', async () => {
    expect(await category('auto-reply.eml', { known: true, inThreadHeWrote: true })).toBe('person');
  });

  it('lets his own choice win', async () => {
    expect(await category('newsletter.eml', { override: 'person' })).toBe('person');
    expect(await category('plain.eml', { known: true, override: 'update' })).toBe('update');
  });

  it('takes bulk precedence alone for automatic mail', async () => {
    const mail = { ...(await corpus('plain.eml')), precedence: 'bulk' };
    expect(senderCategory({ known: true, override: null, inThreadHeWrote: false, mail })).toBe(
      'update',
    );
  });

  it('reads a no-reply name in its spellings', async () => {
    const mail = (address: string): ParsedMail => ({ ...base, from: { address } });
    const base = await corpus('plain.eml');
    for (const address of [
      'noreply@x.example',
      'No.Reply@x.example',
      'shop-donotreply@x.example',
      'do_not_reply+1@x.example',
    ]) {
      expect(
        senderCategory({
          known: false,
          override: null,
          inThreadHeWrote: false,
          mail: mail(address),
        }),
      ).toBe('update');
    }
    for (const address of ['noreen@x.example', 'reply@x.example', 'nobuhiko.replyman@x.example']) {
      expect(
        senderCategory({
          known: false,
          override: null,
          inThreadHeWrote: false,
          mail: mail(address),
        }),
      ).toBe('new');
    }
  });
});

describe('a domain that imitates one he knows', () => {
  const known = ['marigold.example', 'arin.example', 'x.test'];

  it.each([
    'billing@rnarigold.example',
    'billing@mar1gold.example',
    'billing@mari-gold.example',
    'billing@marigold.example.verify-login.test',
    'security@arin-example.verify-login.example',
    'billing@m\u0430rigold.example',
  ])('is told apart: %s', (address) => {
    expect(imitatedDomain(address, known)).not.toBeNull();
  });

  // The same name under a country's ending, written so that it is no address in this file.
  const underCountry = `ann@${'marigold.example'}.au`;

  it.each([
    'ann@marigold.example',
    'ann@mail.marigold.example',
    underCountry,
    'ann@marigold.test',
    'ann@other.example',
    // Too short a name to be sure of.
    'ann@x-test.example',
    'ann@ทดสอบ.example',
  ])('is not seen where there is none: %s', (address) => {
    expect(imitatedDomain(address, known)).toBeNull();
  });
});
