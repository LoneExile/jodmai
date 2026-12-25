import { type ChatInput, type ChatRef, chatFor, laneFor } from '@jodmai/core/chat';
import type { ParsedMail } from '@jodmai/core/types';
import { describe, expect, it } from 'vitest';

const ME = new Set(['arin@arin.example', 'shop@arin.example']);
const KNOWN = new Set(['noi@example.com', 'theo@example.com']);
/** One person a mailbox, known if the owner has written to it. */
const personFor = (key: string) => ({ id: `p:${key.split('@')[0]}`, known: KNOWN.has(key) });

const at = (...addresses: string[]) => addresses.map((address) => ({ address }));
const mail = (over: Partial<ParsedMail> = {}): ParsedMail => ({
  messageId: 'm@example.com',
  inReplyTo: [],
  references: [],
  from: { address: 'noi@example.com' },
  replyTo: [],
  to: at('arin@arin.example'),
  cc: [],
  bcc: [],
  subject: 'Hi',
  date: null,
  dateText: null,
  text: 'Hello',
  html: null,
  tooComplex: false,
  parts: [],
  listId: null,
  listPost: null,
  listUnsubscribe: false,
  precedence: null,
  autoSubmitted: null,
  authResults: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  ...over,
});

const chat = (over: Partial<ChatInput> = {}) =>
  chatFor({
    direction: 'in',
    mail: mail(),
    authentic: true,
    newcomer: false,
    me: ME,
    personFor,
    threadChat: null,
    inThreadHeWrote: false,
    ...over,
  });
const written = (m: Partial<ParsedMail>, over: Partial<ChatInput> = {}) =>
  chat({ direction: 'out', mail: mail({ from: { address: 'arin@arin.example' }, ...m }), ...over });

const trip: ChatRef = { key: 'talk:p:noi,p:theo', kind: 'group', memberIds: ['p:noi', 'p:theo'] };

describe('which conversation a mail is in', () => {
  it('keeps a forged mail in the name of a friend or of the owner apart', () => {
    for (const from of [
      'noi@example.com',
      'shop@arin.example',
      'Noi@Example.com',
      'Shop+x@arin.example',
    ]) {
      const forged = chat({ mail: mail({ from: { address: from } }), authentic: false });
      expect(forged.kind, from).toBe('unverified');
      expect(forged.key).toBe(`unverified:${from.toLowerCase()}`);
      expect(forged.memberIds).toEqual([]);
    }
    // Even inside the friend's own thread.
    expect(chat({ authentic: false, threadChat: trip }).kind).toBe('unverified');
    // A stranger failing the check claims to be nobody he knows: it falls where it would.
    const stranger = mail({ from: { address: 'eve@evil.test' } });
    expect(chat({ mail: stranger, authentic: false }).key).toBe('talk:p:eve');
  });

  it('moves a reply addressed to him alone, out of a thread with more people, to the two of them', () => {
    const side = chat({ threadChat: trip });
    expect(side).toMatchObject({ key: 'talk:p:noi', kind: 'direct', memberIds: ['p:noi'] });
  });

  it('keeps a private answer private, however it is addressed', () => {
    const ways = [
      { to: at('arin@arin.example'), cc: at('noi@example.com') },
      { to: at('noi@example.com'), bcc: at('arin@arin.example') },
      { to: [] },
    ];
    for (const way of ways) {
      expect(chat({ mail: mail(way), threadChat: trip }).key, JSON.stringify(way)).toBe(
        'talk:p:noi',
      );
    }
    // In a thread that began between him and one of them, a third's answer is the third's.
    const two: ChatRef = { key: 'talk:p:noi', kind: 'direct', memberIds: ['p:noi'] };
    const third = mail({ from: { address: 'theo@example.com' } });
    expect(chat({ mail: third, threadChat: two }).key).toBe('talk:p:theo');
    expect(written({ to: at('theo@example.com') }, { threadChat: two }).key).toBe('talk:p:theo');
    expect(written({ to: at('noi@example.com') }, { threadChat: two }).key).toBe(two.key);
  });

  it('keeps his answer to a list in the list, and one to a member between the two', () => {
    const post = chat({
      mail: mail({
        listId: 'garden.lists.example',
        to: at('garden@lists.example'),
        from: { address: 'kanya@example.com' },
      }),
    });
    expect(written({ to: at('garden@lists.example') }, { threadChat: post }).key).toBe(post.key);
    expect(written({ to: at('kanya@example.com') }, { threadChat: post }).key).toBe('talk:p:kanya');
    const aside = mail({ from: { address: 'kanya@example.com' } });
    expect(chat({ mail: aside, threadChat: post }).key).toBe('talk:p:kanya');
  });

  it('keeps what passes with a member a post also named between the two', () => {
    const post = chat({
      mail: mail({
        listId: 'garden.lists.example',
        listPost: '<mailto:garden@lists.example>',
        to: at('garden@lists.example'),
        cc: at('theo@example.com'),
        from: { address: 'kanya@example.com' },
      }),
    });
    const aside = mail({ from: { address: 'theo@example.com' } });
    expect(chat({ mail: aside, threadChat: post }).key).toBe('talk:p:theo');
    expect(written({ to: at('theo@example.com') }, { threadChat: post }).key).toBe('talk:p:theo');
    expect(written({ to: at('garden@lists.example') }, { threadChat: post }).key).toBe(post.key);
  });

  it('keeps what he writes to one of a group between the two of them', () => {
    expect(written({ to: at('noi@example.com') }, { threadChat: trip }).key).toBe('talk:p:noi');
    expect(written({ to: [], bcc: at('theo@example.com') }, { threadChat: trip }).key).toBe(
      'talk:p:theo',
    );
  });

  it('leaves a mail of a thread in the thread’s conversation, whoever is added or dropped', () => {
    const added = mail({ to: at('arin@arin.example', 'theo@example.com', 'mali@example.com') });
    expect(chat({ mail: added, threadChat: trip }).key).toBe(trip.key);
    const dropped = written(
      { to: at('noi@example.com', 'mali@example.com') },
      { threadChat: trip },
    );
    expect(dropped.key).toBe(trip.key);
    const two: ChatRef = { key: 'talk:p:noi', kind: 'direct', memberIds: ['p:noi'] };
    expect(chat({ threadChat: two }).key).toBe(two.key);
    // An automatic answer to what he wrote stays where he wrote it.
    const away = mail({ autoSubmitted: 'auto-replied' });
    expect(chat({ mail: away, threadChat: two, inThreadHeWrote: true }).key).toBe(two.key);
  });

  it('gives somebody who takes no part in a thread an entry of their own under New', () => {
    for (const from of ['eve@evil.test', 'theo@example.com']) {
      const late = chat({
        mail: mail({ from: { address: from } }),
        newcomer: true,
        threadChat: trip,
      });
      expect(late.kind).toBe('newcomer');
      expect(late.key).toBe(`new:p:${from.split('@')[0]}`);
      expect(laneFor({ kind: late.kind, anyKnown: true, override: 'people' })).toBe('new');
    }
  });

  it('leaves a list its own posters, though a stranger stays apart in a thread of others', () => {
    const post = mail({ listId: 'garden.lists.example', from: { address: 'eve@evil.test' } });
    expect(chat({ mail: post, newcomer: true }).kind).toBe('list');
    expect(chat({ mail: post, newcomer: true, threadChat: trip }).kind).toBe('newcomer');
  });

  it('makes one conversation of each list', () => {
    const post = mail({
      listId: 'garden.lists.example',
      to: at('garden@lists.example'),
      from: { address: 'kanya@example.com' },
    });
    expect(chat({ mail: post })).toMatchObject({
      key: 'list:garden.lists.example',
      kind: 'list',
      blindCopied: false,
    });
  });

  it('makes one of each sender of bulk or automatic mail, unless he has written in the thread', () => {
    for (const over of [
      { listUnsubscribe: true },
      { autoSubmitted: 'auto-generated' },
      { precedence: 'bulk' },
      { from: { address: 'no-reply@shop.example' } },
      { from: { address: 'DoNotReply+77@shop.example' } },
      { from: { address: 'notifications@shop.example' } },
      { from: { address: 'mailer-daemon@shop.example' } },
      { from: { address: 'postmaster@shop.example' } },
    ]) {
      const bulk = chat({ mail: mail(over) });
      expect(bulk.kind, JSON.stringify(over)).toBe('update');
      expect(bulk.key.startsWith('upd:p:')).toBe(true);
    }
    expect(chat({ mail: mail({ precedence: 'bulk' }), inThreadHeWrote: true }).kind).toBe('direct');
    expect(chat({ mail: mail({ from: { address: 'nora.notify@example.com' } }) }).kind).toBe(
      'direct',
    );
  });

  it('puts a mail that blind-copied him with its sender alone', () => {
    const blind = mail({ to: at('theo@example.com', 'mali@example.com') });
    expect(chat({ mail: blind })).toMatchObject({ key: 'talk:p:noi', blindCopied: true });
    expect(chat().blindCopied).toBe(false);
  });

  it('keeps what he sent to two or more in Bcc alone as a blind one', () => {
    const hidden = written({ to: [], bcc: at('theo@example.com', 'noi@example.com') });
    expect(hidden).toMatchObject({ key: 'bcc:p:noi,p:theo', kind: 'blind' });
    expect(written({ to: [], bcc: at('theo@example.com') }).key).toBe('talk:p:theo');
  });

  it('keeps mail between him and himself as notes', () => {
    expect(written({ to: at('arin+list@arin.example') })).toMatchObject({
      key: 'self',
      kind: 'self',
      memberIds: [],
    });
    const own = mail({ from: { address: 'shop@arin.example' } });
    expect(chat({ mail: own }).key).toBe('self');
  });

  it('makes everything else one with the other participants, however they were addressed', () => {
    expect(chat()).toMatchObject({ key: 'talk:p:noi', kind: 'direct', memberIds: ['p:noi'] });
    const group = mail({
      to: at('arin+trip@arin.example', 'theo@example.com'),
      cc: at('NOI@example.com', 'shop@arin.example'),
    });
    expect(chat({ mail: group })).toMatchObject({
      key: 'talk:p:noi,p:theo',
      kind: 'group',
      memberIds: ['p:noi', 'p:theo'],
    });
    // The same people, written to by him.
    expect(written({ to: at('theo@example.com'), cc: at('noi@example.com') }).key).toBe(
      'talk:p:noi,p:theo',
    );
  });

  it('keeps a mail that names no sender among the unverified', () => {
    expect(chat({ mail: mail({ from: null }) })).toMatchObject({
      key: 'unverified:',
      kind: 'unverified',
    });
  });
});

describe('which tab a conversation is in', () => {
  it('follows its kind, what he knows, and where he moved it', () => {
    const lane = (kind: ChatRef['kind'], anyKnown = false, override: 'people' | null = null) =>
      laneFor({ kind, anyKnown, override });
    expect(lane('list', true)).toBe('updates');
    expect(lane('update', true)).toBe('updates');
    expect(lane('direct')).toBe('new');
    expect(lane('group', true)).toBe('people');
    expect(lane('self')).toBe('people');
    expect(lane('blind')).toBe('people');
    expect(lane('update', false, 'people')).toBe('people');
    expect(laneFor({ kind: 'direct', anyKnown: true, override: 'updates' })).toBe('updates');
  });

  it('never moves an unverified one out of New', () => {
    expect(laneFor({ kind: 'unverified', anyKnown: true, override: 'people' })).toBe('new');
  });
});
