/** WebAuthn: the only way to sign in. Challenges are single use and short lived. */
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';

export type NewPasskey = {
  id: string;
  public_key: Buffer;
  counter: number;
  transports: string[];
  name: string;
};

type StoredPasskey = { id: string; public_key: Buffer; counter: number; transports: string[] };

const LIFETIME = 5 * 60_000;
/** Anyone may ask for a challenge: the oldest give way. */
const MAX_PENDING = 10_000;

function challenges(clock: () => Date) {
  const issued = new Map<string, number>();
  return {
    add(challenge: string) {
      issued.set(challenge, clock().getTime() + LIFETIME);
      if (issued.size > MAX_PENDING) issued.delete(issued.keys().next().value as string);
    },
    take(challenge: string): boolean {
      const expires = issued.get(challenge);
      issued.delete(challenge);
      return expires !== undefined && expires > clock().getTime();
    },
  };
}

export function passkeys(appUrl: URL, clock: () => Date) {
  const rpID = appUrl.hostname;
  const expected = { expectedOrigin: appUrl.origin, expectedRPID: rpID };
  const registrations = challenges(clock);
  const logins = challenges(clock);

  return {
    async registrationOptions(userName: string, exclude: string[] = []) {
      const options = await generateRegistrationOptions({
        rpName: 'Jodmai',
        rpID,
        userName,
        userDisplayName: userName,
        attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: exclude.map((id) => ({ id })),
      });
      registrations.add(options.challenge);
      return options;
    },

    /** Null when the answer does not verify. */
    async verifyRegistration(response: unknown): Promise<NewPasskey | null> {
      try {
        const result = await verifyRegistrationResponse({
          ...expected,
          response: response as RegistrationResponseJSON,
          expectedChallenge: (challenge) => registrations.take(challenge),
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

    async authenticationOptions() {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
      logins.add(options.challenge);
      return options;
    },

    /** The new signature counter, or null when the answer does not verify. */
    async verifyAuthentication(response: unknown, stored: StoredPasskey): Promise<number | null> {
      try {
        const result = await verifyAuthenticationResponse({
          ...expected,
          response: response as AuthenticationResponseJSON,
          expectedChallenge: (challenge) => logins.take(challenge),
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
