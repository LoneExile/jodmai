/**
 * Reads mail in a thread of its own. Whatever a message does to the parser, known or not,
 * it cannot stall the server: the thread has a deadline and a memory limit, and is thrown
 * away when either is passed.
 */
import { Worker } from 'node:worker_threads';
import { MailTooComplex, UnreadableMail } from '@jodmai/core/mime';
import type { ParsedMail } from '@jodmai/core/types';
import type { Job, Reply } from './reader-worker.ts';

export type MailPart = { filename: string; contentType: string; bytes: Uint8Array };

export type MailReader = {
  /** @throws {UnreadableMail} or {MailTooComplex}; anything else is a fault of the server. */
  parse(raw: Uint8Array, trustedAuthServId?: string): Promise<ParsedMail>;
  /** What the header block alone says, when the whole cannot be read. */
  headers(raw: Uint8Array, trustedAuthServId?: string): Promise<ParsedMail>;
  part(raw: Uint8Array, partId: string): Promise<MailPart | null>;
  close(): Promise<void>;
};

// Source runs as TypeScript, the built server as JavaScript beside this file.
const SCRIPT = new URL(
  `./reader-worker.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`,
  import.meta.url,
);

export function createMailReader({ deadlineMs = 10_000, memoryMb = 512 } = {}): MailReader {
  let worker: Worker | null = null;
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
  function next<T>(job: Job): Promise<T> {
    const result = queue.then(() => send<T>(job));
    queue = result.catch(() => {});
    return result;
  }

  return {
    parse: (raw, trustedAuthServId) => next({ op: 'parse', raw, trustedAuthServId }),
    headers: (raw, trustedAuthServId) => next({ op: 'headers', raw, trustedAuthServId }),
    part: (raw, partId) => next({ op: 'part', raw, partId }),
    async close() {
      await queue;
      await worker?.terminate();
    },
  };
}
