import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { folderLabel, mailUnder } from '../../src/ingest/sources.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mail-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const eml = (subject: string) => `Subject: ${subject}\r\n\r\nx\r\n`;
const mbox = (...subjects: string[]) =>
  subjects
    .map((s) => `From a@example.com Tue Dec  1 09:00:00 2026\nSubject: ${s}\n\nx\n\n`)
    .join('');
const put = async (path: string, content: string) => {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), content);
};
const found = async (path: string, options: { label?: string; sent?: boolean } = {}) => {
  const problems: string[] = [];
  const mail: string[] = [];
  for await (const item of mailUnder(join(root, path), options)) {
    if (item.kind === 'problem') problems.push(`${basename(item.file)}: ${item.reason}`);
    if (item.kind !== 'mail') continue;
    const subject = /Subject: (\S+)/.exec(new TextDecoder().decode(item.raw))?.[1];
    mail.push(`${item.folder}|${item.sent ? 'sent' : 'received'}|${subject}`);
  }
  return { mail, problems };
};

describe('mailUnder', () => {
  it('reads sent folders first and Bin and Spam last', async () => {
    await put('Bin/a.eml', eml('bin'));
    await put('Inbox/a.eml', eml('inbox'));
    await put('Junk.mbox', mbox('junk'));
    await put('Sent/a.eml', eml('sent'));
    expect((await found('.')).mail.map((m) => m.split('|')[2])).toEqual([
      'sent',
      'inbox',
      'bin',
      'junk',
    ]);
  });

  it('names every file no mail comes from', async () => {
    await put('takeout.zip', `PK\x03\x04${'x'.repeat(100)}`);
    await put('empty.eml', '');
    await put('empty.mbox', '');
    await put('photo.eml', '\x89PNG\r\n');
    expect(await found('.')).toEqual({
      mail: [],
      problems: [
        'empty.mbox: no mail found in it',
        'takeout.zip: no mail found in it',
        'empty.eml: no mail found in it',
        'photo.eml: no mail found in it',
      ],
    });
    expect((await found('takeout.zip')).problems).toEqual(['takeout.zip: no mail found in it']);
    expect((await found('nowhere')).problems).toEqual([expect.stringContaining('ENOENT')]);
  });

  it('takes an mbox or a mail however it begins', async () => {
    await put('Inbox.mbox', `\ufeff\r\n${mbox('one', 'two')}`);
    await put('Inbox/a.eml', `From a@example.com Tue Dec  1 09:00:00 2026\n${eml('three')}`);
    expect((await found('.')).mail).toEqual([
      'Inbox|received|one',
      'Inbox|received|two',
      'Inbox|received|three',
    ]);
  });

  it('reads folders of files and mbox files, naming each folder', async () => {
    await put('Inbox', mbox('one', 'two'));
    await put('Inbox.sbd/Work.mbox', mbox('three'));
    await put('Sent Items/a.eml', eml('four'));
    await put('Album/Trips.mbox/mbox', mbox('five'));
    await put('Inbox.msf', 'index of the mail client');
    await put('.hidden/b.eml', eml('hidden'));
    await symlink(root, join(root, 'loop'));
    expect(await found('.')).toEqual({
      mail: [
        'Sent Items|sent|four',
        'Album/Trips|received|five',
        'Inbox|received|one',
        'Inbox|received|two',
        'Inbox/Work|received|three',
      ],
      problems: ['Inbox.msf: no mail found in it', 'loop: not a file; links are not followed'],
    });
  });

  it('takes one file, under the folder named or its own', async () => {
    await put('All.mbox', mbox('one'));
    await put('note.eml', eml('two'));
    expect((await found('All.mbox')).mail).toEqual(['All|received|one']);
    expect((await found('All.mbox', { sent: true })).mail).toEqual(['All|sent|one']);
    expect((await found('note.eml')).mail).toEqual(['|received|two']);
    expect((await found('note.eml', { label: 'Sent' })).mail).toEqual(['Sent|sent|two']);
  });
});

describe('when an imported mail was received', () => {
  const times = async (path: string) => {
    const found: Date[] = [];
    for await (const item of mailUnder(join(root, path), {})) {
      if (item.kind === 'mail') found.push(item.receivedAt);
    }
    return found;
  };

  it('is never a time before 1970 or past tomorrow, whatever a header says', async () => {
    const said = ['-100000-01-01T00:00:00Z', 'Mon, 1 Jan 1900 00:00:00 +0000', '+275760-09-13'];
    for (const [i, time] of said.entries()) {
      await put(`c/${i}.eml`, `Received: by a.example;${time}\nSubject: s\n\nx\n`);
    }
    const started = Date.now();
    for (const time of await times('c')) {
      expect(time.getTime()).toBeGreaterThanOrEqual(started);
      expect(time.getTime()).toBeLessThan(started + 60_000);
    }
  });

  it('is what the top Received header says, else the mbox line, and never the Date', async () => {
    await put(
      'a.mbox',
      [
        'From a@example.com Tue Dec  1 09:00:00 2026',
        'Received: from b.example by c.example;',
        ' Wed, 2 Dec 2026 10:00:00 +0000',
        'Received: from a.example by b.example; Mon, 30 Nov 2026 10:00:00 +0000',
        'Date: Mon, 1 Jan 2035 00:00:00 +0000',
        '',
        'x',
        '',
        'From a@example.com Thu Dec  3 09:00:00 2026',
        'Date: Mon, 1 Jan 1990 00:00:00 +0000',
        '',
        'x',
        '',
      ].join('\n'),
    );
    const [first, second] = await times('a.mbox');
    expect(first?.toISOString()).toBe('2026-12-02T10:00:00.000Z');
    expect([second?.getFullYear(), second?.getDate(), second?.getHours()]).toEqual([2026, 3, 9]);
  });

  it('is its place in the files when nothing says, and never later than now', async () => {
    await put('b/1.eml', 'Date: Mon, 1 Jan 2035 00:00:00 +0000\n\nx\n');
    await put('b/2.eml', 'Date: Mon, 1 Jan 1990 00:00:00 +0000\n\nx\n');
    await put('b/3.eml', 'Received: x; Mon, 1 Jan 2035 00:00:00 +0000\n\nx\n');
    const started = Date.now();
    const [one, two, three] = (await times('b')).map((time) => time.getTime());
    expect(two).toBeGreaterThan(one as number);
    expect(one).toBeGreaterThanOrEqual(started);
    expect(three).toBeLessThan(started + 60_000);
  });
});

describe('folderLabel', () => {
  it('maps the folders every mail program has, and keeps other names', () => {
    expect(folderLabel('INBOX')).toEqual({ system: 'inbox' });
    for (const name of ['Junk', 'spam']) expect(folderLabel(name)).toEqual({ system: 'junk' });
    for (const name of ['Trash', 'Bin', 'Deleted Items']) {
      expect(folderLabel(name)).toEqual({ system: 'trash' });
    }
    for (const name of ['', 'Sent', 'Sent Messages', 'ส่งแล้ว', 'Archive', 'All Mail']) {
      expect(folderLabel(name), name).toBeNull();
    }
    expect(folderLabel('Inbox/Work')).toEqual({ name: 'Inbox/Work' });
    expect(folderLabel('ใบเสร็จ')).toEqual({ name: 'ใบเสร็จ' });
    expect(folderLabel('x'.repeat(500))).toEqual({ name: 'x'.repeat(200) });
  });
});
