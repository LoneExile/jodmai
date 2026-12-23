/** Reads an mbox file (mboxrd quoting) one message at a time. */

const SEPARATOR = 'From ';
const QUOTE = '>'.charCodeAt(0);
const BOM = [0xef, 0xbb, 0xbf];

function startsWith(bytes: Uint8Array, at: number): boolean {
  for (let i = 0; i < SEPARATOR.length; i++) {
    if (bytes[at + i] !== SEPARATOR.charCodeAt(i)) return false;
  }
  return true;
}

function join(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.length;
  }
  return whole;
}

/**
 * Blocks of whole lines, whatever the chunk boundaries were; only the last block may
 * lack an ending. Lines are not cut apart here: a mail of nothing but short lines would
 * cost an object for each.
 */
async function* blocks(input: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  let pending: Uint8Array[] = [];
  for await (const chunk of input) {
    // A copy: the reader may reuse its buffer.
    const bytes = new Uint8Array(chunk);
    const end = bytes.lastIndexOf(10) + 1;
    if (end === 0) {
      pending.push(bytes);
      continue;
    }
    pending.push(bytes.subarray(0, end));
    yield pending.length === 1 ? (pending[0] as Uint8Array) : join(pending);
    pending = end < bytes.length ? [bytes.subarray(end)] : [];
  }
  if (pending.length > 0) yield join(pending);
}

type Message = { parts: Uint8Array[]; blank: number; from: Uint8Array };

/** The blank line before the next separator belongs to the file, not to the message. */
function bytesOf({ parts, blank }: Message): Uint8Array {
  const whole = join(parts);
  return blank ? whole.subarray(0, whole.length - blank) : whole;
}

/**
 * @param onFrom is told the `From ` line of each message just before the message is given,
 * since that line holds when it was received.
 */
export async function* splitMbox(
  input: AsyncIterable<Uint8Array>,
  onFrom?: (line: string) => void,
): AsyncIterable<Uint8Array> {
  let message: Message | null = null;
  const give = ({ from }: Message) => onFrom?.(new TextDecoder().decode(from).trimEnd());
  /** Length of the blank line just read, 0 when the last line had text. */
  let blank = 0;
  let first = true;

  for await (let block of blocks(input)) {
    if (first && BOM.every((byte, i) => block[i] === byte)) block = block.subarray(BOM.length);
    /** Start of the span not yet given to the message. */
    let kept = 0;
    for (let start = 0; start < block.length; ) {
      const newline = block.indexOf(10, start);
      const end = newline < 0 ? block.length : newline + 1;
      if ((first || blank) && startsWith(block, start)) {
        if (message) {
          message.parts.push(block.subarray(kept, start));
          message.blank = blank;
          give(message);
          yield bytesOf(message);
        }
        message = { parts: [], blank: 0, from: block.subarray(start, end) };
        kept = end;
        blank = 0;
        first = false;
      } else {
        const ended =
          newline >= 0 && (end - start === 1 || (end - start === 2 && block[start] === 13));
        const empty = ended ? end - start : 0;
        if (!message && !empty) throw new Error('not an mbox file: it does not start with "From "');
        // `>From `, `>>From `, … lose one `>`.
        let quotes = start;
        while (block[quotes] === QUOTE) quotes++;
        if (message && quotes > start && startsWith(block, quotes)) {
          message.parts.push(block.subarray(kept, start));
          kept = start + 1;
        }
        blank = empty;
      }
      start = end;
    }
    if (message && kept < block.length) message.parts.push(block.subarray(kept));
  }
  if (message) {
    message.blank = blank;
    give(message);
    yield bytesOf(message);
  }
}
