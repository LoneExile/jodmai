/**
 * Some senders cut an encoded word (RFC 2047) in the middle of a character. Neighbouring
 * words in one charset are merged, byte for byte, before anything decodes them.
 */
const WORD = /=\?([^?\s*]+)(?:\*[^?\s]*)?\?([bq])\?([^?\s]*)\?=/gi;
const NOT_ASCII = /[^\p{ASCII}]/u;

/** Words of one run, their bytes, and the source they were written as. */
type Run = { charset: string; bytes: number[]; words: number; source: string };

function bytesOf(encoding: string, text: string): number[] {
  if (encoding.toLowerCase() === 'b') {
    const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
    const whole = clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0));
    return Array.from(atob(whole), (c) => c.charCodeAt(0));
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const hex = text[i] === '=' ? /^[\da-f]{2}/i.exec(text.slice(i + 1, i + 3))?.[0] : undefined;
    if (hex) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else bytes.push(text[i] === '_' ? 32 : text.charCodeAt(i) & 0xff);
  }
  return bytes;
}

/** A single word stays as written: only a cut between words needs repair. */
function written({ charset, bytes, words, source }: Run): string {
  if (words < 2) return source;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `=?${charset}?B?${btoa(binary)}?=`;
}

export function mergeEncodedWords(value: string): string {
  let result = '';
  let done = 0;
  let run: Run | null = null;
  for (const match of value.matchAll(WORD)) {
    const [whole, charset = '', encoding = '', text = ''] = match;
    const between = value.slice(done, match.index);
    done = match.index + whole.length;
    // Raw 8-bit text inside a word is broken already, but the decoder still reads it.
    const raw = NOT_ASCII.test(text);
    const name = raw ? '' : charset.toLowerCase();
    const bytes = raw ? [] : bytesOf(encoding, text);
    if (run && name && run.charset === name && !between.trim()) {
      for (const byte of bytes) run.bytes.push(byte);
      run.words++;
      run.source += between + whole;
      continue;
    }
    if (run) result += written(run);
    result += between;
    run = { charset: name, bytes, words: 1, source: whole };
  }
  if (run) result += written(run);
  return result + value.slice(done);
}
