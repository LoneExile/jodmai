/** The thread that does all reading of mail bytes; see reader.ts. */
import { parentPort } from 'node:worker_threads';
import {
  MailTooComplex,
  parseHeaders,
  parseMail,
  readPart,
  UnreadableMail,
} from '@jodmai/core/mime';

export type Job =
  | { op: 'parse' | 'headers'; raw: Uint8Array; trustedAuthServId?: string | undefined }
  | { op: 'part'; raw: Uint8Array; partId: string };

export type Reply =
  { ok: true; value: unknown } | { ok: false; tooComplex: boolean; message: string };

function run(job: Job): Promise<unknown> {
  if (job.op === 'part') return readPart(job.raw, job.partId);
  const read = job.op === 'parse' ? parseMail : parseHeaders;
  return read(job.raw, job.trustedAuthServId ? { trustedAuthServId: job.trustedAuthServId } : {});
}

parentPort?.on('message', async (job: Job) => {
  let reply: Reply;
  try {
    reply = { ok: true, value: await run(job) };
  } catch (error) {
    // Anything else is a fault of ours: let it end the thread and reach the caller.
    if (!(error instanceof UnreadableMail)) throw error;
    reply = { ok: false, tooComplex: error instanceof MailTooComplex, message: error.message };
  }
  parentPort?.postMessage(reply);
});
