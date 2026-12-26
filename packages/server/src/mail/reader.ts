/**
 * Reads mail in a thread of its own. Whatever a message does to the parser, known or not,
 * it cannot stall the server: the thread has a deadline and a memory limit, and is thrown
 * away when either is passed.
 */
import { Worker } from 'node:worker_threads';
import type { Defused } from '@jodmai/core/defuse';
import { MailTooComplex, UnreadableMail } from '@jodmai/core/mime';
import type { ParsedMail } from '@jodmai/core/types';
import type { Job, Reply } from './reader-worker.ts';

export type MailPart = { filename: string; contentType: string; bytes: Uint8Array };

export type MailReader = {
  /** @throws {UnreadableMail} or {MailTooComplex}; anything else is a fault of the server. */
  parse(raw: Uint8Array, trustedAuthServId?: string): Promise<ParsedMail>;
  /** What the header block alone says, when the whole cannot be read. */
  headers(raw: Uint8Array, trustedAuthServId?: string): Promise<ParsedMail>;
  /**
   * One attachment of a stored mail. The bytes are loaded only when this thread does not
   * hold that mail already, and only when its turn has come.
   */
  part(key: string, load: () => Promise<Uint8Array>, partId: string): Promise<MailPart | null>;
  /** The HTML with every link's target taken out, and where they went. */
  defuse(html: string): Promise<Defused>;
  /** The addresses elsewhere that the pictures of the HTML name. */
  pictures(html: string): Promise<string[]>;
  /** The HTML made fit to stand under his own words in a forward. */
  forward(html: string, suspicious: boolean): Promise<string>;
  close(): Promise<void>;
};

// Source runs as TypeScript, the built server as JavaScript beside this file.
const SCRIPT = new URL(
  `./reader-worker.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`,
  import.meta.url,
);

export function createMailReader({ deadlineMs = 10_000, memoryMb = 256 } = {}): MailReader {
  let worker: Worker | null = null;
  /** The mail whose parts the thread holds. */
  let held: { thread: Worker; key: string } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function start(): Worker {
    const started = new Worker(SCRIPT, {
      resourceLimits: { maxOldGenerationSizeMb: memoryMb },
    });
    // Without a listener, a thread that dies between two messages ends the process.
    started.on('error', () => {});
    started.on('exit', () => {
      if (worker === started) worker = null;
    });
    worker = started;
    return started;
  }

  function send<T>(job: Job): Promise<T> {
    const thread = worker ?? start();
    return new Promise<T>((resolve, reject) => {
      const settle = (outcome: () => void) => {
        clearTimeout(timer);
        thread.off('message', answered).off('error', failed).off('exit', gone);
        outcome();
      };
      const discard = (reason: Error) =>
        settle(() => {
          if (worker === thread) worker = null;
          void thread.terminate();
          reject(reason);
        });
      const answered = (reply: Reply) =>
        settle(() => {
          if (reply.ok) return resolve(reply.value as T);
          const Refusal = reply.tooComplex ? MailTooComplex : UnreadableMail;
          reject(new Refusal(reply.message));
        });
      const failed = (error: Error & { code?: string }) =>
        discard(
          error.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? new MailTooComplex('reading the message needs too much memory')
            : error,
        );
      const gone = () => discard(new Error('the mail reader stopped'));
      const timer = setTimeout(
        () => discard(new MailTooComplex('reading the message took too long')),
        deadlineMs,
      );
      thread.on('message', answered).on('error', failed).on('exit', gone);
      thread.postMessage(job);
    });
  }

  /** One message at a time: a deadline is for that message's work alone. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  const next = <T>(job: Job) => inTurn(() => send<T>(job));

  const part: MailReader['part'] = (key, load, partId) =>
    inTurn(async () => {
      const holds = held !== null && held.key === key && held.thread === worker;
      const raw = holds ? undefined : await load();
      held = null;
      const found = await send<MailPart | null>({ op: 'part', key, raw, partId });
      held = worker && { thread: worker, key };
      return found;
    });

  return {
    parse: (raw, trustedAuthServId) => next({ op: 'parse', raw, trustedAuthServId }),
    headers: (raw, trustedAuthServId) => next({ op: 'headers', raw, trustedAuthServId }),
    part,
    defuse: (html) => next({ op: 'defuse', html }),
    pictures: (html) => next({ op: 'pictures', html }),
    forward: (html, suspicious) => next({ op: 'forward', html, suspicious }),
    async close() {
      await queue;
      await worker?.terminate();
    },
  };
}
