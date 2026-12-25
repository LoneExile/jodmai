/**
 * Sending through Cloudflare Email Sending. The request has no key that makes a second try
 * harmless, so only what provably never left is tried again.
 */
import type { OutboundSender, RecipientState, SendResult } from '../types.ts';

export type CloudflareAccount = {
  accountId: string;
  sendToken: string;
  /** Another address of the API, for a stand-in in tests. */
  apiUrl?: string;
};

const API = 'https://api.cloudflare.com/client/v4';
const TIMEOUT_MS = 60_000;

/** What a refusal means to a person. Any code not here is not taken for a refusal. */
const REFUSALS: Record<string, string> = {
  '400 10001': 'Cloudflare did not understand the request',
  '400 10200': 'the mail is too big',
  '400 10201': 'Cloudflare did not get the length of the request',
  '400 10202': 'Cloudflare says the mail is not valid',
  '400 10205': 'a recipient, or the sender, is on the suppression list',
  // Seen for a token Cloudflare does not know: a request it cannot sign in for sends nothing.
  '401 10000': 'Cloudflare refused the sending token',
  '401 10101': 'Cloudflare refused the sending token',
  '401 10103': 'the sending token is of the wrong kind',
  '403 10102': 'the sending token may not send',
  '403 10105': 'this account may not use Email Sending',
  '403 10203': 'sending is switched off for this domain or account',
  '403 10204': 'this sender domain is not set up for sending',
  '403 10207': 'Cloudflare has paused sending for this account',
  '403 10208': 'this plan sends only to verified addresses',
  '404 10000': 'no such account: check the account id',
};
const AGAIN = new Set(['409 10206', '429 10004', '503 10100']);

const CERTIFICATE =
  /^(ERR_TLS_CERT_|CERT_|UNABLE_TO_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED|UND_ERR_CONNECT_TIMEOUT$)/;

/** Whether the failure is of making the connection: nothing of the request was written. */
function neverLeft(error: unknown): boolean {
  const cause = (error as { cause?: unknown }).cause ?? error;
  if (cause instanceof AggregateError) return cause.errors.every(neverLeft);
  const { code = '', syscall } = cause as { code?: string; syscall?: string };
  return syscall === 'connect' || syscall === 'getaddrinfo' || CERTIFICATE.test(code);
}

type Answer = {
  success?: boolean;
  errors?: { code?: number }[];
  result?: {
    message_id?: string;
    delivered?: string[];
    queued?: string[];
    permanent_bounces?: string[];
    suppressed_recipients?: string[];
  } | null;
};

function states(
  recipients: string[],
  result: NonNullable<Answer['result']>,
): { address: string; state: RecipientState['state'] }[] {
  const listed = (list: string[] | undefined) =>
    new Set((list ?? []).map((address) => address.toLowerCase()));
  const delivered = listed(result.delivered);
  const bounced = listed(result.permanent_bounces);
  const suppressed = listed(result.suppressed_recipients);
  return recipients.map((address) => {
    const key = address.toLowerCase();
    const state = bounced.has(key)
      ? 'bounced'
      : suppressed.has(key)
        ? 'suppressed'
        : delivered.has(key)
          ? 'delivered'
          : 'queued';
    return { address, state };
  });
}

async function read(response: Response, recipients: string[]): Promise<SendResult> {
  const answer = (await response.json().catch(() => undefined)) as Answer | undefined;
  const { status } = response;
  const id = answer?.result?.message_id;
  if (status === 200 && answer?.success === true && answer.result && id) {
    return {
      kind: 'accepted',
      providerMessageId: id,
      recipients: states(recipients, answer.result),
    };
  }
  const code = answer?.errors?.[0]?.code;
  const said = `${status} ${code}`;
  if (AGAIN.has(said)) {
    const seconds = Number(response.headers.get('retry-after'));
    return {
      kind: 'retry',
      reason: 'Cloudflare cannot take the mail yet',
      ...(seconds > 0 && { afterMs: seconds * 1000 }),
    };
  }
  const refusal = REFUSALS[said];
  if (refusal) return { kind: 'refused', code: String(code), reason: refusal };
  // With its code: a token held to other addresses is answered 9109, which says why, though
  // nothing Cloudflare publishes promises that it is said before the mail is taken.
  const answered = code ? `${status} (${code})` : status;
  return {
    kind: 'unknown',
    reason: `Cloudflare answered ${answered}; the mail may have been sent`,
  };
}

export function cloudflareOutbound(
  { accountId, sendToken, apiUrl = API }: CloudflareAccount,
  fetcher: typeof fetch = fetch,
): OutboundSender {
  const url = `${apiUrl}/accounts/${encodeURIComponent(accountId)}/email/sending/send_raw`;
  return {
    async send({ from, recipients, mime }) {
      let text: string;
      try {
        // The API takes the message as text: bytes that are none would arrive changed.
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(mime);
      } catch {
        return {
          kind: 'refused',
          code: 'encoding',
          reason: 'the mail holds bytes that are no text',
        };
      }
      let response: Response;
      try {
        response = await fetcher(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${sendToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from, recipients, mime_message: text }),
          // The token and the mail go to this address and to no other.
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        return neverLeft(error)
          ? { kind: 'retry', reason: 'Cloudflare cannot be reached' }
          : { kind: 'unknown', reason: 'the connection broke while the mail was being sent' };
      }
      return read(response, recipients);
    },
  };
}
