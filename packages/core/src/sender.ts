/** What can be said about who sent a message. Every input is the sender's to choose. */
import { domainToUnicode } from 'node:url';
import { addressKey } from './address.ts';
import type { AuthVerdicts, ParsedMail } from './types.ts';

export type Category = 'person' | 'update' | 'new';
export type ImpersonationSign = 'name_address_mismatch' | 'lookalike_domain';

const domainOf = (address: string): string => {
  const key = addressKey(address);
  return key.slice(key.lastIndexOf('@') + 1);
};

/** A pass of SPF or DKIM counts when it is for the From domain or one below it. */
function alignedPass(auth: AuthVerdicts, fromAddress: string): boolean {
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

/** The mailbox without its plus tag: `support+t1@` is `support@`. */
const untagged = (address: string): string => {
  const key = addressKey(address);
  const plus = key.indexOf('+');
  const at = key.lastIndexOf('@');
  return plus > 0 && plus < at ? key.slice(0, plus) + key.slice(at) : key;
};

function namesAnotherAddress(name: string, address: string): boolean {
  const own = untagged(address);
  // A full-width @ reads as one, and so does an ideographic full stop.
  const plain = name.normalize('NFKC').replaceAll('\u3002', '.');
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
          untagged(word) !== own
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

export function impersonationSigns(mail: ParsedMail): ImpersonationSign[] {
  const { from } = mail;
  if (!from) return [];
  const signs: ImpersonationSign[] = [];
  if (from.name && namesAnotherAddress(from.name, from.address)) {
    signs.push('name_address_mismatch');
  }
  if (looksAlike(from.address)) signs.push('lookalike_domain');
  return signs;
}

const NO_REPLY = /(^|[-_.+])(no|do[-_.]?not)[-_.]?reply($|[-_.+])/;

/** List, bulk or automatic mail: nobody typed this one to him. */
export function isAutomated(mail: ParsedMail): boolean {
  const local = mail.from ? addressKey(mail.from.address).split('@')[0] : '';
  return (
    mail.listId !== null ||
    mail.listUnsubscribe ||
    (mail.autoSubmitted !== null && mail.autoSubmitted !== 'no') ||
    ['bulk', 'list', 'junk'].includes(mail.precedence ?? '') ||
    NO_REPLY.test(local ?? '')
  );
}

export function senderCategory(input: {
  /** He has written to this sender or accepted them. */
  known: boolean;
  override: Category | null;
  mail: ParsedMail;
  inThreadHeWrote: boolean;
}): Category {
  if (input.override) return input.override;
  // Inside a thread he wrote in, automatic mail stays with the conversation.
  if (isAutomated(input.mail) && !input.inThreadHeWrote) return 'update';
  return input.known ? 'person' : 'new';
}
