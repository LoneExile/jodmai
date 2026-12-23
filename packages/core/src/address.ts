import { addressParser } from 'postal-mime';
import type { Addr } from './types.ts';

const MAILBOX = /^[^\s@<>()[\]\\,;:"\p{Cc}]+@[^\s@<>()[\]\\,;:"\p{Cc}]+$/u;

/** One mailbox, with or without a display name; anything else is null. */
export function parseAddress(input: string): Addr | null {
  if (/[\r\n\0]/.test(input)) return null;
  const text = input.trim();
  // Without angle brackets the header parser would read `a b@x` as a name and an address.
  if (!text.includes('<')) return MAILBOX.test(text) ? { address: text } : null;
  const [only, ...rest] = addressParser(text);
  if (!only || rest.length > 0 || !only.address || !MAILBOX.test(only.address)) return null;
  return only.name ? { address: only.address, name: only.name } : { address: only.address };
}

/**
 * Characters a URL host would decode or split on. A domain holding one is left
 * as written, so that it can never turn into another domain's key.
 */
const URL_SYNTAX = /[%/?#:@\\[\]\s]/;
const NOT_ASCII = /[^\p{ASCII}]/u;

function punycode(domain: string): string {
  // Longer than any domain name: encoding it would cost the square of its length.
  if (domain.length > 253 || !NOT_ASCII.test(domain) || URL_SYNTAX.test(domain)) return domain;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return domain;
  }
}

/** The mailbox of a comparison key without its plus tag: `support+t1@` is `support@`. */
export function untagged(key: string): string {
  const plus = key.indexOf('+');
  const at = key.lastIndexOf('@');
  return plus > 0 && plus < at ? key.slice(0, plus) + key.slice(at) : key;
}

/** The form addresses are compared in: lower case, punycode domain, no trailing dot. */
export function addressKey(address: string): string {
  const text = address.trim().toLowerCase();
  const at = text.lastIndexOf('@');
  if (at < 0) return text;
  // The lookbehind: without it a run of dots is read again from each of them.
  const domain = punycode(text.slice(at + 1)).replace(/(?<!\.)\.+$/, '');
  return `${text.slice(0, at)}@${domain}`;
}
