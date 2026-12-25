/**
 * The mail loop's settings, from the environment alone: the addresses and keys of a real run
 * never appear in this repository. `LOOP_STAND_IN=1` runs it against the stand-in instead.
 * All are named `LOOP_`, so that a server's own `.env` is never taken for them.
 */
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAND_IN } from './stand-in-env.ts';

if (process.env.LOOP_STAND_IN) Object.assign(process.env, STAND_IN);

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`the mail loop needs ${name}`);
  return value;
}

/** Where copies of real mail may be written: nowhere in the repository. */
function outside(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const from = relative(fileURLToPath(new URL('../../..', import.meta.url)), path);
  if (isAbsolute(path) && (from === '..' || from.startsWith(`..${sep}`))) return path;
  throw new Error('LOOP_EVIDENCE must be an absolute path outside the repository');
}

export const PORT = Number(process.env.LOOP_PORT || 3320);
export const ORIGIN = `http://localhost:${PORT}`;
export const SETUP_CODE = 'LOOP-SETUP-CODE-0001';

export const settings = {
  /** Jodmai's address, and the other side's: one to write with, the rest to send to. */
  me: need('LOOP_ME').toLowerCase(),
  peer: need('LOOP_PEER').toLowerCase(),
  bcc: need('LOOP_BCC').toLowerCase(),
  bounce: need('LOOP_BOUNCE').toLowerCase(),
  defer: need('LOOP_DEFER').toLowerCase(),
  account: need('LOOP_ACCOUNT_ID'),
  /** Where sends go if not to Cloudflare itself: a stand-in, or a relay that holds the token. */
  apiUrl: process.env.LOOP_API_URL || undefined,
  /** What Jodmai itself sends and fetches with. */
  sendToken: need('LOOP_SEND_TOKEN'),
  bucket: {
    bucket: need('LOOP_BUCKET'),
    endpoint: need('LOOP_ENDPOINT'),
    accessKeyId: need('LOOP_ACCESS_KEY_ID'),
    secretAccessKey: need('LOOP_SECRET_ACCESS_KEY'),
    sessionToken: process.env.LOOP_SESSION_TOKEN || undefined,
  },
  peerToken: need('LOOP_PEER_SEND_TOKEN'),
  peerBucket: {
    bucket: need('LOOP_PEER_BUCKET'),
    endpoint: need('LOOP_PEER_ENDPOINT'),
    accessKeyId: need('LOOP_PEER_ACCESS_KEY_ID'),
    secretAccessKey: need('LOOP_PEER_SECRET_ACCESS_KEY'),
    sessionToken: process.env.LOOP_PEER_SESSION_TOKEN || undefined,
    prefix: need('LOOP_PEER_PREFIX'),
  },
  /** Whether delivery events reach the app: they need a queue subscribed at the provider. */
  events: process.env.LOOP_EVENTS === '1',
  /** How long a mail may take, and how long the other side turns one away before taking it. */
  waitMs: Number(process.env.LOOP_WAIT_MINUTES || 5) * 60_000,
  retryMs: Number(process.env.LOOP_RETRY_MINUTES || 0) * 60_000,
  bigMegabytes: Number(process.env.LOOP_BIG_MB || 18),
  /** Where the stored copies are written for checks made outside, such as of their DKIM. */
  evidence: outside(process.env.LOOP_EVIDENCE),
};
