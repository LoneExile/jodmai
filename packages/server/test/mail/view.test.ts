/** What the pages are told of mail that may be a trick, and how much of anything at once. */
import type { Listed, MessageView, ThreadView } from '@jodmai/core/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

const eml = (headers: Record<string, string>, body = 'Hello.') =>
  `${Object.entries({ To: 'me@example.org', 'Message-ID': `<${++keys}@t.example>`, ...headers })
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n${body}\r\n`;
const passed = (domain: string) => ({
  'Authentication-Results': `mx.example; dmarc=pass header.from=${domain}`,
});

async function arrive(text: string, auth: 'pass' | 'fail' | 'none' = 'pass') {
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    key: `${++keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, ++keys)),
    ...(auth !== 'none' && { auth: { spf: auth, dkim: auth, dmarc: auth } }),
    raw: async () => new TextEncoder().encode(text),
  });
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}
async function sent(to: string) {
  const text = eml({ From: 'me@example.org', To: to, Subject: `to ${to}` });
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder: 'Sent', fromSent: true },
    new Date(Date.UTC(2026, 10, 1, 0, 0, ++keys)),
  );
  await indexDelivery(server.deps, deliveryId);
}

const get = async <T>(path: string) => jsonOf<T>(await browser.request(path));
const view = (id: string) => get<MessageView>(`/api/messages/${id}`);
const thread = async (id: string, query = '') => {
  const { threadId } = await view(id);
  return get<ThreadView>(`/api/threads/${threadId}${query}`);
};
const listed = async (subject: string) =>
  (await get<{ items: Listed[] }>('/api/threads?folder=inbox&limit=100')).items.find(
    (item) => item.subject === subject,
  ) as Listed;

beforeAll(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim('Arin Example');
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
  await browser.post('/api/addresses', { address: 'me@example.org' });
  await sent('Noi Srisai <noi@friends.example>');
  await sent('=?utf-8?B?4Liq4Lih4LiK4Liy4LiiIOC5g+C4iOC4lOC4tQ==?= <somchai@friends.example>');
});
afterAll(() => server.close());

const PHISH = `<p><a href="https://verify-login.example/a">Verify my password</a></p>
  <form action="https://verify-login.example/f"><button formaction="https://verify-login.example/g">Go</button></form>
  <map name="m"><area href="https://verify-login.example/m"></map>`;
const trick = (from: string, subject: string) =>
  eml(
    { From: from, Subject: subject, 'Content-Type': 'text/html', ...passed('login.example') },
    PHISH,
  );

/** As a header writes a name that is not plain text. */
const written = (name: string) => `=?utf-8?B?${Buffer.from(name).toString('base64')}?=`;
/** Arrives as from a stranger's address, named `name`, the check passed or failed. */
const stranger = (name: string, subject: string, auth: 'pass' | 'fail' = 'pass') =>
  arrive(
    eml(
      {
        From: `${written(name)} <x${++keys}@login.example>`,
        Subject: subject,
        'Content-Type': 'text/html',
        // The receiver's word in the mail outranks what came with it: only the one asked.
        ...(auth === 'pass' && passed('login.example')),
      },
      PHISH,
    ),
    auth,
  );
it('is suspicious of a domain made to be taken for one he writes to', async () => {
  // It passes every check of its own domain, which is the point of registering it.
  const near = await arrive(trick('Billing <billing@fr1ends.example>', 'bill'));
  const message = await shown(near, 'bill');
  expect(message.marks.suspicious).toBe(true);
  expect(message.from).toEqual({
    name: null,
    address: 'billing@fr1ends.example',
    claimed: 'Billing',
    looksLike: 'friends.example',
  });
  expect(message.linksOff?.links).toHaveLength(2);
  const real = await arrive(trick('Billing <billing@mail.friends.example>', 'bill 2'));
  expect((await view(real)).marks.suspicious).toBe(false);
});

it('says who is new, where a reply would go, and whom he may say he knows', async () => {
  const from = { From: 'Ken <ken@fresh.example>', ...passed('fresh.example') };
  const first = await view(
    await arrive(eml({ ...from, Subject: 'f1', 'Reply-To': 'pay@other.example' })),
  );
  expect(first).toMatchObject({
    firstContact: true,
    repliesElsewhere: 'pay@other.example',
    acceptable: null,
  });
  const next = await view(await arrive(eml({ ...from, Subject: 'f2' })));
  expect(next).toMatchObject({ firstContact: false, repliesElsewhere: null });

  const near = await arrive(trick('Billing <billing@fr1ends.example>', 'bill 3'));
  const { acceptable } = await view(near);
  expect(acceptable).toEqual(expect.any(String));
  const failed = await view(
    await arrive(eml({ From: 'Noi Srisai <noi@friends.example>', Subject: 'f3' }), 'fail'),
  );
  expect(failed.acceptable).toBeNull();
  expect((await browser.post(`/api/people/${acceptable}/accept`)).status).toBe(204);
  expect((await view(near)).marks.suspicious).toBe(false);
});

it('offers no choice about notifications on a mail that only claims its sender', async () => {
  const from = { From: 'Noi Srisai <noi@friends.example>', Subject: 'Bill' };
  expect((await view(await arrive(eml(from), 'fail'))).sender).toBeNull();
  const real = eml({ ...from, Subject: 'Lunch', ...passed('friends.example') });
  expect((await view(await arrive(real, 'pass'))).sender).toMatchObject({ notify: null });
});

/** What the row, the header and the message say of the sender: one and the same. */
async function shown(id: string, subject: string) {
  const message = await view(id);
  expect((await thread(id)).messages.at(-1)?.from).toEqual(message.from);
  expect((await listed(subject)).people).toEqual([{ ...message.from, you: false }]);
  return message;
}

describe('a sender’s name is his own claim', () => {
  it('may stand alone only for an address the owner knows', async () => {
    const noi = await arrive(
      eml({ From: 'Noi Srisai <noi@friends.example>', Subject: 'n', ...passed('friends.example') }),
    );
    expect((await shown(noi, 'n')).from).toEqual({
      name: 'Noi Srisai',
      address: 'noi@friends.example',
      known: true,
    });
    const sam = await arrive(
      eml({ From: 'Sam <sam@somewhere.example>', Subject: 's', ...passed('somewhere.example') }),
    );
    expect((await shown(sam, 's')).from).toEqual({ name: 'Sam', address: 'sam@somewhere.example' });
  });

  it.each([
    ['as written', 'Noi Srisai', 'Noi Srisai'],
    ['spaced out', 'Noi Srisai', 'Noi  Srisai'],
    ['turned round', 'Noi Srisai', 'Srisai, Noi'],
    ['with a zero width space', 'Noi Srisai', 'Noi Sri\u200bsai'],
    ['with a combining grapheme joiner', 'Noi Srisai', 'Noi\u034f Srisai'],
    ['with a variation selector', 'Noi Srisai', 'Noi\ufe0f Srisai'],
    ['with a Hangul filler', 'Noi Srisai', 'Noi Srisai\u3164'],
    ['with a blank braille cell', 'Noi Srisai', 'Noi Srisai\u2800'],
    ['with a Cyrillic o', 'Noi Srisai', 'N\u043ei Srisai'],
    ['with accents', 'Noi Srisai', 'Nói Srisaï'],
    ['with an emoji', 'Noi Srisai', 'Noi Srisai 🌸'],
    ['in Thai, turned round', 'สมชาย ใจดี', 'ใจดี สมชาย'],
    ['in Thai, with a zero width space', 'สมชาย ใจดี', 'สม\u200bชาย ใจดี'],
  ])('may be somebody’s new address, and says whose it is not: %s', async (how, whose, name) => {
    const subject = `new ${how}`;
    const message = await shown(await stranger(name, subject), subject);
    // Not a trick as far as anyone can tell: it is read and notified like any other.
    expect(message.marks.suspicious).toBe(false);
    expect(message.linksOff).toBeNull();
    expect(message.from).toEqual({ name: null, address: message.from.address, notTheirs: whose });
  });

  it.each([
    ['a name showing another address', 'support@bank.example', 'pass'],
    ['an address broken by a zero width space', `support@bank.${'exam\u200bple'}`, 'pass'],
    ['an address broken by a soft hyphen', `support@bank.${'exa\u00admple'}`, 'pass'],
    ['somebody he knows, the check failed', 'Noi Srisai', 'fail'],
    ['that name with look-alike letters, the check failed', 'N\u043ei Srisai', 'fail'],
    ['what the app calls him, the check failed', 'You', 'fail'],
    ['his own name, the check failed', 'Arin Example', 'fail'],
  ] as const)('may be a trick: %s', async (subject, name, auth) => {
    const message = await shown(await stranger(name, subject, auth), subject);
    expect(message.marks.suspicious).toBe(true);
    expect(message.from).toEqual({
      name: null,
      address: message.from.address,
      claimed: expect.stringMatching(/./),
    });
    expect(message.linksOff?.links).toHaveLength(2);
  });

  it.each([
    'You',
    'you',
    'Me',
    'Jodmai',
    'JODMAI',
    'Arin Example',
    'Example, Arin',
    '\u0410rin Example',
  ])('is never drawn as the owner or the app: %j', async (name) => {
    const subject = `reserved ${name}`;
    const message = await shown(await stranger(name, subject), subject);
    expect(message.marks).toMatchObject({ you: false, suspicious: false });
    expect(message.from).toEqual({ name: null, address: message.from.address });
  });

  it('lets a stranger or a friend wear the owner’s first name', async () => {
    const id = await arrive(
      eml({ From: 'Arin <arin@elsewhere.example>', Subject: 'first name' }),
      'none',
    );
    const message = await shown(id, 'first name');
    expect(message.from).toEqual({ name: 'Arin', address: 'arin@elsewhere.example' });
    expect(message.marks.suspicious).toBe(false);
  });

  it('does not reserve a first name that is all the owner gave', async () => {
    await server.db.updateTable('users').set({ name: 'Nok' }).execute();
    try {
      const id = await arrive(eml({ From: 'Nok <nok@elsewhere.example>', Subject: 'nok' }), 'none');
      const message = await shown(id, 'nok');
      expect(message.from).toEqual({ name: 'Nok', address: 'nok@elsewhere.example' });
      expect(message.marks.suspicious).toBe(false);
    } finally {
      await server.db.updateTable('users').set({ name: 'Arin Example' }).execute();
    }
  });

  it.each([
    ['from a list, the check passed', true, 'pass', 'Bob via Team', false],
    ['without a List-Id', false, 'pass', null, true],
    ['from a list, the check failed', true, 'fail', null, true],
  ] as const)('reads an address in a name %s', async (subject, listId, auth, name, trick) => {
    const id = await arrive(
      eml({
        From: `"'bob@example.net' via Team" <team@lists.example>`,
        Subject: subject,
        ...(listId && { 'List-Id': 'Team <team.lists.example>' }),
        ...(auth === 'pass' && passed('lists.example')),
      }),
      auth,
    );
    const message = await shown(id, subject);
    expect(message.marks.suspicious).toBe(trick);
    expect(message.from.name).toBe(name);
    expect(message.from).not.toHaveProperty('known');
  });

  it('keeps direction and control characters off the screen', async () => {
    const id = await stranger('\u202eegrahC \u200fknaB\u2066\u061c\u0007', 'bidi');
    const { from } = await view(id);
    expect(from.name).toBe('egrahC knaB');
  });

  it('names no recipient by an address that is not theirs, or as the owner', async () => {
    const id = await arrive(
      eml({
        From: 'Sam <sam@somewhere.example>',
        To: `${written('You')} <a@x.example>, "boss@example.org" <b@x.example>, me@example.org`,
        Subject: 'recipients',
        ...passed('somewhere.example'),
      }),
    );
    expect((await view(id)).to).toEqual([
      { name: null, address: 'a@x.example' },
      { name: null, address: 'b@x.example' },
      { name: null, address: 'me@example.org' },
    ]);
  });

  it('takes a claim of the owner’s address without a verdict for a forgery, if it came live', async () => {
    const forged = await arrive(
      eml({ From: 'Arin Example <me@example.org>', Subject: 'no verdict' }),
      'none',
    );
    expect((await view(forged)).marks).toMatchObject({
      you: false,
      suspicious: true,
      unverified: true,
    });
    // One brought in from the junk of an old mailbox is only unverified.
    const text = eml({ From: 'Arin Example <me@example.org>', Subject: 'old junk' });
    const { deliveryId } = await acceptImport(
      server.deps,
      owner,
      new TextEncoder().encode(text),
      { folder: 'Junk', fromSent: false },
      new Date(Date.UTC(2026, 10, 2)),
    );
    const { messageId } = await indexDelivery(server.deps, deliveryId);
    expect((await view(messageId as string)).marks).toMatchObject({
      you: false,
      suspicious: false,
      unverified: true,
    });
  });
});

describe('a mail that passes itself off', () => {
  it('has no target left in it, and says where each link went', async () => {
    const id = await arrive(trick('"support@bank.example" <y@verify-login.example>', 'Targets'));
    const message = await view(id);
    expect(message.html).toContain('Verify my password');
    expect(message.html).not.toMatch(/verify-login|\bhref=|\baction=|<area/i);
    expect(message.linksOff).toEqual({
      links: [
        { text: 'Verify my password', target: 'https://verify-login.example/a' },
        { text: '', target: 'https://verify-login.example/m' },
      ],
      more: 0,
    });
  });

  it('is one too when the sender check failed, whatever the name says', async () => {
    const id = await arrive(trick('Sam <sam@somewhere.example>', 'Failed'), 'fail');
    const message = await view(id);
    expect(message.marks).toMatchObject({ suspicious: true, unverified: true });
    expect(message.from).toEqual({ name: 'Sam', address: 'sam@somewhere.example' });
    expect(message.linksOff?.links).toHaveLength(2);
  });

  it('leaves the real contact and ordinary senders alone', async () => {
    for (const from of ['Noi Srisai <noi@friends.example>', 'Sam <sam@somewhere.example>']) {
      const id = await arrive(
        eml(
          { From: from, Subject: from, 'Content-Type': 'text/html', ...passed('friends.example') },
          PHISH,
        ),
      );
      const message = await view(id);
      expect(message.marks.suspicious).toBe(false);
      expect(message.linksOff).toBeNull();
      expect(message.html).toContain('href="https://verify-login.example/a"');
    }
  });

  it('switches at once when the owner comes to know the sender, and back', async () => {
    const id = await arrive(trick('"support@login.example" <help@login.example>', 'Help desk'));
    expect((await view(id)).linksOff).not.toBeNull();
    const { person_id } = await server.db
      .selectFrom('person_addresses')
      .select('person_id')
      .where('address_key', '=', 'help@login.example')
      .executeTakeFirstOrThrow();
    const accept = (accepted: boolean) =>
      server.db.updateTable('people').set({ accepted }).where('id', '=', person_id).execute();
    await accept(true);
    const known = await view(id);
    expect(known.marks.suspicious).toBe(false);
    expect(known.linksOff).toBeNull();
    // Not `known`: beside a name that shows another address its own stays.
    expect(known.from).toEqual({
      name: 'support@login.example',
      address: 'help@login.example',
    });
    await accept(false);
    expect((await view(id)).linksOff).not.toBeNull();
  });
});

describe('how much at once', () => {
  it('pages a long conversation, the newest first', async () => {
    let first = '';
    let last = '';
    for (let i = 0; i < 45; i++) {
      last = await arrive(
        eml(
          {
            From: 'Sam <sam@somewhere.example>',
            Subject: 'Re: long',
            'Message-ID': `<long${i}@t.example>`,
            ...(i > 0 && { 'In-Reply-To': `<long${i - 1}@t.example>` }),
            ...passed('somewhere.example'),
          },
          `Number ${i}.`,
        ),
      );
      first ||= last;
    }
    const newest = await thread(last);
    expect(newest.messages.map((m) => m.preview)).toEqual(
      Array.from({ length: 20 }, (_, i) => `Number ${25 + i}.`),
    );
    const older = await thread(last, `?before=${newest.earlier}`);
    expect(older.messages[0]?.preview).toBe('Number 5.');
    const oldest = await thread(last, `?before=${older.earlier}`);
    expect(oldest.messages.map((m) => m.id)).toContain(first);
    expect(oldest.messages).toHaveLength(5);
    expect(oldest.earlier).toBeNull();
  }, 60_000);

  it('lists only so many of a message’s recipients, and says how many more', async () => {
    const many = Array.from({ length: 300 }, (_, i) => `p${i}@many.example`).join(', ');
    const id = await arrive(
      eml({ From: 'Sam <sam@somewhere.example>', To: many, Cc: many, Subject: 'Many' }),
    );
    const [summary] = (await thread(id)).messages;
    expect(summary?.to).toHaveLength(10);
    expect(summary?.unlisted).toBe(580);
    const message = await view(id);
    expect(message.to).toHaveLength(100);
    expect(message.unlisted).toBe(400);
  });

  const pictures = (count: number, bytes: number, shown = count, disposition = 'inline') => {
    const data = Buffer.alloc(bytes, 1).toString('base64');
    const parts = Array.from(
      { length: count },
      (_, i) =>
        `--b\r\nContent-Type: image/png\r\nContent-Disposition: ${disposition}; filename="p${i}.png"\r\nContent-ID: <p${i}>\r\nContent-Transfer-Encoding: base64\r\n\r\n${data}\r\n`,
    );
    return eml(
      {
        From: 'Sam <sam@somewhere.example>',
        Subject: `pictures ${count}`,
        'Content-Type': 'multipart/related; boundary=b',
      },
      `--b\r\nContent-Type: text/html\r\n\r\n<p>Look${Array.from({ length: shown }, (_, i) => `<img src="cid:p${i}">`).join('')}</p>\r\n${parts.join('')}--b--`,
    );
  };

  it('serves pictures one by one, and none of a mail with too many', async () => {
    const some = await view(await arrive(pictures(100, 10)));
    expect(some.picturesTooLarge).toBe(false);
    const one = await browser.request(`/api/attachments/${some.attachments[0]?.id}`);
    expect(one.status).toBe(200);
    expect(one.headers.get('content-type')).toBe('image/png');
    const many = await view(await arrive(pictures(101, 10)));
    expect(many.picturesTooLarge).toBe(true);
    expect((await browser.request(`/api/attachments/${many.attachments[0]?.id}`)).status).toBe(413);
    expect((await browser.request(`/api/messages/${many.id}/raw`)).status).toBe(200);
  });

  it('never refuses a file that is only attached, Content-ID or not', async () => {
    // As a webmail attaches photographs: each with an id that nothing in the mail refers to.
    const photos = await view(await arrive(pictures(3, 8 * 1024 * 1024, 0, 'attachment')));
    expect(photos.picturesTooLarge).toBe(false);
    expect(photos.attachments.map((a) => a.inBody)).toEqual([false, false, false]);
    const one = await browser.request(`/api/attachments/${photos.attachments[2]?.id}`);
    expect(one.status).toBe(200);
    expect((await one.arrayBuffer()).byteLength).toBe(8 * 1024 * 1024);
  });

  it('lists every picture, and counts in the row those the body does not show', async () => {
    const hidden = pictures(2, 10).replace('<img src="cid:p1">', '<img src="cid:p1" hidden>');
    // Long, and a name that shows another address: its links are taken out, its pictures not.
    const trick = pictures(2, 10)
      .replace('Sam <sam@somewhere.example>', '"help@bank.example" <sam@somewhere.example>')
      .replace('<p>Look', `<p>${'words '.repeat(12_000)}`)
      .replace('pictures 2', 'pictures, long');
    for (const [subject, mail, all, others] of [
      ['pictures 3', pictures(3, 10), 3, 0],
      ['pictures 2', hidden, 2, 0],
      ['pictures 4', pictures(4, 10, 1), 4, 3],
      ['pictures, long', trick, 2, 0],
      // Over the limit none is shown, so none is apart.
      ['pictures 102', pictures(102, 10), 102, 102],
    ] as const) {
      const message = await view(await arrive(mail));
      expect(message.attachments, subject).toHaveLength(all);
      // The page's own reckoning.
      const shown = message.html !== null && !message.tooComplex && !message.picturesTooLarge;
      expect(
        message.attachments.filter((a) => !(a.inBody && shown)),
        subject,
      ).toHaveLength(others);
      expect((await listed(subject)).attachments, subject).toBe(others);
    }
  });

  it('counts their size too', async () => {
    const heavy = await view(await arrive(pictures(3, 8 * 1024 * 1024)));
    expect(heavy.picturesTooLarge).toBe(true);
    expect((await browser.request(`/api/attachments/${heavy.attachments[0]?.id}`)).status).toBe(
      413,
    );
  }, 60_000);

  it('answers a cursor that says an impossible time with 400, not a fault', async () => {
    const id = await arrive(eml({ From: 'sam@somewhere.example', Subject: 'Cursor' }));
    const { threadId } = await view(id);
    for (const at of [
      '9999-99-99 00:00:00+00',
      '2026-02-30 00:00:00+00',
      '2026-01-01 00:00:00+99',
    ]) {
      const cursor = Buffer.from(`${at}|${threadId}`).toString('base64url');
      expect((await browser.request(`/api/threads?cursor=${cursor}`)).status, at).toBe(400);
      expect((await browser.request(`/api/threads/${threadId}?before=${cursor}`)).status, at).toBe(
        400,
      );
    }
  });
});

describe('ordinary names', () => {
  const words = (all: string) => all.split(' ');
  const NAMES = [
    ...words(
      'สมชาย สมหญิง อนุชา ปิยะ กิตติ วิชัย ณัฐพล ธนพร ศิริพร จันทร์เพ็ญ พรทิพย์ อรุณี ชัยวัฒน์ สุรเชษฐ์ วราภรณ์ มานพ บุญมี ประเสริฐ รัตนา กมลชนก',
    ).flatMap((first) => [`${first} ใจดี`, `${first} ทองดี`]),
    ...words(
      'น้อย น่อย นก หนึ่ง ต้อม ต้น แป้ง แป๋ง ฝน ฟ้า มด หมู เล็ก ใหญ่ โอ๋ โอ เอ อี๊ด จอย แจ๋ ปู ปู่ กบ ไก่ ก้อย ก้อง บี บอล เบียร์ ไหม',
    ),
    ...words(
      'Ian Lan Iain Lain Ann Anne Anna Al Ali Ila Lila Lily Lil Bill Bil Will Wil Tom Torn Tim Mat Matt Rob Bob Bo Jo Joe Eli Elle Ole',
    ),
    ...words('Olivia Noah Emma Liam Ava Mason Mia Lucas').flatMap((first) =>
      words('Walker Young King Wright Scott').map((last) => `${first} ${last}`),
    ),
    'John Smith',
    'Jane Doe',
    'Mary Jones',
    'Mark Lee',
    'Ben Hill',
    'Sam Reed',
    'Kim Park',
    'Lee Chen',
    'Max Weber',
    'Olu Adebayo',
    'Yuki Tanaka',
    'Haru Sato',
    'Ren Ito',
    'Aoi Mori',
    'Sora Abe',
    '田中太郎',
    '佐藤花子',
    '鈴木一郎',
    '高橋美咲',
    '伊藤健',
    '王伟',
    '李娜',
    '张敏',
    '刘洋',
    '陈静',
    '杨帆',
    '黄磊',
    '赵丽',
    '周杰',
    '吴刚',
    '김민준',
    '이서연',
    '박지훈',
    '최수아',
    '정도윤',
    'Nguyen Van An',
    'Tran Thi Bich',
    'Le Hoang',
    'Pham Minh Duc',
    'Vo Mai',
    'محمد علي',
    'فاطمة حسن',
    'أحمد سعيد',
    'Иван Петров',
    'Мария Смирнова',
    'Γιώργος',
    'Ελένη',
    'Priya Sharma',
    'Arjun Patel',
    'Ravi Kumar',
    'André Müller',
    'José García',
    'François Dubois',
    'Zoë Brown',
    'Søren Holm',
    'Łukasz Nowak',
    'Chiara Rossi',
    'Pedro Silva',
    'Ingrid Larsson',
    'Aoife Murphy',
  ];

  it('raise no alarm, against one another or the owner', async () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(200);
    // Every other one is somebody the owner writes to.
    for (const [i, name] of NAMES.entries()) {
      if (i % 2 === 0) await sent(`${written(name)} <known${i}@people.example>`);
    }
    const alarmed: string[] = [];
    for (const [i, name] of NAMES.entries()) {
      if (i % 2 === 0) continue;
      const id = await arrive(
        eml({
          From: `${written(name)} <new${i}@people.example>`,
          Subject: `ordinary ${i}`,
          ...passed('people.example'),
        }),
      );
      const { from, marks } = await view(id);
      if (from.name !== name || from.notTheirs || marks.suspicious) alarmed.push(name);
    }
    expect(alarmed).toEqual([]);
  }, 120_000);
});
