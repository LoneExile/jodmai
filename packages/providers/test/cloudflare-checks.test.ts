import { parseMail } from '@jodmai/core/mime';
import { headerFields } from '@jodmai/core/spam';
import { AUTH_SERV_ID, cloudflareChecks } from '@jodmai/providers/cloudflare/inbound';
import { describe, expect, it } from 'vitest';

const PASS =
  'spf=pass smtp.mailfrom=a.example; dkim=pass header.d=a.example; dmarc=pass header.from=a.example';
const FAIL = 'spf=fail smtp.mailfrom=a.example; dkim=none; dmarc=fail header.from=a.example';

/** What Cloudflare writes above a mail, in its order; `score` null where it gives none. */
const written = (verdicts: string, score: number | null) => [
  'Received: from out.a.example (192.0.2.1) by mx.cloudflare.net; Tue, 1 Dec 2026 00:00:00 +0000',
  'ARC-Seal: i=1; a=rsa-sha256; cv=none; d=email.example; b=x',
  'ARC-Message-Signature: i=1; a=rsa-sha256; d=email.example; b=x',
  `ARC-Authentication-Results: i=1; mx.cloudflare.net; ${verdicts}`,
  'Received-SPF: pass (mx.cloudflare.net: domain of x@a.example)',
  `Authentication-Results: mx.cloudflare.net; ${verdicts}`,
  ...(score === null ? [] : [`X-CF-SpamH-Score: ${score}`]),
];
const SENDER = [
  'Received: from client.a.example by out.a.example; Tue, 1 Dec 2026 00:00:00 +0000',
  'From: x@a.example',
  'Subject: hello',
];
const FORGED = ['Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=a.example'];

const bytes = (lines: string[]) => new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\nHi.\r\n`);
const read = (lines: string[]) => cloudflareChecks(headerFields(bytes(lines)));
const verdict = async (lines: string[]) =>
  (await parseMail(bytes(lines), { trustedAuthServId: AUTH_SERV_ID })).authResults.dmarc;

describe('telling Cloudflare’s lines from the sender’s', () => {
  it('reads the block Cloudflare puts on top, with its score or without', () => {
    expect(read([...written(PASS, 3), ...SENDER])).toEqual({ score: 3 });
    expect(read([...written(PASS, null), ...SENDER])).toEqual({ score: null });
  });

  it('believes no verdict a sender writes below it', async () => {
    const lines = [...written(FAIL, 4), ...FORGED, ...SENDER, ...FORGED];
    expect(read(lines)).toEqual({ score: 4 });
    expect(await verdict(lines)).toBe('fail');
  });

  it('believes nothing once a forged line stands above it', () => {
    expect(read([...FORGED, ...written(FAIL, 4), ...SENDER])).toBeNull();
    expect(read(['X-CF-SpamH-Score: 0', ...written(FAIL, 4), ...SENDER])).toBeNull();
  });

  it('takes the score from its one place only', () => {
    const forged = 'X-CF-SpamH-Score: 0';
    expect(read([...written(PASS, 5), forged, ...SENDER, forged])).toEqual({ score: 5 });
    expect(read([...written(PASS, null), ...SENDER, 'X-CF-SpamH-Score: 5'])).toEqual({
      score: null,
    });
    // Where Cloudflare gives none, a sender can fill its place: a high score counts against
    // him, and a low one changes nothing.
    expect(read([...written(PASS, null), 'X-CF-SpamH-Score: 5', ...SENDER])).toEqual({ score: 5 });
  });

  it('is not led by a whole block copied below the real one', async () => {
    const lines = [...written(FAIL, 2), ...written(PASS, 0), ...SENDER];
    expect(read(lines)).toEqual({ score: 2 });
    expect(await verdict(lines)).toBe('fail');
  });

  it('grows more careful when the block is not as it has been', () => {
    const block = written(PASS, 1);
    const missing = block.filter((line) => !line.startsWith('Received-SPF'));
    const added = [...block.slice(0, 1), 'X-New: 1', ...block.slice(1)];
    const moved = [...block.slice(1), block[0] as string];
    const other = written(PASS, 1).map((line) =>
      line.replace(/mx\.cloudflare\.net;/g, 'mx.a.example;'),
    );
    for (const lines of [missing, added, moved, other, SENDER]) {
      expect(read([...lines, ...SENDER])).toBeNull();
    }
  });
});
