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

const PREFIX = /^(0|[1-9]\d{0,2})$/;

/**
 * Plain addresses and CIDR ranges, comma separated, and nothing looser: whoever is listed
 * may name any client address. Everybody is written `0.0.0.0/0` or `::/0`, so that no slip
 * of the pen means it.
 */
function peerList(value: string, problems: string[]): BlockList {
  const list = new BlockList();
  for (const entry of value.split(',')) {
    const [address = '', prefix, ...rest] = entry.trim().split('/');
    const family = address.includes('%') ? 0 : isIP(address);
    const max = family === 6 ? 128 : 32;
    const bits = prefix === undefined ? max : PREFIX.test(prefix) ? Number(prefix) : Number.NaN;
    const everybody = address === '0.0.0.0' || address === '::';
    if (!family || rest.length > 0 || !(bits <= max) || (bits === 0 && !everybody)) {
      problems.push('TRUSTED_PROXY must list plain addresses or CIDR ranges, such as 10.0.0.0/8');
      break;
    }
    list.addSubnet(address, bits, family === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const problems: string[] = [];
  const required = (name: string): string => {
    const value = env[name];
    if (!value) problems.push(`${name} is not set`);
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

  const config: Config = {
    appUrl: url ? appUrl(url, problems) : new URL('http://localhost'),
    appKey,
    databaseUrl,
    storage,
    host: env.HOST || '127.0.0.1',
    port,
    webDir: env.WEB_DIR || fileURLToPath(new URL('../../web/dist', import.meta.url)),
    ...(env.SETUP_CODE && { setupCode: env.SETUP_CODE }),
  };
  const { TRUSTED_PROXY: peers, TRUSTED_PROXY_HEADER: header } = env;
  if (peers && header) {
    config.trustedProxy = { header: header.toLowerCase(), peers: peerList(peers, problems) };
  } else if (peers || header) {
    problems.push('TRUSTED_PROXY and TRUSTED_PROXY_HEADER must be set together');
  }
  if (problems.length > 0) throw new ConfigError(`configuration: ${problems.join('; ')}`);
  return config;
}
