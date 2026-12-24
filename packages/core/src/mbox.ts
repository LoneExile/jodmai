/**
 * Reads an mbox file (mboxrd quoting) one message at a time. A `From ` line with a date,
 * followed by a header, starts a message; with only one of the two it might, and then
 * nothing is split and the place is reported.
 */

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

/** As much of a `From ` line and of the line after it as says what they are. */
const LOOKED_AT = 500;
const TIME = /\d\d?:\d\d/;
const YEAR = /(?:19[7-9]\d|2\d{3})(?!\d)/;
const MONTH = /(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/;
const HEADER = /^[!-9;-~]{1,100}:/;

function lineAt(block: Uint8Array, start: number): string {
  const end = block.indexOf(10, start);
  const stop = Math.min(end < 0 ? block.length : end, start + LOOKED_AT);
  return String.fromCharCode(...block.subarray(start, stop));
}

/** Whether a `From ` line further down starts a message: yes, no, or it cannot be told. */
function startsMessage(block: Uint8Array, start: number, next: number): boolean | 'doubt' {
  // After the sender.
  const said = lineAt(block, start).slice(SEPARATOR.length);
  const dated = TIME.test(said) && YEAR.test(said) && MONTH.test(said);
  const headed = next < block.length && HEADER.test(lineAt(block, next));
  return dated && headed ? true : dated || headed ? 'doubt' : false;
}

/**
 * Blocks of whole lines, whatever the chunk boundaries were; only the last block may
 * lack an ending. A block ends with a `From ` line only at the end of the file, so that
 * the line after one is always at hand. Lines are not cut apart here: a mail of nothing
 * but short lines would cost an object for each.
 */
async function* blocks(input: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  let pending: Uint8Array[] = [];
  for await (const chunk of input) {
    // A copy: the reader may reuse its buffer.
    const bytes = new Uint8Array(chunk);
    pending.push(bytes);
    if (bytes.indexOf(10) < 0) continue;
    const whole = pending.length === 1 ? bytes : join(pending);
    let end = whole.lastIndexOf(10) + 1;
    const last = end < 2 ? 0 : whole.lastIndexOf(10, end - 2) + 1;
    if (startsWith(whole, last)) end = last;
    if (end > 0) yield whole.subarray(0, end);
    pending = end === 0 ? [whole] : end < whole.length ? [whole.subarray(end)] : [];
  }
  if (pending.length > 0) yield join(pending);
}

type Message = { parts: Uint8Array[]; blank: number; from: Uint8Array };

/** The blank line before the next separator belongs to the file, not to the message. */
function bytesOf({ parts, blank }: Message): Uint8Array {
  const whole = join(parts);
  return blank ? whole.subarray(0, whole.length - blank) : whole;
}

export type SplitReport = {
  /** The `From ` line of each message, just before the message is given: it holds when it
   * was received. */
  from?: (line: string) => void;
  /** A line that may start another message inside the one being read. */
  doubt?: (at: { message: number; line: number }) => void;
};

export async function* splitMbox(
  input: AsyncIterable<Uint8Array>,
  report: SplitReport = {},
): AsyncIterable<Uint8Array> {
  let message: Message | null = null;
  const give = ({ from }: Message) => report.from?.(new TextDecoder().decode(from).trimEnd());
  /** Length of the blank line just read, 0 when the last line had text. */
  let blank = 0;
  let first = true;
  let opening = true;
  let messages = 0;
  let line = 0;

  for await (let block of blocks(input)) {
    if (opening && BOM.every((byte, i) => block[i] === byte)) block = block.subarray(BOM.length);
    opening = false;
    /** Start of the span not yet given to the message. */
    let kept = 0;
    for (let start = 0; start < block.length; ) {
      const newline = block.indexOf(10, start);
      const end = newline < 0 ? block.length : newline + 1;
      line++;
      const marked = startsWith(block, start);
      const starts = marked && (first || startsMessage(block, start, end));
      if (starts === 'doubt') report.doubt?.({ message: messages, line });
      if (starts === true) {
        if (message) {
          message.parts.push(block.subarray(kept, start));
          message.blank = blank;
          give(message);
          yield bytesOf(message);
        }
        message = { parts: [], blank: 0, from: block.subarray(start, end) };
        messages++;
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
