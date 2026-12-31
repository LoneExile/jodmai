import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config.ts';

const key = randomBytes(32).toString('base64');
const env = {
  APP_URL: 'http://localhost:3000',
  APP_KEY: key,
  DATABASE_URL: 'postgres://db.test/jodmai',
};

describe('loadConfig', () => {
  it('fills in the defaults', () => {
    const config = loadConfig(env);
    expect(config.appUrl.origin).toBe('http://localhost:3000');
    expect(config.appKey).toHaveLength(32);
    expect(config.storage).toEqual({ kind: 'fs', dataDir: '/data' });
    expect(config).toMatchObject({ host: '127.0.0.1', port: 3000 });
    expect(config.setupCode).toBeUndefined();
  });

  it.each(['APP_URL', 'APP_KEY', 'DATABASE_URL'])('names %s when it is missing', (name) => {
    expect(() => loadConfig({ ...env, [name]: '' })).toThrow(new RegExp(name));
    expect(() => loadConfig({ ...env, [name]: '' })).toThrow(ConfigError);
  });

  it('says how to make the key that is missing', () => {
    expect(() => loadConfig({ ...env, APP_KEY: '' })).toThrow('docker compose run --rm setup');
  });

  it('wants a key of 32 bytes and never repeats it', () => {
    for (const bad of [randomBytes(16).toString('base64'), 'not base64 at all!', `${key}AAAA`]) {
      let message = '';
      try {
        loadConfig({ ...env, APP_KEY: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('APP_KEY');
      expect(message).not.toContain(bad);
    }
  });

  it('wants https for anything but this machine', () => {
    expect(() => loadConfig({ ...env, APP_URL: 'http://mail.example.org' })).toThrow(/https/);
    expect(loadConfig({ ...env, APP_URL: 'https://mail.example.org' }).appUrl.protocol).toBe(
      'https:',
    );
    for (const url of ['http://127.0.0.1:8080', 'http://[::1]:8080', 'http://mail.localhost']) {
      expect(() => loadConfig({ ...env, APP_URL: url })).not.toThrow();
    }
    expect(() => loadConfig({ ...env, APP_URL: 'https://mail.example.org/app' })).toThrow(
      /APP_URL/,
    );
  });

  it('reads S3 storage and names what it lacks', () => {
    expect(() => loadConfig({ ...env, STORAGE: 's3' })).toThrow(
      /S3_BUCKET.*S3_ACCESS_KEY_ID.*S3_SECRET_ACCESS_KEY/s,
    );
    const config = loadConfig({
      ...env,
      STORAGE: 's3',
      S3_BUCKET: 'mail',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
      S3_ENDPOINT: 'https://s3.example.com',
    });
    expect(config.storage).toEqual({
      kind: 's3',
      bucket: 'mail',
      region: 'auto',
      endpoint: 'https://s3.example.com',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
    });
    expect(() => loadConfig({ ...env, STORAGE: 'disk' })).toThrow(/STORAGE/);
  });

  it('sends only with a bucket, an account and a token, over TLS', () => {
    const bucket = { MAIL_BUCKET: 'b', MAIL_ACCESS_KEY_ID: 'k', MAIL_SECRET_ACCESS_KEY: 's' };
    expect(loadConfig(env)).toMatchObject({ sendDailyLimit: 200 });
    expect(loadConfig({ ...env, ...bucket }).mail?.send).toBeUndefined();
    expect(loadConfig({ ...env, ...bucket }).mail).not.toHaveProperty('sessionToken');
    expect(loadConfig({ ...env, ...bucket, MAIL_SESSION_TOKEN: 'st' }).mail).toMatchObject({
      sessionToken: 'st',
    });
    const sending = { ...env, ...bucket, MAIL_SEND_TOKEN: 't', MAIL_ACCOUNT_ID: 'a' };
    expect(loadConfig({ ...sending, SEND_DAILY_LIMIT: '50' })).toMatchObject({
      sendDailyLimit: 50,
      mail: { send: { accountId: 'a', sendToken: 't' } },
    });
    expect(loadConfig({ ...sending, MAIL_API_URL: 'http://localhost:9/v4/' }).mail?.send).toEqual({
      accountId: 'a',
      sendToken: 't',
      apiUrl: 'http://localhost:9/v4',
    });
    expect(() => loadConfig({ ...env, MAIL_SEND_TOKEN: 't' })).toThrow(/MAIL_BUCKET/);
    expect(() => loadConfig({ ...sending, MAIL_ACCOUNT_ID: '' })).toThrow(/MAIL_ACCOUNT_ID/);
    for (const address of ['http://api.example.com', 'https://u:p@api.example.com', 'nonsense']) {
      expect(() => loadConfig({ ...sending, MAIL_API_URL: address })).toThrow(/MAIL_API_URL/);
    }
    for (const limit of ['0', '-1', '1.5', 'many']) {
      expect(() => loadConfig({ ...env, SEND_DAILY_LIMIT: limit })).toThrow(/SEND_DAILY_LIMIT/);
    }
  });

  it('reads the optional settings', () => {
    const config = loadConfig({
      ...env,
      DATA_DIR: '/srv/mail',
      SETUP_CODE: 'abcd-1234',
      TRUSTED_PROXY_HEADER: 'X-Forwarded-For',
      TRUSTED_PROXY: '10.0.0.0/8, 192.168.0.1',
      HOST: '0.0.0.0',
      PORT: '8080',
    });
    expect(config).toMatchObject({
      storage: { kind: 'fs', dataDir: '/srv/mail' },
      setupCode: 'abcd-1234',
      host: '0.0.0.0',
      port: 8080,
    });
    expect(config.trustedProxy?.header).toBe('x-forwarded-for');
    expect(config.trustedProxy?.peers.check('10.9.9.9')).toBe(true);
    expect(config.trustedProxy?.peers.check('192.168.0.2')).toBe(false);
    expect(() => loadConfig({ ...env, TRUSTED_PROXY_HEADER: 'x' })).toThrow(/TRUSTED_PROXY/);
    expect(() => loadConfig({ ...env, TRUSTED_PROXY: '10.0.0.0/8' })).toThrow(
      /TRUSTED_PROXY_HEADER/,
    );
    const behind = (peers: string) =>
      loadConfig({ ...env, TRUSTED_PROXY_HEADER: 'x', TRUSTED_PROXY: peers });
    for (const peers of [
      'nonsense',
      ' ',
      '10.0.0.1,',
      '/8',
      '10.0.0.1/',
      '10.0.0.1/ ',
      '10.0.0.0/33',
      '10.0.0.0/x',
      '10.0.0.0/08',
      '10.0.0.0/0x8',
      '10.0.0.0/8/8',
      '2001:db8::/129',
      'fe80::1%eth0',
      // Every address, by a slip of the pen.
      '10.0.0.1/0',
      '2001:db8::1/0',
      // Wider than anyone's network.
      '10.0.0.0/7',
      '0.0.0.0/1',
      '2001:db8::/15',
      '::/1',
      // IPv4 written as IPv6, which would match IPv4 callers.
      '::ffff:10.0.0.1',
      '::ffff:10.0.0.1/8',
      '::ffff:a00:0/104',
      '0:0:0:0:0:ffff:0a00:0001',
      '::/16',
    ]) {
      expect(() => behind(peers), peers).toThrow(/TRUSTED_PROXY must/);
    }
    // Every address, written out on purpose.
    expect(behind('0.0.0.0/0').trustedProxy?.peers.check('203.0.113.9')).toBe(true);
    expect(behind('::/0').trustedProxy?.peers.check('2001:db8::1', 'ipv6')).toBe(true);
    expect(behind('2001:db8::/32').trustedProxy?.peers.check('2001:db8::1', 'ipv6')).toBe(true);
    expect(behind('10.0.0.0/8, 2001::/16').trustedProxy?.peers.check('10.0.0.1')).toBe(true);

    const header = (name: string) =>
      loadConfig({ ...env, TRUSTED_PROXY: '10.0.0.1', TRUSTED_PROXY_HEADER: name });
    for (const name of [' ', 'x-real-ip:', 'a,b', 'x real ip', 'é']) {
      expect(() => header(name), name).toThrow(/TRUSTED_PROXY_HEADER must/);
    }
    expect(header(' X-Real-IP ').trustedProxy?.header).toBe('x-real-ip');
    expect(() => loadConfig({ ...env, PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...env, SETUP_CODE: '1234-56' })).toThrow(/SETUP_CODE/);
  });

  it('takes single sign-on whole or not at all, over https, with plain required claims', () => {
    const sso = {
      OIDC_ISSUER: 'https://sso.example.org/realms/home',
      OIDC_CLIENT_ID: 'jodmai',
      OIDC_CLIENT_SECRET: 'secret',
    };
    const load = (more: Record<string, string>) => loadConfig({ ...env, ...sso, ...more });
    expect(loadConfig(env).oidc).toBeUndefined();
    expect(load({}).oidc).toMatchObject({ clientId: 'jodmai', requiredClaims: {} });
    expect(load({ OIDC_ISSUER: 'http://localhost:8080/realms/t' }).oidc).toBeDefined();
    for (const one of Object.entries(sso)) {
      expect(() => loadConfig({ ...env, ...Object.fromEntries([one]) })).toThrow(/set together/);
    }
    for (const issuer of ['http://sso.example.org', 'https://sso.example.org/?a', 'sso']) {
      expect(() => load({ OIDC_ISSUER: issuer }), issuer).toThrow(/OIDC_ISSUER must/);
    }
    for (const claims of ['{', '[]', '"a"', '{"groups": ["a"]}', '{"groups": null}']) {
      expect(() => load({ OIDC_REQUIRED_CLAIMS: claims }), claims).toThrow(/OIDC_REQUIRED_CLAIMS/);
    }
    expect(load({ OIDC_REQUIRED_CLAIMS: '{"groups":"mail"}' }).oidc?.requiredClaims).toEqual({
      groups: 'mail',
    });
  });

  it('takes a mail bucket only with its keys, and a poke secret only if long', () => {
    expect(loadConfig(env).mail).toBeUndefined();
    expect(() => loadConfig({ ...env, MAIL_BUCKET: 'mail' })).toThrow(
      /MAIL_ACCESS_KEY_ID.*MAIL_SECRET_ACCESS_KEY/,
    );
    const keys = { MAIL_ACCESS_KEY_ID: 'id', MAIL_SECRET_ACCESS_KEY: 'secret' };
    expect(loadConfig({ ...env, ...keys, MAIL_BUCKET: 'mail' }).mail).toEqual({
      bucket: 'mail',
      region: 'auto',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
    });
    expect(() => loadConfig({ ...env, POKE_SECRET: 'short' })).toThrow(/POKE_SECRET/);
  });
});
