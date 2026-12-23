/** Reads an mbox file (mboxrd quoting) one message at a time. */

const SEPARATOR = 'From ';
const QUOTE = '>'.charCodeAt(0);

function startsWith(line: Uint8Array, at: number): boolean {
  for (let i = 0; i < SEPARATOR.length; i++) {
    if (line[at + i] !== SEPARATOR.charCodeAt(i)) return false;
  }
  return true;
}

/** `>From `, `>>From `, … lose one `>`. */
function unquote(line: Uint8Array): Uint8Array {
  let quotes = 0;
  while (line[quotes] === QUOTE) quotes++;
  return quotes > 0 && startsWith(line, quotes) ? line.subarray(1) : line;
}

const isBlank = (line: Uint8Array): boolean =>
  line.length === 0 || line[0] === 10 || (line[0] === 13 && line[1] === 10);

function join(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.length;
  }
  return whole;
}

/** Lines with their endings, whatever the chunk boundaries were. */
async function* lines(input: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  let pending: Uint8Array[] = [];
  for await (const chunk of input) {
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, end + 1));
      yield join(pending);
      pending = [];
      start = end + 1;
    }
    // A copy: the reader may reuse the chunk.
    if (start < chunk.length) pending.push(chunk.slice(start));
  }
  if (pending.length > 0) yield join(pending);
}

/** The blank line before the next separator belongs to the file, not to the message. */
const message = (collected: Uint8Array[]): Uint8Array =>
  join(isBlank(collected.at(-1) ?? new Uint8Array()) ? collected.slice(0, -1) : collected);

export async function* splitMbox(input: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  let current: Uint8Array[] | null = null;
  let afterBlank = true;
  for await (const line of lines(input)) {
    if (afterBlank && startsWith(line, 0)) {
      if (current) yield message(current);
      current = [];
      afterBlank = false;
      continue;
    }
    afterBlank = isBlank(line);
    if (current) current.push(unquote(line));
    else if (!afterBlank) throw new Error('not an mbox file: it does not start with "From "');
  }
  if (current) yield message(current);
}
