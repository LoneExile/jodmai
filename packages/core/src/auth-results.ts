/** Reads one `Authentication-Results` value (RFC 8601). */
import { addressKey } from './address.ts';
import type { AuthVerdicts, Verdict } from './types.ts';

const MAX_DOMAINS = 10;

/**
 * Splits a value into `;` sections of words, with the `=` after a name as its own word.
 * Comments are dropped and quoted strings stay whole, so text a sender chose cannot pose
 * as a result. A later `=` belongs to the value (SRS and signature hashes hold them).
 */
function sections(value: string): string[][] {
  const result: string[][] = [[]];
  let word = '';
  let comment = 0;
  let quoted = false;
  let inValue = false;
  const end = () => {
    if (word) {
      result.at(-1)?.push(word);
      inValue = false;
    }
    word = '';
  };
  for (let i = 0; i < value.length; i++) {
    const c = value.charAt(i);
    if (c === '\\' && (quoted || comment)) {
      if (quoted) word += value.charAt(i + 1);
      i++;
    } else if (comment) {
      if (c === '(') comment++;
      else if (c === ')') comment--;
    } else if (quoted) {
      if (c === '"') quoted = false;
      else word += c;
    } else if (c === '"') quoted = true;
    else if (c === '(') {
      end();
      comment = 1;
    } else if (c === ';') {
      end();
      inValue = false;
      result.push([]);
    } else if (c === '=' && !(inValue && word)) {
      end();
      result.at(-1)?.push('=');
      inValue = true;
    } else if (/\s/.test(c)) end();
    else word += c;
  }
  end();
  return result;
}

function pairs(words: string[]): [string, string][] {
  const found: [string, string][] = [];
  for (let i = 0; i < words.length; i++) {
    const [key, sign, value] = [words[i], words[i + 1], words[i + 2]];
    if (sign !== '=' || key === undefined || value === undefined) continue;
    found.push([key.toLowerCase(), value]);
    i += 2;
  }
  return found;
}

const VERDICTS = new Map<string, Verdict>([
  ['pass', 'pass'],
  ['fail', 'fail'],
  ['hardfail', 'fail'],
  ['softfail', 'fail'],
  ['none', 'none'],
  ['neutral', 'none'],
  ['policy', 'none'],
  ['bestguesspass', 'none'],
]);

/** The domain of a value such as `a@example.com`, in the form addresses are compared in. */
function domainOf(value: string | undefined): string | undefined {
  const domain = value?.slice(value.lastIndexOf('@') + 1);
  if (!domain || !/^[\p{L}\p{M}\p{N}_.-]+$/u.test(domain)) return undefined;
  return addressKey(`x@${domain}`).slice(2) || undefined;
}

type Result = { method: string; verdict: Verdict; property: Map<string, string> };

function results(words: string[]): Result[] {
  const [first, ...properties] = pairs(words);
  if (!first) return [];
  const method = first[0].split('/')[0] as string;
  const verdict = VERDICTS.get(first[1].toLowerCase()) ?? 'unknown';
  return [{ method, verdict, property: new Map(properties) }];
}

/**
 * Verdicts from `value`, the first such header of a message, if the server that wrote it
 * is `trusted` and the message names exactly one sender. Anything else is all `unknown`.
 */
export function authVerdicts(
  value: string | undefined,
  trusted: string | undefined,
  from: string | null,
): AuthVerdicts {
  const verdicts: AuthVerdicts = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (!value || !trusted || from === null) return verdicts;
  const [server = [], ...parts] = sections(value);
  if (server[0]?.toLowerCase() !== trusted.toLowerCase()) return verdicts;
  const found = parts.flatMap(results);

  // SPF: the mail-from identity counts; a HELO name's verdict never pairs with its domain.
  const spf =
    found.find((r) => r.method === 'spf' && r.property.has('smtp.mailfrom')) ??
    found.find((r) => r.method === 'spf');
  if (spf) {
    verdicts.spf = spf.verdict;
    const domain = domainOf(spf.property.get('smtp.mailfrom'));
    if (domain) verdicts.spfDomain = domain;
  }

  const signatures = found.filter((r) => r.method === 'dkim');
  const passed = signatures.filter((r) => r.verdict === 'pass');
  verdicts.dkim =
    passed[0]?.verdict ??
    signatures.find((r) => r.verdict === 'fail')?.verdict ??
    signatures[0]?.verdict ??
    'unknown';
  const signed = new Set(
    passed.flatMap((r) => domainOf(r.property.get('header.d') ?? r.property.get('header.i')) ?? []),
  );
  if (signed.size > 0) verdicts.dkimDomains = [...signed].slice(0, MAX_DOMAINS);

  const dmarc = found.find((r) => r.method === 'dmarc');
  const about = domainOf(dmarc?.property.get('header.from'));
  // A result about another domain says nothing about the sender shown.
  if (dmarc && (about === undefined || about === domainOf(from))) verdicts.dmarc = dmarc.verdict;
  return verdicts;
}
