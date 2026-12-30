/** What can be said about who sent a message. Every input is the sender's to choose. */
import { domainToUnicode } from 'node:url';
import { addressKey, untagged } from './address.ts';
import type { AuthVerdicts, ParsedMail } from './types.ts';

export type Category = 'person' | 'update' | 'new';
export type ImpersonationSign = 'name_address_mismatch' | 'lookalike_domain';

const domainOf = (address: string): string => {
  const key = addressKey(address);
  return key.slice(key.lastIndexOf('@') + 1);
};

/** A pass of SPF or DKIM counts when it is for the From domain or one below it. */
export function alignedPass(auth: AuthVerdicts, fromAddress: string): boolean {
  const from = domainOf(fromAddress);
  const aligned = (domain: string) => {
    const key = domainOf(`x@${domain}`);
    return key === from || key.endsWith(`.${from}`);
  };
  return (
    (auth.spf === 'pass' && auth.spfDomain !== undefined && aligned(auth.spfDomain)) ||
    (auth.dkim === 'pass' && (auth.dkimDomains?.some(aligned) ?? false))
  );
}

/** The receiving server vouches that the sender is who the From line says. */
export function isAuthentic(auth: AuthVerdicts, fromAddress: string): boolean {
  if (auth.dmarc === 'pass') return true;
  return auth.dmarc !== 'fail' && alignedPass(auth, fromAddress);
}

/** A check was made and failed. Missing verdicts are not a failure. */
export function hasFailed(auth: AuthVerdicts, fromAddress: string): boolean {
  // A DMARC pass is an aligned pass by definition, whatever one of the two checks said.
  if (auth.dmarc === 'pass') return false;
  if (auth.dmarc === 'fail') return true;
  return (auth.spf === 'fail' || auth.dkim === 'fail') && !alignedPass(auth, fromAddress);
}

const BETWEEN_WORDS = /[\s<>()[\]{}"',;:]+/;
/** The end of a domain name, which no number or time of day has. */
const ENDING = /^(xn--[a-z\d-]+|[\p{L}\p{M}]{2,})$/iu;
const LETTER = /\p{L}/u;
/** With space on both sides "@" also means "at": then only usual endings make an address. */
const USUAL_ENDINGS = new Set(
  'com net org edu gov info biz co io th uk us de fr jp cn au in sg ru example test'.split(' '),
);

/** The mailbox an address names. */
const mailbox = (address: string) => untagged(addressKey(address));

/** What a reader never sees: it tells no two names apart and hides no address. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu;
const DECORATION = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]|\u20e3/gu;
/** Accents on letters that carry them as ornament; in Thai the marks are part of the word. */
const ACCENTS = /([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{Mn}+/gu;
/** Letters and digits that read as a Latin letter, by the letter they pass for. */
const READS_AS: Record<string, string> = {
  a: '\u0430\u03b1',
  b: '\u0432\u044c\u03b2',
  c: '\u0441\u03f2',
  d: '\u0501',
  e: '\u0435\u0454\u03b5',
  h: '\u043d\u04bb\u0570',
  j: '\u0458\u03f3',
  k: '\u043a\u03ba',
  i: '\u0456\u0131\u03b9',
  l: '\u04cf',
  m: '\u043c',
  n: '\u0578',
  o: '\u043e\u03bf\u0585',
  p: '\u0440\u03c1',
  q: '\u051b',
  s: '\u0455',
  t: '\u0442\u03c4',
  u: '\u03c5\u057d',
  v: '\u03bd\u0475',
  w: '\u051d',
  x: '\u0445\u03c7',
  y: '\u0443\u04af',
};
/** Small capitals and Cherokee letters drawn like Latin ones, by the letter they pass for. */
const DRAWN_AS: Record<string, string> = {
  a: '\u1d00\u0251\u13aa',
  b: '\u0299\u13f4',
  c: '\u1d04\u13df',
  d: '\u1d05\u13a0',
  e: '\u1d07\u13ac',
  f: '\ua730',
  g: '\u0262\u0261\u13c0',
  h: '\u029c\u13bb',
  i: '\u026a',
  j: '\u1d0a\u13ab',
  k: '\u1d0b\u13e6',
  l: '\u029f\u13de',
  m: '\u1d0d\u13b7',
  n: '\u0274',
  o: '\u1d0f',
  p: '\u1d18\u13e2',
  r: '\u0280\u13a1',
  s: '\ua731\u13da',
  t: '\u1d1b\u13a2',
  u: '\u1d1c',
  v: '\u1d20\u13d9',
  w: '\u1d21\u13b3',
  y: '\u028f\u13bd',
  z: '\u1d22\u13c3',
};
/** A letter as `nameKeys` meets it, after the case has been folded. */
const folded = (letters: string) => Array.from(letters, (one) => one.toUpperCase().toLowerCase());
const LOOKS_LIKE = new Map(
  [...Object.entries(READS_AS), ...Object.entries(DRAWN_AS)].flatMap(([letter, others]) =>
    folded(others).map((other) => [other, letter] as const),
  ),
);

/**
 * A name as it reads: in one case, without what is unseen or only ornament, look-alike
 * letters as the letters they pass for. Given closed up, as written and with its words in
 * order, so that a name turned round is still that name.
 */
export function nameKeys(name: string): string[] {
  const words = Array.from(
    name
      .normalize('NFKD')
      .replace(UNSEEN, '')
      .replace(DECORATION, ' ')
      .replace(ACCENTS, '$1')
      .toUpperCase()
      .toLowerCase()
      .replace(ACCENTS, '$1'),
    (letter) => LOOKS_LIKE.get(letter) ?? letter,
  )
    .join('')
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
  return words.length === 0 ? [] : [words.join(''), words.toSorted().join('')];
}

export const sameName = (a: string[], b: string[]) => a.some((key) => b.includes(key));

function namesAnotherAddress(name: string, address: string): boolean {
  const own = mailbox(address);
  // A full-width @ reads as one, and so does an ideographic full stop.
  const plain = name.normalize('NFKC').replace(UNSEEN, '').replaceAll('\u3002', '.');
  const apart = /\s@\s/.test(plain);
  return (
    plain
      // "boss @ bank .example" is read as an address too. The lookbehinds keep a long run
      // of spaces from being tried from each of its places.
      .replace(/(?<!\s)\s*@\s*/g, '@')
      .replace(/(?<!\s)\s+\.\s*/g, '.')
      // Word by word: a pattern over the whole name would be retried from every letter.
      .split(BETWEEN_WORDS)
      .some((word) => {
        const at = word.indexOf('@');
        if (at <= 0 || at !== word.lastIndexOf('@')) return false;
        const labels = word.slice(at + 1).split('.');
        // A sentence may end right after the address.
        while (labels.at(-1) === '') labels.pop();
        const ending = labels.at(-1) ?? '';
        return (
          ENDING.test(ending) &&
          LETTER.test(labels.at(-2) ?? '') &&
          (!apart || USUAL_ENDINGS.has(ending.toLowerCase())) &&
          mailbox(word) !== own
        );
      })
  );
}

// Cyrillic, Greek and Armenian letters that pass for Latin ones.
const CONFUSABLE =
  /^[\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u04bb\u051b\u051d\u04cf\u043a\u043c\u043d\u0442\u0432\u0433\u0501\u03bf\u03b1\u03bd\u03c1\u03c4\u03c5\u03b9\u03ba\u03c7\u0566\u0570\u0578\u057d\u0581\u0585\d-]+$/u;
// One letter that imitates a Latin one in an otherwise plain label: a dotless i, a phonetic
// letter, or a vowel with a dot below.
const IMITATION = /^[a-z\d-]*[\u0131\u0250-\u02af\u1ea1\u1eb9\u1ecb\u1ecd\u1ee5][a-z\d-]*$/u;
/** Endings whose languages write those letters: Turkish, Azeri, Vietnamese, Yoruba, Igbo. */
const WRITES_THEM = new Set(['tr', 'az', 'vn', 'ng']);
const LATIN = /\p{Script=Latin}/u;
const PASSES_FOR_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u;

/** A domain written to be read as another one. */
function looksAlike(address: string): boolean {
  const labels = domainToUnicode(domainOf(address)).split('.');
  const ending = labels.at(-1) ?? '';
  const latinEnding = /^[a-z]+$/.test(ending);
  return labels.some(
    (label) =>
      (LATIN.test(label) && PASSES_FOR_LATIN.test(label)) ||
      (latinEnding && PASSES_FOR_LATIN.test(label) && CONFUSABLE.test(label)) ||
      (!WRITES_THEM.has(ending) && IMITATION.test(label)),
  );
}

/** A list that rewrites its From may put the sender's own address into the name. */
const VIA_LIST = /^['"]?([^\s'"<>()@,;:]+)@[^\s'"<>()@,;:]+['"]?\s+via\s+([^@]+)$/i;

/** `'bob@x' via Team` as "Bob via Team"; null when the name is not of that shape. */
export function listName(name: string): string | null {
  const [, local, list] = VIA_LIST.exec(name.trim()) ?? [];
  if (!local || !list) return null;
  return `${local.charAt(0).toUpperCase()}${local.slice(1)} via ${list.trim()}`;
}

/** The labels of a domain as the eye takes them, without the hyphens an imitator moves about. */
const drawn = (domain: string) =>
  domainToUnicode(domain)
    .toLowerCase()
    .split('.')
    .map((label) =>
      Array.from(
        label.normalize('NFKD').replace(ACCENTS, '$1'),
        (letter) => LOOKS_LIKE.get(letter) ?? letter,
      )
        .join('')
        .replaceAll('-', '')
        .replaceAll('rn', 'm')
        .replaceAll('vv', 'w')
        .replace(/[1i]/g, 'l')
        .replaceAll('0', 'o'),
    );

/** Under this many letters two domains read alike too easily by chance. */
const SHORTEST_IMITATED = 6;

/**
 * Asked of an address, the domain of `known` that its domain is made to be taken for: by
 * letters that pass for each other, or by standing inside a domain of somebody else. Null for
 * his own domains, what is under them, and the same name under a country's ending. The known
 * ones are drawn once, however many addresses are asked about.
 */
export function imitations(known: Iterable<string>): (address: string) => string | null {
  const theirs = Array.from(known, (domain) => ({ domain, name: drawn(domain).join('') }));
  const under = (a: string, b: string) => a === b || a.endsWith(`.${b}`);
  return (address) => {
    const domain = domainOf(address);
    if (theirs.some((one) => under(domain, one.domain) || under(one.domain, domain))) return null;
    const labels = drawn(domain);
    // Every run of labels: `example.com` is read in `mail.example.com.evil.example` too.
    const runs = new Set<string>();
    for (let from = 0; from < labels.length; from++) {
      for (let to = from + 1; to <= labels.length; to++) runs.add(labels.slice(from, to).join(''));
    }
    const taken = theirs.find((one) => {
      if (one.name.length < SHORTEST_IMITATED || !runs.has(one.name)) return false;
      const under = domain.slice(one.domain.length + 1);
      return !(domain.startsWith(`${one.domain}.`) && /^[a-z]{2}$/.test(under));
    });
    return taken?.domain ?? null;
  };
}

export function impersonationSigns(mail: Pick<ParsedMail, 'from'>): ImpersonationSign[] {
  const { from } = mail;
  if (!from) return [];
  const signs: ImpersonationSign[] = [];
  if (from.name && namesAnotherAddress(from.name, from.address)) {
    signs.push('name_address_mismatch');
  }
  if (looksAlike(from.address)) signs.push('lookalike_domain');
  return signs;
}

/** A mailbox that only a machine writes from. */
const NO_REPLY =
  /(^|[-_.+])(no|do[-_.]?not)[-_.]?reply($|[-_.+])|^(notifications?|mailer-daemon|postmaster)($|[-_.+])/;

/** What a mail's headers say of how it was sent. */
export type Heading = Pick<
  ParsedMail,
  'from' | 'listId' | 'listUnsubscribe' | 'autoSubmitted' | 'precedence'
>;

/** Nobody reads what is written to it. */
export const isNoReply = (address: string): boolean =>
  NO_REPLY.test(addressKey(address).split('@')[0] ?? '');

const fromNoReply = ({ from }: Heading) => from !== null && isNoReply(from.address);

/** Nothing says a machine sent it. */
export const isByHand = (mail: Heading): boolean =>
  (mail.autoSubmitted === null || mail.autoSubmitted === 'no') &&
  mail.precedence === null &&
  !fromNoReply(mail);

/** List, bulk or automatic mail: nobody typed this one to him. */
export function isAutomated(mail: Heading): boolean {
  return (
    mail.listId !== null ||
    mail.listUnsubscribe ||
    (mail.autoSubmitted !== null && mail.autoSubmitted !== 'no') ||
    ['bulk', 'list', 'junk'].includes(mail.precedence ?? '') ||
    fromNoReply(mail)
  );
}

export function senderCategory(input: {
  /** He has written to this sender or accepted them. */
  known: boolean;
  override: Category | null;
  mail: Heading;
  inThreadHeWrote: boolean;
}): Category {
  if (input.override) return input.override;
  // Inside a thread he wrote in, automatic mail stays with the conversation.
  if (isAutomated(input.mail) && !input.inThreadHeWrote) return 'update';
  return input.known ? 'person' : 'new';
}
