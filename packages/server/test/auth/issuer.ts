/**
 * A stand-in OpenID provider on this machine: discovery, authorize, token, userinfo and keys,
 * as far as the app asks, and as strict as a provider about the code, its client and PKCE. Who
 * is signed in there, and what the next answer gets wrong, is what a test says.
 */
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Person = { sub: string; [claim: string]: unknown };
type Forged = { nonce?: string; aud?: string; iss?: string; exp?: number; key?: KeyObject };
type Grant = { challenge: string; nonce: string; redirectUri: string; person: Person };

export const CLIENT = { id: 'jodmai', secret: 'a-secret-of-the-provider' };

export const signingKey = () => generateKeyPairSync('rsa', { modulusLength: 2048 });

export async function startIssuer() {
  const { privateKey, publicKey } = signingKey();
  const codes = new Map<string, Grant>();
  const tokens = new Map<string, Person>();
  const issuer = {
    url: '',
    person: { sub: 'sub-owner', preferred_username: 'arin', email: 'me@example.org' } as Person,
    /** Claims userinfo gives, beside the subject. */
    userinfo: {} as Record<string, unknown>,
    forged: {} as Forged,
    /** How often a code was turned into tokens. */
    granted: 0,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };

  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const idToken = ({ person, nonce }: Grant) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      auth_time: now,
      ...person,
      iss: issuer.forged.iss ?? issuer.url,
      aud: issuer.forged.aud ?? CLIENT.id,
      exp: issuer.forged.exp ?? now + 60,
      iat: now,
      nonce: issuer.forged.nonce ?? nonce,
    };
    const body = `${encoded({ alg: 'RS256', kid: 'one', typ: 'JWT' })}.${encoded(claims)}`;
    const signature = sign('RSA-SHA256', Buffer.from(body), issuer.forged.key ?? privateKey);
    return `${body}.${signature.toString('base64url')}`;
  };

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', issuer.url);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(response, 200, {
        issuer: issuer.url,
        authorization_endpoint: `${issuer.url}/authorize`,
        token_endpoint: `${issuer.url}/token`,
        userinfo_endpoint: `${issuer.url}/userinfo`,
        jwks_uri: `${issuer.url}/keys`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    // Says who is signed in at the provider, for a test that drives a browser.
    if (url.pathname === '/person') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      issuer.person = JSON.parse(Buffer.concat(chunks).toString()) as Person;
      return json(response, 200, {});
    }
    if (url.pathname === '/keys') {
      const key = { ...publicKey.export({ format: 'jwk' }), kid: 'one', use: 'sig', alg: 'RS256' };
      return json(response, 200, { keys: [key] });
    }
    if (url.pathname === '/authorize') {
      const asked = url.searchParams;
      if (asked.get('client_id') !== CLIENT.id || asked.get('code_challenge_method') !== 'S256') {
        return json(response, 400, { error: 'invalid_request' });
      }
      const code = randomBytes(16).toString('hex');
      const redirectUri = asked.get('redirect_uri') as string;
      codes.set(code, {
        challenge: asked.get('code_challenge') as string,
        nonce: asked.get('nonce') as string,
        redirectUri,
        person: issuer.person,
      });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', asked.get('state') as string);
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === '/token') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const sent = new URLSearchParams(Buffer.concat(chunks).toString());
      const code = sent.get('code') ?? '';
      const grant = codes.get(code);
      codes.delete(code);
      const proof = createHash('sha256')
        .update(sent.get('code_verifier') ?? '')
        .digest('base64url');
      if (sent.get('client_id') !== CLIENT.id || sent.get('client_secret') !== CLIENT.secret) {
        return json(response, 401, { error: 'invalid_client' });
      }
      if (!grant || proof !== grant.challenge || sent.get('redirect_uri') !== grant.redirectUri) {
        return json(response, 400, { error: 'invalid_grant' });
      }
      const token = randomBytes(16).toString('hex');
      tokens.set(token, grant.person);
      issuer.granted += 1;
      return json(response, 200, {
        access_token: token,
        token_type: 'Bearer',
        expires_in: 60,
        id_token: idToken(grant),
      });
    }
    if (url.pathname === '/userinfo') {
      const person = tokens.get((request.headers.authorization ?? '').replace('Bearer ', ''));
      return person
        ? json(response, 200, { sub: person.sub, ...issuer.userinfo })
        : json(response, 401, { error: 'invalid_token' });
    }
    return json(response, 404, { error: 'not_found' });
  }

  const server = createServer((request, response) => void answer(request, response));
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  issuer.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return issuer;
}
