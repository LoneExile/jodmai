import { splitText } from '@jodmai/core/quote';
import {
  buildReply,
  fitReferences,
  quoteForReply,
  type ReplyInput,
  resign,
} from '@jodmai/core/reply';
import { forwardSubject, replySubject } from '@jodmai/core/subject';
import { describe, expect, it } from 'vitest';

const addr = (address: string, name?: string) => (name ? { address, name } : { address });
const ME = new Set(['arin@example.com', 'shop@example.com', 'arin@work.example.net']);
const SENDABLE = new Set(['arin@example.com', 'shop@example.com']);

const mail = (
  over: Partial<ReplyInput['target']> = {},
  mode: ReplyInput['mode'] = 'all',
): ReplyInput => ({
  target: {
    wireId: 'two@example.net',
    references: ['one@example.net'],
    from: addr('Ann@Example.NET', 'Ann'),
    replyTo: [],
    to: [addr('arin@example.com'), addr('bo@example.net')],
    cc: [addr('cy@example.net')],
    bcc: [],
    subject: 'Lunch',
    direction: 'in',
    deliveredTo: 'arin@example.com',
    listPost: null,
    ...over,
  },
  me: ME,
  sendable: SENDABLE,
  fallbackFrom: 'arin@example.com',
  mode,
});

const to = (input: ReplyInput) => {
  const draft = buildReply(input);
  return [draft.to, draft.cc, draft.bcc].map((list) => list.map((one) => one.address));
};

describe('who a reply goes to', () => {
  it('everyone on the mail but him, the sender first, addresses as written', () => {
    expect(to(mail())).toEqual([['Ann@Example.NET', 'bo@example.net'], ['cy@example.net'], []]);
    expect(buildReply(mail()).to[0]).toEqual({ address: 'Ann@Example.NET', name: 'Ann' });
  });

  it('the sender alone when asked for', () => {
    expect(to(mail({}, 'sender'))).toEqual([['Ann@Example.NET'], [], []]);
  });

  it('the sender alone when he was blind-copied', () => {
    const blind = mail({ to: [addr('bo@example.net')], deliveredTo: 'arin@example.com' });
    expect(to(blind)).toEqual([['Ann@Example.NET'], [], []]);
  });

  it('never an address of his, with or without a tag, whatever its case', () => {
    const all = mail({
      to: [addr('ARIN+news@example.com'), addr('bo@example.net'), addr('Arin@work.example.net')],
      cc: [addr('shop@example.com'), addr('cy@example.net')],
    });
    expect(to(all)).toEqual([['Ann@Example.NET', 'bo@example.net'], ['cy@example.net'], []]);
  });

  it('each person once', () => {
    const twice = mail({
      to: [addr('arin@example.com'), addr('ann@example.net'), addr('bo@example.net')],
      cc: [addr('BO@example.net'), addr('cy@example.net')],
    });
    expect(to(twice)).toEqual([['Ann@Example.NET', 'bo@example.net'], ['cy@example.net'], []]);
  });

  it('Reply-To before the sender', () => {
    const elsewhere = mail({ replyTo: [addr('desk@example.org')] });
    expect(to(elsewhere)).toEqual([['desk@example.org', 'bo@example.net'], ['cy@example.net'], []]);
    expect(to(mail({ replyTo: [addr('desk@example.org')] }, 'sender'))).toEqual([
      ['desk@example.org'],
      [],
      [],
    ]);
  });

  it('a list to the list, and its author alone when asked for', () => {
    const list = {
      listPost: '<mailto:garden@lists.example.org>',
      replyTo: [addr('garden@lists.example.org')],
      to: [addr('garden@lists.example.org')],
      cc: [],
    };
    expect(to(mail(list))).toEqual([['garden@lists.example.org'], [], []]);
    expect(to(mail(list, 'sender'))).toEqual([['Ann@Example.NET'], [], []]);
    // A list that takes no posts is answered like any other mail.
    expect(to(mail({ listPost: 'NO (posting disabled)' }, 'sender'))).toEqual([
      ['Ann@Example.NET'],
      [],
      [],
    ]);
  });

  it('the author alone on a list that writes itself as the sender', () => {
    const rewritten = {
      from: addr('club@lists.example.org', 'Alice via Club'),
      replyTo: [addr('alice@example.net'), addr('Club@lists.example.org')],
      listPost: '<mailto:club@lists.example.org>',
      to: [addr('club@lists.example.org')],
      cc: [],
    };
    expect(to(mail(rewritten, 'sender'))).toEqual([['alice@example.net'], [], []]);
    expect(to(mail(rewritten, 'all'))).toEqual([['club@lists.example.org'], [], []]);
    // With no address of the author's, he fills To in: never the list by itself.
    expect(to(mail({ ...rewritten, replyTo: [] }, 'sender'))).toEqual([[], [], []]);
  });

  it('his own message to the people it was to, Bcc staying Bcc', () => {
    const own = {
      direction: 'out' as const,
      from: addr('shop@example.com'),
      to: [addr('bo@example.net'), addr('arin@example.com')],
      cc: [addr('cy@example.net')],
      bcc: [addr('dee@example.net')],
      deliveredTo: null,
    };
    expect(to(mail(own))).toEqual([['bo@example.net'], ['cy@example.net'], ['dee@example.net']]);
    expect(buildReply(mail(own)).from).toBe('shop@example.com');
    expect(to(mail(own, 'sender'))).toEqual([['bo@example.net'], [], []]);
    expect(to(mail({ ...own, to: [], cc: [] }, 'sender'))).toEqual([[], [], ['dee@example.net']]);
  });

  it('himself when the mail was from and to him alone', () => {
    const note = {
      from: addr('arin@work.example.net'),
      to: [addr('arin@example.com')],
      cc: [],
    };
    expect(to(mail(note))).toEqual([['arin@work.example.net'], [], []]);
    const own = { ...note, direction: 'out' as const, from: addr('arin@example.com') };
    expect(to(mail(own))).toEqual([['arin@example.com'], [], []]);
  });
});

describe('which address it leaves from', () => {
  it('the one the mail was delivered to, though another of his stands first', () => {
    const both = mail({
      to: [addr('arin@example.com'), addr('shop@example.com')],
      deliveredTo: 'shop@example.com',
    });
    expect(buildReply(both).from).toBe('shop@example.com');
  });

  it('keeps the tag it was written to', () => {
    expect(buildReply(mail({ deliveredTo: 'arin+bank@example.com' })).from).toBe(
      'arin+bank@example.com',
    );
  });

  it('one of his on the mail when it came to none he can send from', () => {
    const forwarded = mail({
      to: [addr('arin@work.example.net'), addr('shop@example.com')],
      deliveredTo: 'arin@work.example.net',
    });
    expect(buildReply(forwarded).from).toBe('shop@example.com');
  });

  it('the fallback when none of his is on it', () => {
    const none = mail({ to: [addr('bo@example.net')], cc: [], deliveredTo: null });
    expect(buildReply(none).from).toBe('arin@example.com');
  });
});

describe('what a reply carries', () => {
  it('names what it answers, after what that answered', () => {
    const draft = buildReply(mail());
    expect(draft.inReplyTo).toBe('two@example.net');
    expect(draft.references).toEqual(['one@example.net', 'two@example.net']);
    expect(draft.subject).toBe('Re: Lunch');
  });

  it('names nothing that cannot stand in a header', () => {
    const odd = buildReply(mail({ wireId: 'a b@x', references: ['ok@x', 'bad>\r\nBcc:@x'] }));
    expect(odd.inReplyTo).toBeNull();
    expect(odd.references).toEqual(['ok@x']);
  });

  it('a forward starts anew, to nobody yet', () => {
    const draft = buildReply(mail({ subject: 'Re: Lunch' }, 'forward'));
    expect(draft).toEqual({
      from: 'arin@example.com',
      to: [],
      cc: [],
      bcc: [],
      subject: 'Fwd: Lunch',
      inReplyTo: null,
      references: [],
    });
  });

  it.each([
    ['Re: Re: Lunch', 'Re: Lunch'],
    ['FWD: RE[2]: Lunch', 'Re: Lunch'],
    ['ตอบกลับ: นัดพรุ่งนี้', 'Re: นัดพรุ่งนี้'],
    ['[garden] Re: seeds', 'Re: [garden] seeds'],
    ['Re: [garden] Re: seeds', 'Re: [garden] seeds'],
    ['', 'Re:'],
  ])('never says Re: twice: %j', (subject, reply) => {
    expect(replySubject(subject)).toBe(reply);
    expect(replySubject(reply)).toBe(reply);
  });

  it('marks a forward once', () => {
    expect(forwardSubject('Fwd: Re: Lunch')).toBe('Fwd: Lunch');
  });
});

describe('fitReferences', () => {
  const ids = Array.from({ length: 200 }, (_, i) => `${String(i).padStart(3, '0')}@example.net`);
  const header = (list: string[]) => list.map((id) => `<${id}>`).join(' ');

  it('keeps the root and the newest within the limit', () => {
    const kept = fitReferences(ids);
    expect(header(kept).length).toBeLessThanOrEqual(2000);
    expect(kept[0]).toBe(ids[0]);
    expect(kept.slice(1)).toEqual(ids.slice(-(kept.length - 1)));
    // One more would not have fitted.
    expect(header(kept).length + header([ids[1] as string]).length + 1).toBeGreaterThan(2000);
  });

  it('keeps the one answered before the root when both do not fit', () => {
    const long = `${'r'.repeat(40)}@example.net`;
    expect(fitReferences([long, 'parent@example.net'], 30)).toEqual(['parent@example.net']);
  });

  it('keeps each once and drops what is too long to be one', () => {
    expect(fitReferences(['a@x', 'b@x', 'a@x', `${'y'.repeat(3000)}@x`])).toEqual(['a@x', 'b@x']);
  });
});

describe('quoteForReply', () => {
  const at = new Date('2026-12-22T02:05:00Z');

  it('quotes every line under who wrote it and when', () => {
    const quote = quoteForReply({
      at,
      name: 'Ann\r\nBee',
      text: 'first\r\n\r\n> older <b>\n',
      timeZone: 'Asia/Bangkok',
    });
    expect(quote.text).toBe(
      'On Tue, 22 Dec 2026 at 09:05, Ann Bee wrote:\n> first\n>\n>> older <b>',
    );
    expect(quote.html).toBe(
      '<p>On Tue, 22 Dec 2026 at 09:05, Ann Bee wrote:</p>\n<blockquote>first<br>\n<br>\n&gt; older &lt;b&gt;</blockquote>',
    );
  });

  it('says which clock when it does not know his', () => {
    expect(quoteForReply({ at, name: 'Ann', text: 'x' }).text).toContain(
      '22 Dec 2026 at 02:05 UTC',
    );
    expect(quoteForReply({ at, name: 'Ann', text: 'x', timeZone: 'No/Where' }).text).toContain(
      '02:05 UTC',
    );
  });

  it('is folded away again when it comes back', () => {
    const { text } = quoteForReply({ at, name: 'Ann', text: 'the old words' });
    const body = `My answer.\n\n${text}`;
    expect(splitText(body).quoteStart).toBe(body.indexOf('On '));
  });

  it('cuts a very long original, on a whole character', () => {
    const { text } = quoteForReply({ at, name: 'Ann', text: `${'x'.repeat(49_999)}😀tail` });
    expect(text.length).toBeLessThan(50_100);
    expect(text.isWellFormed()).toBe(true);
    expect(text).toContain('…');
    expect(text).not.toContain('tail');
  });
});

describe('the signature follows the From address', () => {
  const quoted = 'On Sun, 1 Nov 2026 at 10:00, Ann wrote:\n> Lunch?';

  it('takes the place of the other one, above what is quoted', () => {
    const text = `Yes.\n\n-- \nArin\n\n${quoted}`;
    expect(resign(text, 'Arin', 'The Shop\nOpen daily', true)).toBe(
      `Yes.\n\n-- \nThe Shop\nOpen daily\n\n${quoted}`,
    );
    expect(resign(text, 'Arin', '', true)).toBe(`Yes.\n\n${quoted}`);
    expect(resign('\n\n-- \nArin', 'Arin', '$& co', true)).toBe('\n\n-- \n$& co');
  });

  it('leaves what he changed by hand', () => {
    expect(resign('Hi\n\n-- \nArin, on holiday', 'The Shop', 'Arin', true)).toBe(
      'Hi\n\n-- \nArin, on holiday',
    );
  });

  it('is put in where there was none and one belongs', () => {
    expect(resign('', '', 'Arin', true)).toBe('\n\n-- \nArin');
    expect(resign(`Yes.\n\n${quoted}`, '', 'Arin', true)).toBe(`Yes.\n\n-- \nArin\n\n${quoted}`);
    expect(resign('Yes.', '', 'Arin', false)).toBe('Yes.');
  });
});
