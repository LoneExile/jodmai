/** What Talk reads and does: its tabs, a conversation, a reply to it, and its files. */
import type { ChatList, ChatView, ReplyAddress, ThreadView } from '@jodmai/core/api';
import type { Lane } from '@jodmai/core/chat';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptImport, acceptInbound } from '../../src/ingest/accept.ts';
import { indexDelivery } from '../../src/ingest/index-message.ts';
import { type Browser, type Harness, harness, jsonOf } from '../auth/app.ts';

let server: Harness;
let browser: Browser;
let owner: string;
let keys = 0;

beforeEach(async () => {
  server = await harness();
  browser = server.browser();
  await browser.claim();
  await browser.post('/api/addresses', { address: 'me@example.org' });
  owner = (await server.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id;
});
afterEach(async () => {
  await server.close();
});

type Mail = {
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  body?: string;
  more?: string[];
};
const eml = ({ from, to, cc, subject, body, more = [] }: Mail) =>
  [
    `From: ${from ?? 'me@example.org'}`,
    `To: ${to ?? 'me@example.org'}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${subject ?? 'Lunch'}`,
    `Message-ID: <${++keys}@mail.example>`,
    ...more,
    '',
    body ?? 'Hello.',
    '',
  ].join('\r\n');

const at = () => new Date(Date.UTC(2026, 10, 1, 0, ++keys));

async function arrive(mail: Mail) {
  const text = eml(mail);
  const { deliveryId } = await acceptInbound(server.deps, owner, {
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
    key: `${keys}.eml`,
    from: 'bounce@example.com',
    to: 'me@example.org',
    receivedAt: at(),
    raw: async () => new TextEncoder().encode(text),
  });
  return {
    id: (await indexDelivery(server.deps, deliveryId)).messageId as string,
    ref: /Message-ID: (\S+)/.exec(text)?.[1] as string,
  };
}

/** A mail of his, as his Sent folder had it: it makes those it went to people he knows. */
async function wrote(to: string, more: Mail = {}) {
  const text = eml({ to, ...more });
  const { deliveryId } = await acceptImport(
    server.deps,
    owner,
    new TextEncoder().encode(text),
    { folder: 'Sent', fromSent: true },
    at(),
  );
  return (await indexDelivery(server.deps, deliveryId)).messageId as string;
}

const get = async <T>(path: string) => jsonOf<T>(await browser.request(path));
const list = (lane: Lane = 'people') => get<ChatList>(`/api/chats?lane=${lane}`);
const names = async (lane: Lane = 'people') =>
  (await list(lane)).items.map((chat) => chat.members.map((one) => one.address).join(' '));
const view = (chatId: string) => get<ChatView>(`/api/chats/${chatId}/messages`);
/** The conversation whose members are exactly these, whichever tab it is in. */
async function chatOf(...addresses: string[]) {
  for (const lane of ['people', 'updates', 'new'] as const) {
    const found = (await list(lane)).items.find(
      (chat) =>
        chat.members
          .map((one) => one.address)
          .sort()
          .join() === addresses.sort().join(),
    );
    if (found) return found;
  }
  throw new Error(`no conversation with ${addresses.join()}`);
}
const act = async (action: string, target: object, upTo: number) => {
  const response = await browser.post('/api/actions', { action, target, upTo });
  expect(response.status).toBe(200);
  return jsonOf<{ changed: string[]; seq: number }>(response);
};
const patch = (path: string, body: object) =>
  browser.request(path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('the tabs', () => {
  it('lists a conversation while something is in the inbox or he wrote since archiving it', async () => {
    await wrote('ann@example.com');
    const [chat] = (await list()).items;
    // Nothing of it is in the inbox: he wrote in it.
    expect(await names()).toEqual(['ann@example.com']);
    await act('archive', { chatId: chat?.id }, (await list()).seq);
    expect(await names()).toEqual([]);
    await arrive({ from: 'ann@example.com' });
    expect(await names()).toEqual(['ann@example.com']);
    await act('archive', { chatId: chat?.id }, (await list()).seq);
    expect(await names()).toEqual([]);
    await wrote('ann@example.com');
    expect(await names()).toEqual(['ann@example.com']);
  });

  it('archives only what the page had seen, and takes it back', async () => {
    await wrote('ann@example.com');
    await arrive({ from: 'ann@example.com', subject: 'Seen' });
    const seen = (await list()).seq;
    await arrive({ from: 'ann@example.com', subject: 'Unseen' });
    const [chat] = (await list()).items;
    await act('archive', { chatId: chat?.id }, seen);
    expect((await list()).items).toMatchObject([{ subject: 'Unseen', unread: 1 }]);

    const done = await act('archive', { chatId: chat?.id }, (await list()).seq);
    expect(await names()).toEqual([]);
    await act('inbox', { messageIds: done.changed }, (await list()).seq);
    expect(await names()).toEqual(['ann@example.com']);
  });

  it('does not list what Desk archived, though he wrote in it', async () => {
    const mail = await arrive({ from: 'ann@example.com' });
    await wrote('ann@example.com', {
      subject: 'Re: Lunch',
      more: [`In-Reply-To: ${mail.ref}`],
    });
    const { thread_id: threadId } = await server.db
      .selectFrom('messages')
      .select('thread_id')
      .where('id', '=', mail.id)
      .executeTakeFirstOrThrow();
    await act('archive', { threadId, folder: 'inbox' }, (await list()).seq);
    expect(await names()).toEqual([]);
  });

  it('counts the conversations with something unread in each tab', async () => {
    await wrote('ann@example.com');
    await arrive({ from: 'ann@example.com' });
    await arrive({ from: 'ann@example.com' });
    await arrive({ from: 'stranger@example.net' });
    await arrive({ from: 'shop@example.net', more: ['List-Unsubscribe: <mailto:x@example.net>'] });
    expect((await list()).unread).toEqual({ people: 1, updates: 1, new: 1 });
    expect((await list()).items).toMatchObject([{ unread: 2 }]);
    expect(await names('new')).toEqual(['stranger@example.net']);
  });
});

describe('a conversation', () => {
  it('answers the newest message received that is not junk or binned, to whom that one went', async () => {
    const first = await arrive({ from: 'ann@example.com', to: 'me@example.org, bo@example.com' });
    const [chat] = (await list('new')).items;
    const second = await arrive({
      from: 'ann@example.com',
      to: 'me@example.org, bo@example.com, cy@example.com',
      more: [`In-Reply-To: ${first.ref}`],
    });
    await wrote('ann@example.com, bo@example.com', { more: [`In-Reply-To: ${second.ref}`] });
    const answer = async () => {
      const found = await get<ReplyAddress>(`/api/replies?chatId=${chat?.id}`);
      return {
        id: found.messageId,
        from: found.from,
        to: [...found.to, ...found.cc].map((one) => one.address).sort(),
      };
    };
    expect(await answer()).toEqual({
      id: second.id,
      from: 'me@example.org',
      to: ['ann@example.com', 'bo@example.com', 'cy@example.com'],
    });

    await act('junk', { messageIds: [second.id] }, (await list()).seq);
    expect(await answer()).toMatchObject({
      id: first.id,
      to: ['ann@example.com', 'bo@example.com'],
    });
    const draft = await browser.post('/api/replies', { chatId: chat?.id, mode: 'all' });
    expect(draft.status).toBe(201);
    expect(await draft.json()).toMatchObject({ subject: 'Re: Lunch' });
  });

  it('links a private answer from the group it was answered in', async () => {
    const group = await arrive({ from: 'ann@example.com', to: 'me@example.org, bo@example.com' });
    await arrive({
      from: 'bo@example.com',
      subject: 'Re: Lunch',
      more: [`In-Reply-To: ${group.ref}`],
    });
    const together = await chatOf('ann@example.com', 'bo@example.com');
    const alone = await chatOf('bo@example.com');
    expect((await view(together.id)).messages).toMatchObject([
      {
        id: group.id,
        privately: { chatId: alone.id, who: { address: 'bo@example.com' }, outgoing: false },
      },
    ]);
    expect((await view(alone.id)).messages).toHaveLength(1);
    // A private answer he has binned is not one the other conversation would show.
    const answer = (await view(alone.id)).messages[0]?.id as string;
    await act('trash', { messageIds: [answer] }, (await view(alone.id)).seq);
    expect((await view(together.id)).messages[0]?.privately).toBeUndefined();
  });

  it('shows the new words alone, says who was added and left out, and what is a letter', async () => {
    const first = await arrive({ from: 'ann@example.com', to: 'me@example.org, bo@example.com' });
    await arrive({
      from: 'bo@example.com',
      to: 'me@example.org, cy@example.com',
      subject: 'Re: Lunch',
      body: 'Yes.\r\n\r\nOn Mon, 2 Nov 2026, Ann wrote:\r\n> Hello.',
      more: [`In-Reply-To: ${first.ref}`],
    });
    await arrive({
      from: 'ann@example.com',
      to: 'me@example.org, bo@example.com',
      subject: 'Minutes',
      body: Array.from({ length: 9 }, (_, i) => `Line ${i}`).join('\r\n'),
      more: [`In-Reply-To: ${first.ref}`],
    });
    const found = await view((await chatOf('ann@example.com', 'bo@example.com')).id);
    expect(found.topics).toBe(1);
    expect(found.messages).toMatchObject([
      { text: 'Hello.', letter: false },
      {
        text: 'Yes.',
        full: expect.stringContaining('> Hello.'),
        added: [{ address: 'cy@example.com' }],
        missing: [{ address: 'ann@example.com' }],
      },
      { subject: 'Minutes', letter: true },
    ]);
  });

  it('gives its files, and all of them as one archive with no name twice', async () => {
    const attached = (name: string, content: string) => ({
      from: 'ann@example.com',
      body: [
        '--b',
        'Content-Type: text/plain',
        '',
        'Here.',
        '--b',
        'Content-Type: application/octet-stream',
        `Content-Disposition: attachment; filename="${name}"`,
        '',
        content,
        '--b--',
      ].join('\r\n'),
      more: ['MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b'],
    });
    await arrive(attached('notes.txt', 'first'));
    await arrive(attached('notes.txt', 'second'));
    await arrive(attached('../../.profile', 'third'));
    const [chat] = (await list('new')).items;
    const files = await get<{ filename: string }[]>(`/api/chats/${chat?.id}/files`);
    expect(files).toHaveLength(3);

    const response = await browser.request(`/api/chats/${chat?.id}/files.zip`);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment/);
    const inside = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const read = Object.fromEntries(
      Object.entries(inside).map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
    );
    expect(Object.values(read).sort()).toEqual(['first', 'second', 'third']);
    expect(Object.keys(read).filter((name) => /[/\\]|^\./.test(name))).toEqual([]);
    expect(Object.keys(read)).toContain('notes (2).txt');
  });
});

describe('where a conversation goes, and who is who', () => {
  it('moves a sender to Updates in both layouts, and back', async () => {
    await wrote('ann@example.com');
    await arrive({ from: 'ann@example.com' });
    const [chat] = (await list()).items;
    expect((await patch(`/api/chats/${chat?.id}`, { lane: 'updates' })).status).toBe(204);
    expect(await names()).toEqual([]);
    expect(await names('updates')).toEqual(['ann@example.com']);
    const desk = await get<{ items: ThreadView[] }>('/api/threads?folder=updates');
    expect(desk.items).toHaveLength(1);
    await patch(`/api/chats/${chat?.id}`, { lane: 'people' });
    expect(await names()).toEqual(['ann@example.com']);
  });

  it('takes a new sender into People on his word', async () => {
    await arrive({ from: 'kim@example.net' });
    const [chat] = (await list('new')).items;
    const id = chat?.members[0]?.personId;
    expect((await browser.post(`/api/people/${id}/accept`)).status).toBe(204);
    expect(await names()).toEqual(['kim@example.net']);
    expect(await names('new')).toEqual([]);
  });

  it('keeps the mail of a blocked sender, in junk, and never refuses it', async () => {
    const before = await arrive({ from: 'pest@example.net' });
    const [chat] = (await list('new')).items;
    const id = chat?.members[0]?.personId;
    expect((await browser.post(`/api/people/${id}/block`)).status).toBe(204);
    const after = await arrive({ from: 'pest@example.net', subject: 'Again' });
    expect(await names('new')).toEqual([]);
    const junk = await get<{ items: { subject: string }[] }>('/api/threads?folder=junk');
    expect(junk.items.map((thread) => thread.subject).sort()).toEqual(['Again', 'Lunch']);
    expect([before.id, after.id]).not.toContain(undefined);
  });

  it('says why where mail of a blocked sender is listed or found, and only there', async () => {
    await arrive({ from: 'pest@example.net', subject: 'Offer' });
    const [chat] = (await list('new')).items;
    const other = await arrive({ from: 'kim@example.net', subject: 'Raffle' });
    await act('junk', { messageIds: [other.id] }, (await view(chat?.id as string)).seq + 1);
    await browser.post(`/api/people/${chat?.members[0]?.personId}/block`);
    type Said = { items: { subject: string; place?: string; blocked?: true }[] };
    const said = async (path: string) =>
      Object.fromEntries(
        (await get<Said>(path)).items.map((item) => [item.subject, item.blocked ?? false]),
      );
    const expected = { Offer: true, Raffle: false };
    expect(await said('/api/threads?folder=junk')).toEqual(expected);
    expect(await said(`/api/search?q=${encodeURIComponent('from:example.net in:spam')}`)).toEqual(
      expected,
    );
  });

  it('lists who is blocked, and unblocking puts back what blocking had put away', async () => {
    const subjects = async (folder: string) =>
      (await get<{ items: ThreadView[] }>(`/api/threads?folder=${folder}`)).items
        .map((thread) => thread.subject)
        .sort();
    await arrive({ from: 'Pest <pest@example.net>', subject: 'Before' });
    const spam = await arrive({ from: 'pest@example.net', subject: 'Offer' });
    const [chat] = (await list('new')).items;
    const id = chat?.members[0]?.personId as string;
    await act('junk', { messageIds: [spam.id] }, (await view(chat?.id as string)).seq);

    expect((await browser.post(`/api/people/${id}/block`)).status).toBe(204);
    await arrive({ from: 'pest@example.net', subject: 'While' });
    expect(await get('/api/people/blocked')).toEqual([
      { id, name: 'Pest', addresses: ['pest@example.net'] },
    ]);
    expect(await subjects('inbox')).toEqual([]);
    // Where they are still shown, as in a group, they are shown as blocked.
    const still = await server.db
      .selectFrom('chat_members')
      .select('chat_id')
      .where('person_id', '=', id)
      .executeTakeFirstOrThrow();
    expect((await view(still.chat_id)).members).toMatchObject([{ blocked: true }]);

    const seq = (await get<{ seq: number }>('/api/changes?since=0')).seq;
    expect((await browser.post(`/api/people/${id}/unblock`)).status).toBe(204);
    expect(await get('/api/people/blocked')).toEqual([]);
    // What he had reported himself stays where he put it.
    expect(await subjects('inbox')).toEqual(['Before', 'While']);
    expect(await subjects('junk')).toEqual(['Offer']);
    // Open pages hear of it.
    expect((await get<{ seq: number }>('/api/changes?since=0')).seq).toBeGreaterThan(seq);
    await arrive({ from: 'pest@example.net', subject: 'After' });
    expect(await subjects('inbox')).toEqual(['After', 'Before', 'While']);
  });

  it('makes one person of two addresses and two again', async () => {
    await arrive({ from: 'Ann <ann@example.com>' });
    await arrive({ from: 'Ann <ann@work.example>' });
    const [one, two] = (await list('new')).items.map((chat) => chat.members[0]?.personId);
    expect((await browser.post(`/api/people/${one}/merge`, { from: two })).status).toBe(204);
    expect((await list('new')).items).toHaveLength(1);
    const made = await browser.post(`/api/people/${one}/split`, { address: 'ann@work.example' });
    expect(made.status).toBe(201);
    expect((await list('new')).items).toHaveLength(2);
  });

  it('gives nobody anything of another account, and refuses what is not sound', async () => {
    await arrive({ from: 'ann@example.com' });
    const [chat] = (await list('new')).items;
    const person = chat?.members[0]?.personId;
    const other = await server.db
      .insertInto('users')
      .values({ name: 'Cy', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await server.db.updateTable('chats').set({ owner_id: other.id }).execute();
    await server.db.updateTable('people').set({ owner_id: other.id }).execute();
    for (const path of ['messages', 'files', 'files.zip']) {
      expect((await browser.request(`/api/chats/${chat?.id}/${path}`)).status).toBe(404);
    }
    expect((await patch(`/api/chats/${chat?.id}`, { notify: 'never' })).status).toBe(404);
    expect((await browser.post(`/api/people/${person}/block`)).status).toBe(404);
    await server.db.updateTable('people').set({ blocked: true }).execute();
    expect((await browser.post(`/api/people/${person}/unblock`)).status).toBe(404);
    expect(await get('/api/people/blocked')).toEqual([]);
    expect((await patch(`/api/chats/${chat?.id}`, { lane: 'new' })).status).toBe(400);
    expect((await patch(`/api/chats/${chat?.id}`, {})).status).toBe(400);
    expect((await browser.request('/api/chats?lane=spam')).status).toBe(400);
  });
});

describe('the same place in the other layout', () => {
  const threadOf = async (id: string) =>
    (
      await server.db
        .selectFrom('messages')
        .select('thread_id')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).thread_id;
  const inTalk = async (thread: string) => {
    const response = await browser.request(`/api/threads/${thread}/chat`);
    return response.status === 200 ? await response.json() : response.status;
  };
  const inDesk = async (chat: string) => {
    const response = await browser.request(`/api/chats/${chat}/thread`);
    return response.status === 200 ? await response.json() : response.status;
  };

  it('finds the conversation at the newest mail of a thread', async () => {
    await wrote('ann@example.com');
    const first = await arrive({ from: 'ann@example.com', subject: 'Trip' });
    const second = await arrive({
      from: 'ann@example.com',
      subject: 'Re: Trip',
      more: [`In-Reply-To: ${first.ref}`],
    });
    const chat = await chatOf('ann@example.com');
    expect(await inTalk(await threadOf(first.id))).toEqual({
      chatId: chat.id,
      lane: 'people',
      messageId: second.id,
    });
  });

  it('opens the newest unread thread of a conversation, else the newest', async () => {
    await wrote('ann@example.com', { subject: 'Hi' });
    const older = await threadOf((await arrive({ from: 'ann@example.com', subject: 'A' })).id);
    const newer = await threadOf((await arrive({ from: 'ann@example.com', subject: 'B' })).id);
    const chat = await chatOf('ann@example.com');
    const seen = async (thread: string) => {
      const view = await get<ThreadView>(`/api/threads/${thread}?folder=inbox`);
      await act('read', { threadId: thread, folder: 'inbox' }, view.seq);
    };
    await seen(newer);
    expect(await inDesk(chat.id)).toEqual({ folder: 'inbox', threadId: older });
    await seen(older);
    expect(await inDesk(chat.id)).toEqual({ folder: 'inbox', threadId: newer });
  });

  it('names a folder that lists the thread', async () => {
    await wrote('ann@example.com', { subject: 'Only mine' });
    const chat = await chatOf('ann@example.com');
    expect(await inDesk(chat.id)).toMatchObject({ folder: 'sent' });
    const mail = await arrive({ from: 'ann@example.com', subject: 'Hers' });
    const thread = await threadOf(mail.id);
    const view = await get<ThreadView>(`/api/threads/${thread}?folder=inbox`);
    await act('archive', { threadId: thread, folder: 'inbox' }, view.seq);
    await act('read', { threadId: thread, folder: 'archive' }, view.seq);
    expect(await inDesk(chat.id)).toEqual({ folder: 'archive', threadId: thread });
    await arrive({ from: 'news@example.net', more: ['List-Unsubscribe: <mailto:x@example.net>'] });
    const [news] = (await list('updates')).items;
    expect(await inDesk(news?.id as string)).toMatchObject({ folder: 'updates' });
  });

  it('gives nothing of another account', async () => {
    const mail = await arrive({ from: 'ann@example.com' });
    const thread = await threadOf(mail.id);
    const [chat] = (await list('new')).items;
    const other = await server.db
      .insertInto('users')
      .values({ name: 'Cy', role: 'member' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await server.db.updateTable('messages').set({ owner_id: other.id }).execute();
    await server.db.updateTable('chats').set({ owner_id: other.id }).execute();
    expect(await inTalk(thread)).toBe(404);
    expect(await inDesk(chat?.id as string)).toBe(404);
    expect(await inTalk('not-an-id')).toBe(404);
  });
});

describe('the layout', () => {
  const fresh = {
    layout: 'desk',
    theme: 'system',
    signOnReplies: true,
    blockImages: true,
    spam: 'mark',
  };

  it('is kept for the account, beside whatever else it chose', async () => {
    expect(await get('/api/settings')).toEqual(fresh);
    await server.db
      .insertInto('settings')
      .values({ owner_id: owner, data: JSON.stringify({ theme: 'dark' }) })
      .execute();
    expect((await patch('/api/settings', { layout: 'talk' })).status).toBe(204);
    expect(await get('/api/settings')).toEqual({ ...fresh, layout: 'talk', theme: 'dark' });
    expect((await patch('/api/settings', { layout: 'desk' })).status).toBe(204);
    expect(await get('/api/settings')).toEqual({ ...fresh, theme: 'dark' });
  });

  it('refuses anything else', async () => {
    for (const body of [{}, { layout: 'other' }, { layout: 'talk', theme: 'dark' }]) {
      expect((await patch('/api/settings', body)).status).toBe(400);
    }
    expect(await get('/api/settings')).toEqual(fresh);
  });
});
