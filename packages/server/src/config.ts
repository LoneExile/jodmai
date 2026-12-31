/** The environment, checked once at start. Messages name variables, never their values. */
import { BlockList, isIP } from 'node:net';
import { fileURLToPath } from 'node:url';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export type Storage =
  | { kind: 'fs'; dataDir: string }
  | {
      kind: 's3';
      bucket: string;
      region: string;
      endpoint?: string;
      accessKeyId: string;
      secretAccessKey: string;
    };

/** Single sign-on through an OpenID Connect provider, for identities linked beforehand. */
export type Oidc = {
  issuer: URL;
  clientId: string;
  clientSecret: string;
  /** Claims an identity must carry to be let in: each the value itself, or a list holding it. */
  requiredClaims: Record<string, string | number | boolean>;
};

export type Config = {
  appUrl: URL;
  /** 32 bytes that encrypt the secrets kept in the database. */
  appKey: Uint8Array;
  databaseUrl: string;
  storage: Storage;
  host: string;
  port: number;
  /** The built web page. */
  webDir: string;
  setupCode?: string;
  oidc?: Oidc;
  /** The bucket arriving mail waits in; without it the app receives none. */
  mail?: {
    bucket: string;
    region: string;
    endpoint?: string;
    accessKeyId: string;
    secretAccessKey: string;
    /** With temporary credentials only. */
    sessionToken?: string;
    /** Sending through Email Sending; without it the app only receives. */
    send?: { accountId: string; sendToken: string; apiUrl?: string };
  };
  /** For mail set up in the app: another address for the bucket or the API, as a stand-in. */
  mailEndpoint?: string;
  cloudflareApiUrl?: string;
  /** Recipients the server sends to in any 24 hours, at most. */
  sendDailyLimit: number;
  /** Signs the Worker's word that mail is waiting. */
  pokeSecret?: string;
  /**
   * The proxy in front of the server: the addresses it connects from, and the lower-case
   * header it writes the client's address to. Nobody else's header is believed.
   */
  trustedProxy?: { header: string; peers: BlockList };
};

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

function appUrl(value: string, problems: string[]): URL {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    problems.push('APP_URL must be the address people open, such as https://mail.example.com');
  } else if (url.pathname !== '/' || url.search || url.hash) {
    problems.push('APP_URL must not have a path: the app is served at the root');
  } else if (url.protocol === 'http:' && !LOCAL_HOST.test(url.hostname)) {
    problems.push('APP_URL must use https for anything but localhost');
  }
  return url ?? new URL('http://localhost');
}

/** Where the sending token goes: over TLS, but for a stand-in on this machine. */
function apiUrl(value: string, problems: string[]): string {
  const url = URL.parse(value);
  const secure =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL_HOST.test(url.hostname));
  if (!url || !secure || url.username || url.password || url.search || url.hash) {
    problems.push('MAIL_API_URL must be an https address, or http on localhost');
  }
  return value.replace(/\/+$/, '');
}

const PREFIX = /^(0|[1-9]\d{0,2})$/;
/** An HTTP header name: a token. */
const TOKEN = /^[!#$%&'*+.^_`|~\dA-Za-z-]+$/;

/** Whether an IPv6 range takes in IPv4 callers, which arrive as mapped addresses. */
function reachesIpv4(address: string, bits: number): boolean {
  const range = new BlockList();
  range.addSubnet(address, bits, 'ipv6');
  return (
    new URL(`http://[${address}]`).hostname.startsWith('[::ffff:') ||
    range.check('0.0.0.0') ||
    range.check('255.255.255.255')
  );
}

/** One entry of `TRUSTED_PROXY`, or null for anything looser than it may be. */
function peer(entry: string): { address: string; bits: number; family: 'ipv4' | 'ipv6' } | null {
  const [address = '', prefix, ...rest] = entry.split('/');
  const version = address.includes('%') ? 0 : isIP(address);
  if (!version || rest.length > 0 || (prefix !== undefined && !PREFIX.test(prefix))) return null;
  const family = version === 6 ? 'ipv6' : 'ipv4';
  const max = version === 6 ? 128 : 32;
  const bits = prefix === undefined ? max : Number(prefix);
  if (bits > max) return null;
  // Everybody, written out on purpose and no other way.
  if (bits === 0)
    return address === '0.0.0.0' || address === '::' ? { address, bits, family } : null;
  if (bits < (version === 6 ? 16 : 8)) return null;
  if (version === 6 && reachesIpv4(address, bits)) return null;
  return { address, bits, family };
}

/**
 * Plain addresses and CIDR ranges, comma separated, and nothing looser: whoever is listed
 * may name any client address. Everybody is written `0.0.0.0/0` or `::/0`, so that no slip
 * of the pen means it.
 */
function peerList(value: string, problems: string[]): BlockList {
  const list = new BlockList();
  for (const entry of value.split(',')) {
    const parsed = peer(entry.trim());
    if (!parsed) {
      problems.push(
        'TRUSTED_PROXY must list plain addresses or CIDR ranges, such as 10.0.0.0/8, no wider ' +
          'than /8 (IPv4) or /16 (IPv6), IPv4 not written as IPv6; all: 0.0.0.0/0 or ::/0',
      );
      break;
    }
    list.addSubnet(parsed.address, parsed.bits, parsed.family);
  }
  return list;
}

function requiredClaims(value: string | undefined): Oidc['requiredClaims'] | null {
  if (!value) return {};
  try {
    const claims: unknown = JSON.parse(value);
    if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) return null;
    const plain = Object.values(claims).every((one) =>
      ['string', 'number', 'boolean'].includes(typeof one),
    );
    return plain ? (claims as Oidc['requiredClaims']) : null;
  } catch {
    return null;
  }
}

/** Single sign-on: its three settings together, or none of it. */
function openId(env: Record<string, string | undefined>, problems: string[]): Oidc | undefined {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId } = env;
  const { OIDC_CLIENT_SECRET: clientSecret, OIDC_REQUIRED_CLAIMS: claims } = env;
  if (!issuer && !clientId && !clientSecret && !claims) return;
  if (!issuer || !clientId || !clientSecret) {
    problems.push('OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be set together');
    return;
  }
  const url = URL.parse(issuer);
  const secure =
    url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL_HOST.test(url.hostname));
  if (!url || !secure || url.username || url.password || url.search || url.hash) {
    problems.push('OIDC_ISSUER must be an https address, or http on localhost');
    return;
  }
  const required = requiredClaims(claims);
  if (!required) {
    problems.push('OIDC_REQUIRED_CLAIMS must be a JSON object such as {"groups": "mail"}');
    return;
  }
  return { issuer: url, clientId, clientSecret, requiredClaims: required };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const problems: string[] = [];
  const required = (name: string): string => {
    const value = env[name];
    if (!value) {
      const how = name === 'APP_KEY' ? ' (docker compose run --rm setup writes it)' : '';
      problems.push(`${name} is not set${how}`);
    }
    return value ?? '';
  };

  const url = required('APP_URL');
  const key = required('APP_KEY');
  const databaseUrl = required('DATABASE_URL');
  const appKey = Buffer.from(key, 'base64');
  if (key && !(/^[A-Za-z0-9+/]+={0,2}$/.test(key) && appKey.length === 32)) {
    problems.push('APP_KEY must be 32 random bytes in base64 (openssl rand -base64 32)');
  }

  let storage: Storage = { kind: 'fs', dataDir: env.DATA_DIR || '/data' };
  if (env.STORAGE === 's3') {
    storage = {
      kind: 's3',
      bucket: required('S3_BUCKET'),
      region: env.S3_REGION || 'auto',
      ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT }),
      accessKeyId: required('S3_ACCESS_KEY_ID'),
      secretAccessKey: required('S3_SECRET_ACCESS_KEY'),
    };
  } else if (env.STORAGE && env.STORAGE !== 'fs') {
    problems.push('STORAGE must be fs or s3');
  }

  const port = Number(env.PORT || 3000);
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) problems.push('PORT must be 1-65535');
  if (env.SETUP_CODE && env.SETUP_CODE.replace(/[\s-]/g, '').length < 8) {
    problems.push('SETUP_CODE must have at least 8 characters, or be left unset');
  }

  if (env.POKE_SECRET && env.POKE_SECRET.length < 16) {
    problems.push('POKE_SECRET must have at least 16 characters (openssl rand -hex 32)');
  }
  const mail = env.MAIL_BUCKET
    ? {
        bucket: env.MAIL_BUCKET,
        region: env.MAIL_REGION || 'auto',
        ...(env.MAIL_ENDPOINT && { endpoint: env.MAIL_ENDPOINT }),
        accessKeyId: required('MAIL_ACCESS_KEY_ID'),
        secretAccessKey: required('MAIL_SECRET_ACCESS_KEY'),
        ...(env.MAIL_SESSION_TOKEN && { sessionToken: env.MAIL_SESSION_TOKEN }),
        ...(env.MAIL_SEND_TOKEN && {
          send: {
            accountId: required('MAIL_ACCOUNT_ID'),
            sendToken: env.MAIL_SEND_TOKEN,
            ...(env.MAIL_API_URL && { apiUrl: apiUrl(env.MAIL_API_URL, problems) }),
          },
        }),
      }
    : undefined;
  // Without the bucket a send could not be noted before it goes.
  if (env.MAIL_SEND_TOKEN && !env.MAIL_BUCKET) {
    problems.push('MAIL_SEND_TOKEN needs MAIL_BUCKET: a send is noted in the mail bucket');
  }
  const sendDailyLimit = Number(env.SEND_DAILY_LIMIT || 200);
  if (!(Number.isInteger(sendDailyLimit) && sendDailyLimit > 0)) {
    problems.push('SEND_DAILY_LIMIT must be a whole number above 0');
  }

  const oidc = openId(env, problems);
  const config: Config = {
    appUrl: url ? appUrl(url, problems) : new URL('http://localhost'),
    appKey,
    databaseUrl,
    storage,
    host: env.HOST || '127.0.0.1',
    port,
    webDir: env.WEB_DIR || fileURLToPath(new URL('../../web/dist', import.meta.url)),
    ...(env.SETUP_CODE && { setupCode: env.SETUP_CODE }),
    ...(oidc && { oidc }),
    ...(mail && { mail }),
    ...(env.MAIL_ENDPOINT && { mailEndpoint: env.MAIL_ENDPOINT }),
    ...(env.MAIL_API_URL && { cloudflareApiUrl: apiUrl(env.MAIL_API_URL, problems) }),
    sendDailyLimit,
    ...(env.POKE_SECRET && { pokeSecret: env.POKE_SECRET }),
  };
  const { TRUSTED_PROXY: peers, TRUSTED_PROXY_HEADER: header } = env;
  if (peers && header) {
    // A name no request can carry would make every sign-in through the proxy fail.
    if (!TOKEN.test(header.trim())) {
      problems.push('TRUSTED_PROXY_HEADER must be the name of an HTTP header');
    }
    config.trustedProxy = {
      header: header.trim().toLowerCase(),
      peers: peerList(peers, problems),
    };
  } else if (peers || header) {
    problems.push('TRUSTED_PROXY and TRUSTED_PROXY_HEADER must be set together');
  }
  if (problems.length > 0) throw new ConfigError(`configuration: ${problems.join('; ')}`);
  return config;
}
