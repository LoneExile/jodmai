/**
 * Single sign-on through one OpenID Connect provider. The library checks what comes back (state,
 * nonce, PKCE, issuer, audience, times, signature); here is only what is asked and what is read
 * from the answer. Who is let in is what the owner linked, never what an e-mail address says.
 */
import * as client from 'openid-client';
import type { Oidc } from '../config.ts';

/** What a sign-in that has left for the provider must come back with. */
export type Flow = { state: string; nonce: string; verifier: string };

/** Who the provider says this is. `label` is for showing, and decides nothing. */
export type Identity = {
  issuer: string;
  subject: string;
  label: string;
  /** When the provider last asked him who he is, where it says. */
  asked: Date | null;
};

export function openIdProvider(settings: Oidc, appUrl: URL) {
  const redirectUri = new URL('/api/auth/oidc/callback', appUrl).href;
  const issuer = settings.issuer.href;

  let found: Promise<client.Configuration> | undefined;
  /** Asked for when first needed, so that a provider that is down does not stop the server. */
  const provider = () => {
    found ??= client
      .discovery(settings.issuer, settings.clientId, settings.clientSecret, undefined, {
        execute: [
          client.enableNonRepudiationChecks,
          // Config takes http for a provider on this machine alone.
          ...(settings.issuer.protocol === 'http:' ? [client.allowInsecureRequests] : []),
        ],
        timeout: 10,
      })
      .catch((error) => {
        found = undefined;
        throw error;
      });
    return found;
  };

  const holds = (claim: unknown, wanted: string | number | boolean) =>
    Array.isArray(claim) ? claim.includes(wanted) : claim === wanted;

  return {
    /**
     * `maxAge`: the provider is to ask again if it last did longer ago than this, in seconds.
     * `ask`: it is to ask now, whoever its session in this browser is for.
     */
    async start(maxAge?: number, ask = false): Promise<{ url: URL; flow: Flow }> {
      const configuration = await provider();
      const flow = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
      };
      const url = client.buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUri,
        scope: 'openid profile email',
        state: flow.state,
        nonce: flow.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
        code_challenge_method: 'S256',
        ...(maxAge !== undefined && { max_age: String(maxAge) }),
        ...(ask && { prompt: 'login' }),
      });
      return { url, flow };
    },

    /**
     * Turns what the provider sent the browser back with into an identity. Null when it lacks a
     * required claim; throws when the answer does not hold up.
     */
    async finish(query: string, flow: Flow): Promise<Identity | null> {
      const configuration = await provider();
      const came = new URL(redirectUri);
      came.search = query;
      const tokens = await client.authorizationCodeGrant(configuration, came, {
        pkceCodeVerifier: flow.verifier,
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
      });
      const signed = tokens.claims();
      if (!signed) throw new Error('no ID token');
      const required = Object.entries(settings.requiredClaims);
      // What the ID token leaves out the provider may still say at userinfo, of the same subject.
      const claims: Record<string, unknown> = required.some(([name]) => signed[name] === undefined)
        ? {
            ...(await client.fetchUserInfo(configuration, tokens.access_token, signed.sub)),
            ...signed,
          }
        : signed;
      if (!required.every(([name, wanted]) => holds(claims[name], wanted))) return null;
      const label = [claims.preferred_username, claims.email].find(
        (one): one is string => typeof one === 'string' && one !== '',
      );
      return {
        issuer,
        subject: signed.sub,
        label: (label ?? signed.sub).slice(0, 200),
        asked: typeof signed.auth_time === 'number' ? new Date(signed.auth_time * 1000) : null,
      };
    },
  };
}
