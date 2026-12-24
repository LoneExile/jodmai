/**
 * Every part a mail carries is listed as a file. Those its body shows as pictures are listed
 * apart: each is still there to take, and no guess at what can be seen takes one away.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { PICTURE_TYPES, pictureLookup } from '@jodmai/core/api';
import { parseMail, readParts } from '@jodmai/core/mime';
import { describe, expect, it } from 'vitest';

type Part = { headers: string[]; body: string } | { kind: string; parts: Part[] };

let boundaries = 0;
function written(part: Part): { headers: string[]; body: string } {
  if ('body' in part) return part;
  const boundary = `b${++boundaries}`;
  const body = part.parts
    .map((child) => {
      const { headers, body } = written(child);
      return `--${boundary}\r\n${headers.join('\r\n')}\r\n\r\n${body}\r\n`;
    })
    .join('');
  return {
    headers: [`Content-Type: multipart/${part.kind}; boundary=${boundary}`],
    body: `${body}--${boundary}--`,
  };
}
const mail = (root: Part) => {
  const { headers, body } = written(root);
  return new TextEncoder().encode(
    `From: a@example.com\r\nSubject: files\r\nMIME-Version: 1.0\r\n${headers.join('\r\n')}\r\n\r\n${body}\r\n`,
  );
};

const multi = (kind: string, ...parts: Part[]): Part => ({ kind, parts });
const leaf = (type: string, body: string, ...headers: string[]): Part => ({
  headers: [`Content-Type: ${type}`, ...headers],
  body,
});
/** A part of some bytes, as files travel. */
const file = (
  type: string,
  bytes: string,
  { name = '', cid = '', disposition = 'attachment' } = {},
): Part =>
  leaf(
    type,
    Buffer.from(bytes).toString('base64'),
    'Content-Transfer-Encoding: base64',
    ...(disposition
      ? [`Content-Disposition: ${disposition}${name && `; filename="${name}"`}`]
      : []),
    ...(cid ? [`Content-ID: <${cid}>`] : []),
  );
const text = (words: string) => leaf('text/plain; charset=utf-8', words);
const html = (body: string) => leaf('text/html; charset=utf-8', body);

/** The names listed as files, and those listed apart as pictures of the body. */
async function lists(root: Part) {
  const { parts } = await parseMail(mail(root));
  return {
    files: parts.filter((p) => !p.placed).map((p) => p.filename),
    body: parts.filter((p) => p.placed).map((p) => p.filename),
  };
}

describe('the files of mail as programs write it', () => {
  it('lists what a client that names files by cid places in the body but no picture element shows', async () => {
    const root = multi(
      'alternative',
      text('See the form.'),
      multi(
        'related',
        html(
          '<p>See</p><img src="cid:photo@bundle"><object data="cid:form@bundle" type="application/pdf"></object><a href="cid:notes@bundle">notes</a><!-- cid:sheet@bundle -->',
        ),
        file('image/jpeg', 'photo', {
          name: 'photo.jpg',
          cid: 'photo@bundle',
          disposition: 'inline',
        }),
        file('application/pdf', 'form', {
          name: 'form.pdf',
          cid: 'form@bundle',
          disposition: 'inline',
        }),
        file('text/rtf', 'notes', {
          name: 'notes.rtf',
          cid: 'notes@bundle',
          disposition: 'inline',
        }),
        file('application/octet-stream', 'sheet', { name: 'sheet.ods', cid: 'sheet@bundle' }),
      ),
    );
    expect(await lists(root)).toEqual({
      files: ['form.pdf', 'notes.rtf', 'sheet.ods'],
      body: ['photo.jpg'],
    });
  });

  it('keeps packed attachments listed, and a signature logo in the body', async () => {
    const root = multi(
      'mixed',
      multi(
        'related',
        multi(
          'alternative',
          text('Regards'),
          html(
            '<style>p.BodyText{margin:0cm;font-family:"\\@SampleSong"}</style><p class="BodyText">Regards<img width="80" height="20" src="cid:image001.png@01DA"></p>',
          ),
        ),
        file('image/png', 'logo', {
          name: 'image001.png',
          cid: 'image001.png@01DA',
          disposition: 'inline',
        }),
      ),
      file('application/ms-tnef', 'tnef', { name: 'winmail.dat' }),
    );
    expect(await lists(root)).toEqual({ files: ['winmail.dat'], body: ['image001.png'] });
  });

  it('tells apart the pictures a webmail pastes from those it attaches', async () => {
    const root = multi(
      'mixed',
      multi(
        'alternative',
        text('[image: cat.png]'),
        html('<div dir="ltr"><img src="cid:ii_abc123" alt="cat.png"><br></div>'),
      ),
      file('image/png', 'cat', { name: 'cat.png', cid: 'ii_abc123', disposition: 'inline' }),
      // A webmail gives an attached photo an id too, which nothing refers to.
      file('image/jpeg', 'beach', { name: 'beach.jpg', cid: 'f_xyz789' }),
    );
    expect(await lists(root)).toEqual({ files: ['beach.jpg'], body: ['cat.png'] });
  });

  it('lists a mail forwarded as a file and what comes with it, a name given to what has none', async () => {
    const forwarded = leaf(
      'message/rfc822',
      'From: b@example.com\r\nSubject: inner\r\n\r\ninner words',
      'Content-Disposition: attachment; filename="inner.eml"',
    );
    const root = multi(
      'mixed',
      text('Forwarding.'),
      forwarded,
      file('text/x-vcard', 'BEGIN:VCARD', { name: 'me.vcf' }),
      file('application/x-unheard-of', 'mystery', { disposition: '' }),
    );
    expect(await lists(root)).toEqual({
      files: ['inner.eml', 'me.vcf', 'attachment'],
      body: [],
    });
  });

  it('lists a mail inside a mail even when its words are read in the body', async () => {
    const root = multi(
      'mixed',
      text('Here it is.'),
      leaf('message/rfc822', 'From: b@example.com\r\nSubject: inner\r\n\r\ninner words'),
    );
    expect((await parseMail(mail(root))).text).toContain('inner words');
    expect(await lists(root)).toEqual({ files: ['message.eml'], body: [] });
  });

  it('lists invitations and signatures', async () => {
    const invite = multi(
      'mixed',
      multi(
        'alternative',
        text('You are invited.'),
        html('<p>You are invited.</p>'),
        leaf('text/calendar; method=REQUEST', 'BEGIN:VCALENDAR'),
      ),
      file('application/ics', 'BEGIN:VCALENDAR', { name: 'invite.ics' }),
    );
    expect((await lists(invite)).files).toEqual(['invite.ics', 'invite.ics']);
    const signed = multi(
      'signed',
      multi('mixed', text('Signed.'), file('application/pdf', 'x', { name: 'x.pdf' })),
      file('application/pkcs7-signature', 'sig', { disposition: '' }),
    );
    expect((await lists(signed)).files).toEqual(['x.pdf', 'smime.p7s']);
  });

  it.each([
    ['declared as an attachment', 'attachment', ''],
    ['that a style hides', 'inline', ' style="display:none"'],
    ['of one dot', 'inline', ' width="1" height="1"'],
  ])('lists apart, and never drops, a picture the body refers to %s', async (_how, how, more) => {
    const root = multi(
      'related',
      html(`<p>words</p><div hidden><img src="cid:p@x"${more}></div>`),
      file('image/png', 'p', { name: 'p.png', cid: 'p@x', disposition: how }),
    );
    expect(await lists(root)).toEqual({ files: [], body: ['p.png'] });
  });

  it('lists both of two parts under one Content-ID, the one the body shows apart', async () => {
    const twin = (name: string) =>
      file('image/png', name, { name: `${name}.png`, cid: 'p@x', disposition: 'inline' });
    const root = multi('related', html('<img src="cid:p@x">'), twin('first'), twin('second'));
    expect(await lists(root)).toEqual({ files: ['second.png'], body: ['first.png'] });
  });

  it('finds a picture named with escapes, as the page does', async () => {
    const root = multi(
      'related',
      html('<img src="cid:a%24b%40x">'),
      file('image/png', 'p', { name: 'p.png', cid: 'a$b@x', disposition: 'inline' }),
    );
    expect((await lists(root)).body).toEqual(['p.png']);
    const { parts } = await parseMail(mail(root));
    for (const written of ['cid:a%24b%40x', ' CID:a$b@x ']) {
      expect(pictureLookup(parts)(written)?.filename, written).toBe('p.png');
    }
    for (const other of ['a$b@x', 'cid:%', 'cid:', 'https://x.example/a$b@x']) {
      expect(pictureLookup(parts)(other), other).toBeUndefined();
    }
  });

  it('lists the pictures of a body too large to be shown at all', async () => {
    const root = multi(
      'related',
      html(`<img src="cid:p@x">${'<p>filler</p>'.repeat(40_000)}`),
      file('image/png', 'p', { name: 'p.png', cid: 'p@x', disposition: 'inline' }),
    );
    expect((await lists(root)).files).toEqual(['p.png']);
  });

  it('lists among the files a picture whose reference the cleaner takes out', async () => {
    for (const body of [
      '<audio><img src="cid:p@x"></audio>',
      '<p>words</p><noscript><img src="cid:p@x"></noscript>',
      '<template><img src="cid:p@x"></template>',
      '<picture><source srcset="cid:p@x"></picture>',
    ]) {
      const root = multi(
        'related',
        html(body),
        file('image/png', 'p', { name: 'p.png', cid: 'p@x', disposition: 'inline' }),
      );
      expect((await lists(root)).files, body).toEqual(['p.png']);
    }
  });
});

describe('any tree of parts', () => {
  let state = 7;
  const below = (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  const pick = <T>(list: T[]) => list[below(list.length)] as T;

  /** A tree of parts, and the mark each leaf of it carries. */
  function tree(): { root: Part; marks: string[] } {
    const marks: string[] = [];
    const cids = ['c1@x', 'c2@x', 'c3@x'];
    const mark = () => {
      marks.push(`leaf-${marks.length}-end`);
      return marks.at(-1) as string;
    };
    const referring = () => {
      const cid = pick(cids);
      return pick([
        `<img src="cid:${cid}">`,
        `<img src="cid:${cid}" style="display:none">`,
        `<object data="cid:${cid}"></object>`,
        `<a href="cid:${cid}">here</a>`,
        `<!-- cid:${cid} -->`,
        `<div style="background:url(cid:${cid})">x</div>`,
        '',
      ]);
    };
    const made = (depth: number): Part => {
      if (depth < 3 && below(depth === 0 ? 1 : 3) === 0) {
        const kind = pick(['mixed', 'related', 'alternative', 'signed']);
        if (kind === 'alternative') {
          // Two ways of writing one thing: the same mark in both.
          const words = mark();
          return multi(kind, text(words), html(`<p>${words}</p>${referring()}`));
        }
        return multi(kind, ...Array.from({ length: 1 + below(3) }, () => made(depth + 1)));
      }
      const words = mark();
      const given = {
        cid: below(2) ? pick(cids) : '',
        disposition: pick(['inline', 'attachment', '']),
      };
      const named = below(2) ? { ...given, name: `${words}.bin` } : given;
      return pick([
        () => text(words),
        () => html(`<p>${words}</p>${referring()}${referring()}`),
        () => file('image/png', words, named),
        () => file('application/pdf', words, named),
        () => file('text/calendar', words, named),
        () => file('text/plain', words, named),
        () => file('text/html', words, named),
        () => file('application/x-unheard-of', words, named),
        () =>
          leaf(
            'message/rfc822',
            `From: b@example.com\r\nSubject: ${words}\r\n\r\n${words}`,
            ...(below(2) ? ['Content-Disposition: attachment'] : []),
          ),
      ])();
    };
    return { root: made(0), marks };
  }

  it('has every leaf in the body or the list, and apart only one picture a reference', async () => {
    for (let round = 0; round < 600; round++) {
      const seed = state;
      const { root, marks } = tree();
      const raw = mail(root);
      const parsed = await parseMail(raw);
      const bytes = await readParts(raw);
      const held = [...bytes.values()].map((p) => new TextDecoder().decode(p.bytes));
      const body = `${parsed.text}\n${parsed.html ?? ''}`;
      for (const words of marks) {
        const found = body.includes(words) || held.some((content) => content.includes(words));
        expect(found, `seed ${seed}: ${words} in ${new TextDecoder().decode(raw)}`).toBe(true);
      }
      const apart = parsed.parts.filter((p) => p.placed);
      for (const part of apart) {
        expect(part.contentType, `seed ${seed}`).toMatch(PICTURE_TYPES);
        expect(parsed.html, `seed ${seed}`).toContain(`<img src="cid:${part.contentId}"`);
      }
      expect(new Set(apart.map((p) => p.contentId)).size, `seed ${seed}`).toBe(apart.length);
      expect(bytes.size, `seed ${seed}`).toBe(parsed.parts.length);
    }
  }, 60_000);
});

/** The leaf parts of a message that are not its own words, counted from the bytes alone. */
function leaves(raw: string): number {
  const at = raw.search(/\r?\n\r?\n/);
  const head = (at < 0 ? raw : raw.slice(0, at)).replace(/\r?\n[ \t]+/g, ' ');
  const value = (name: string) => new RegExp(`^${name}:[ \t]*(.*)$`, 'im').exec(head)?.[1] ?? '';
  const type = value('Content-Type').trim();
  const boundary = /^multipart\//i.test(type) && /boundary="?([^";\r]+)/i.exec(type)?.[1];
  if (!boundary) {
    const said = `${type};${value('Content-Disposition')}`;
    const words = /^(text\/(plain|html))?[ \t]*;/i.test(said) && !/attachment|name\*?=/i.test(said);
    return words ? 0 : 1;
  }
  const parts: string[][] = [];
  let open: string[] | undefined;
  for (const line of raw.slice(at).split('\n')) {
    const mark = line.trimEnd();
    if (mark === `--${boundary}`) {
      open = [];
      parts.push(open);
    } else if (mark === `--${boundary}--`) open = undefined;
    else open?.push(line);
  }
  return parts.reduce((sum, part) => sum + leaves(part.join('\n')), 0);
}

describe('every mail of the corpus', () => {
  const corpus = new URL('../../../test/corpus/', import.meta.url);
  it.each(readdirSync(corpus).filter((name) => name.endsWith('.eml')))(
    'lists as many files as %s has parts that are not its words',
    async (name) => {
      const raw = readFileSync(new URL(name, corpus));
      const { parts } = await parseMail(new Uint8Array(raw));
      expect(parts.length).toBe(leaves(raw.toString('latin1')));
    },
  );
});
