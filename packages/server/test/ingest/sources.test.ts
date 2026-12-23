import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const skipped: string[] = [];
  const mail: string[] = [];
  for await (const source of mailUnder(join(root, path), options, (file) => skipped.push(file))) {
    const subject = /Subject: (\S+)/.exec(new TextDecoder().decode(source.raw))?.[1];
    mail.push(`${source.folder}|${source.sent ? 'sent' : 'received'}|${subject}`);
  }
  return { mail, skipped: skipped.length };
};

describe('mailUnder', () => {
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
        'Album/Trips|received|five',
        'Inbox|received|one',
        'Inbox|received|two',
        'Inbox/Work|received|three',
        'Sent Items|sent|four',
      ],
      skipped: 2,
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
    for await (const source of mailUnder(join(root, path), {}, () => {})) {
      found.push(source.receivedAt);
    }
    return found;
  };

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
    expect(three).toBeLessThanOrEqual(Date.now());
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
