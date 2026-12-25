/**
 * The mail loop's settings, from the environment alone: the addresses and keys of a real run
 * never appear in this repository. `LOOP_STAND_IN=1` runs it against the stand-in instead.
 */
import { STAND_IN } from './stand-in-env.ts';

if (process.env.LOOP_STAND_IN) Object.assign(process.env, STAND_IN);

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`the mail loop needs ${name}`);
  return value;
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
  account: need('MAIL_ACCOUNT_ID'),
  /** Set for a stand-in only. */
  apiUrl: process.env.MAIL_API_URL || undefined,
  peerToken: need('LOOP_PEER_SEND_TOKEN'),
  peerBucket: {
    bucket: need('LOOP_PEER_BUCKET'),
    endpoint: need('LOOP_PEER_ENDPOINT'),
    accessKeyId: need('LOOP_PEER_ACCESS_KEY_ID'),
    secretAccessKey: need('LOOP_PEER_SECRET_ACCESS_KEY'),
    prefix: need('LOOP_PEER_PREFIX'),
  },
  /** Whether delivery events reach the app: they need a queue subscribed at the provider. */
  events: process.env.LOOP_EVENTS === '1',
  /** How long a mail may take, and how long the other side turns one away before taking it. */
  waitMs: Number(process.env.LOOP_WAIT_MINUTES || 5) * 60_000,
  retryMs: Number(process.env.LOOP_RETRY_MINUTES || 0) * 60_000,
  bigMegabytes: Number(process.env.LOOP_BIG_MB || 18),
  /** Where the stored copies are written for checks made outside, such as of their DKIM. */
  evidence: process.env.LOOP_EVIDENCE || undefined,
};
// What the app itself reads is checked here too, so that a missing one is said before it starts.
for (const name of ['MAIL_BUCKET', 'MAIL_ENDPOINT', 'MAIL_ACCESS_KEY_ID']) need(name);
for (const name of ['MAIL_SECRET_ACCESS_KEY', 'MAIL_SEND_TOKEN']) need(name);
