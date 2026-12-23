/** Reads one `Authentication-Results` value (RFC 8601). */
import type { AuthVerdicts, Verdict } from './types.ts';

/**
 * Splits a value into `;` sections of words, with `=` as its own word. Comments are
 * dropped and quoted strings stay whole, so text a sender chose cannot pose as a result.
 */
function sections(value: string): string[][] {
  const result: string[][] = [[]];
  let word = '';
  let comment = 0;
  let quoted = false;
  const end = () => {
    if (word) result.at(-1)?.push(word);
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
      result.push([]);
    } else if (c === '=') {
      end();
      result.at(-1)?.push('=');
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
const RANK: Record<Verdict, number> = { pass: 3, fail: 2, none: 1, unknown: 0 };

function domainOf(value: string | undefined): string | undefined {
  const domain = value
    ?.slice(value.lastIndexOf('@') + 1)
    .toLowerCase()
    .replace(/\.$/, '');
  return domain && /^[\p{L}\p{M}\p{N}_.-]+$/u.test(domain) ? domain : undefined;
}

/**
 * Verdicts from `value`, the first such header of a message, if the server that wrote it
 * is `trusted`. Anything else is all `unknown`.
 */
export function authVerdicts(value: string | undefined, trusted: string | undefined): AuthVerdicts {
  const verdicts: AuthVerdicts = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (!value || !trusted) return verdicts;
  const [server = [], ...results] = sections(value);
  if (server[0]?.toLowerCase() !== trusted.toLowerCase()) return verdicts;

  const signed = new Set<string>();
  for (const words of results) {
    const [first, ...properties] = pairs(words);
    if (!first) continue;
    const method = first[0].split('/')[0];
    if (method !== 'spf' && method !== 'dkim' && method !== 'dmarc') continue;
    const verdict = VERDICTS.get(first[1].toLowerCase()) ?? 'unknown';
    const property = new Map(properties);
    const better = RANK[verdict] > RANK[verdicts[method]];
    if (better) verdicts[method] = verdict;
    if (method === 'spf' && (better || !verdicts.spfDomain)) {
      const domain = domainOf(property.get('smtp.mailfrom'));
      if (domain) verdicts.spfDomain = domain;
    }
    if (method === 'dkim' && verdict === 'pass') {
      const domain = domainOf(property.get('header.d') ?? property.get('header.i'));
      if (domain) signed.add(domain);
    }
  }
  if (signed.size > 0) verdicts.dkimDomains = [...signed];
  return verdicts;
}
