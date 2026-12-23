/** WebAuthn: the only way to sign in. Challenges are single use and short lived. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { Db } from '../db/client.ts';

export type NewPasskey = {
  id: string;
  public_key: Buffer;
  counter: number;
  transports: string[];
  name: string;
};

type StoredPasskey = { id: string; public_key: Buffer; counter: number; transports: string[] };

type Purpose = 'register' | 'sign-in';

const LIFETIME = 5 * 60_000;
const BODY = 24;

/**
 * A challenge is signed, not remembered, so that no flood of requests for new ones can
 * push out one that is waiting to be answered. Only answered ones are kept, until they
 * expire.
 */
function challenges(db: Db, secret: Uint8Array, clock: () => Date) {
  const key = createHmac('sha256', secret).update('passkey-challenge').digest();
  const seal = (purpose: Purpose, body: Uint8Array) =>
    createHmac('sha256', key).update(purpose).update(body).digest().subarray(0, 16);
  return {
    mint(purpose: Purpose): Uint8Array<ArrayBuffer> {
      const body = Buffer.alloc(BODY);
      randomBytes(16).copy(body);
      body.writeBigUInt64BE(BigInt(clock().getTime() + LIFETIME), 16);
      return new Uint8Array(Buffer.concat([body, seal(purpose, body)]));
    },
    /** True once for a challenge of ours that has not expired. */
    async spend(purpose: Purpose, challenge: string): Promise<boolean> {
      const bytes = Buffer.from(challenge, 'base64url');
      if (bytes.length !== BODY + 16) return false;
      const body = bytes.subarray(0, BODY);
      if (!timingSafeEqual(seal(purpose, body), bytes.subarray(BODY))) return false;
      const expires = new Date(Number(body.readBigUInt64BE(16)));
      if (expires <= clock()) return false;
      await db.deleteFrom('spent_challenges').where('expires_at', '<=', clock()).execute();
      const spent = await db
        .insertInto('spent_challenges')
        .values({ hash: createHash('sha256').update(bytes).digest('hex'), expires_at: expires })
        .onConflict((conflict) => conflict.column('hash').doNothing())
        .returning('hash')
        .executeTakeFirst();
      return spent !== undefined;
    },
  };
}

export function passkeys(db: Db, appUrl: URL, appKey: Uint8Array, clock: () => Date) {
  const rpID = appUrl.hostname;
  const expected = { expectedOrigin: appUrl.origin, expectedRPID: rpID };
  const issued = challenges(db, appKey, clock);

  return {
    registrationOptions(userName: string, exclude: string[] = []) {
      return generateRegistrationOptions({
        rpName: 'Jodmai',
        rpID,
        userName,
        userDisplayName: userName,
        challenge: issued.mint('register'),
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: exclude.map((id) => ({ id })),
      });
    },

    /** Null when the answer does not verify. */
    async verifyRegistration(response: unknown): Promise<NewPasskey | null> {
      try {
        const result = await verifyRegistrationResponse({
          ...expected,
          response: response as RegistrationResponseJSON,
          expectedChallenge: (challenge) => issued.spend('register', challenge),
        });
        if (!result.verified) return null;
        const { credential } = result.registrationInfo;
        return {
          id: credential.id,
          public_key: Buffer.from(credential.publicKey),
          counter: credential.counter,
          transports: credential.transports ?? [],
          name: 'Passkey',
        };
      } catch {
        return null;
      }
    },

    authenticationOptions() {
      return generateAuthenticationOptions({
        rpID,
        challenge: issued.mint('sign-in'),
        userVerification: 'required',
      });
    },

    /** The new signature counter, or null when the answer does not verify. */
    async verifyAuthentication(response: unknown, stored: StoredPasskey): Promise<number | null> {
      try {
        const result = await verifyAuthenticationResponse({
          ...expected,
          response: response as AuthenticationResponseJSON,
          expectedChallenge: (challenge) => issued.spend('sign-in', challenge),
          credential: {
            id: stored.id,
            publicKey: new Uint8Array(stored.public_key),
            counter: stored.counter,
          },
        });
        return result.verified ? result.authenticationInfo.newCounter : null;
      } catch {
        return null;
      }
    },
  };
}
