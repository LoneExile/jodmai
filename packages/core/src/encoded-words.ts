/**
 * Some senders cut an encoded word (RFC 2047) in the middle of a character. Neighbouring
 * words in one charset are merged, byte for byte, before anything decodes them.
 */
const WORD = /=\?([^?\s*]+)(?:\*[^?\s]*)?\?([bq])\?([^?\s]*)\?=/gi;

type Word = { charset: string; bytes: number[] };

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

function write({ charset, bytes }: Word): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `=?${charset}?B?${btoa(binary)}?=`;
}

export function mergeEncodedWords(value: string): string {
  let result = '';
  let done = 0;
  let run: Word | null = null;
  for (const match of value.matchAll(WORD)) {
    const [whole, charset = '', encoding = '', text = ''] = match;
    const between = value.slice(done, match.index);
    done = match.index + whole.length;
    const bytes = bytesOf(encoding, text);
    if (run && !between.trim() && run.charset === charset.toLowerCase()) {
      for (const byte of bytes) run.bytes.push(byte);
      continue;
    }
    if (run) result += write(run);
    result += between;
    run = { charset: charset.toLowerCase(), bytes };
  }
  if (run) result += write(run);
  return result + value.slice(done);
}
