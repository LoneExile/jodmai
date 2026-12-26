/** The thread that does all reading of mail bytes; see reader.ts. */
import { parentPort } from 'node:worker_threads';
import { defuse, forwarded, remotePictures } from '@jodmai/core/defuse';
import {
  MailTooComplex,
  parseHeaders,
  parseMail,
  readParts,
  UnreadableMail,
} from '@jodmai/core/mime';

export type Job =
  | { op: 'parse' | 'headers'; raw: Uint8Array; trustedAuthServId?: string | undefined }
  | { op: 'defuse'; html: string }
  | { op: 'pictures'; html: string }
  | { op: 'forward'; html: string; suspicious: boolean }
  /** Without bytes: a part of the mail this thread read last. */
  | { op: 'part'; key: string; raw?: Uint8Array | undefined; partId: string };

export type Reply =
  { ok: true; value: unknown } | { ok: false; tooComplex: boolean; message: string };

/** The parts of the last mail asked for: a page asks for its pictures all at once. */
let kept: { key: string; parts: Awaited<ReturnType<typeof readParts>> } | null = null;

async function part(key: string, raw: Uint8Array | undefined, partId: string) {
  if (raw) {
    kept = null;
    kept = { key, parts: await readParts(raw) };
  }
  if (kept?.key !== key) throw new Error('the mail asked for is not held');
  return kept.parts.get(partId) ?? null;
}

async function run(job: Job): Promise<unknown> {
  if (job.op === 'part') return part(job.key, job.raw, job.partId);
  if (job.op === 'defuse') return defuse(job.html);
  if (job.op === 'pictures') return remotePictures(job.html);
  // A suspicious one is sent on with its links off too, as it is read.
  if (job.op === 'forward') {
    return forwarded(job.suspicious ? defuse(job.html).html : job.html, job.suspicious);
  }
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
