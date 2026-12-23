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
  if (auth.dmarc === 'fail') return true;
  return (auth.spf === 'fail' || auth.dkim === 'fail') && !alignedPass(auth, fromAddress);
}

const BETWEEN_WORDS = /[\s<>()"',;:]+/;

function namesAnotherAddress(name: string, address: string): boolean {
  const own = addressKey(address);
  // Word by word: a pattern over the whole name would be retried from every letter.
  // NFKC: a full-width @ reads as one.
  return name
    .normalize('NFKC')
    .split(BETWEEN_WORDS)
    .some((word) => {
      const at = word.indexOf('@');
      const written = at > 0 && at === word.lastIndexOf('@') && word.indexOf('.', at + 2) > 0;
      return written && addressKey(word) !== own;
    });
}

// Cyrillic and Greek letters that pass for Latin ones.
const CONFUSABLE =
  /^[\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u04bb\u051b\u051d\u04cf\u043a\u043c\u043d\u0442\u0432\u03bf\u03b1\u03bd\u03c1\u03c4\u03c5\u03b9\u03ba\u03c7\d-]+$/u;
const LATIN = /\p{Script=Latin}/u;
const PASSES_FOR_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u;

/** A domain written to be read as another one. */
function looksAlike(address: string): boolean {
  const labels = domainToUnicode(domainOf(address)).split('.');
  const latinEnding = /^[a-z]+$/.test(labels.at(-1) ?? '');
  return labels.some(
    (label) =>
      (LATIN.test(label) && PASSES_FOR_LATIN.test(label)) ||
      (latinEnding && PASSES_FOR_LATIN.test(label) && CONFUSABLE.test(label)),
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
