import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { ObjectStore } from './types.ts';

export function memoryObjectStore(): ObjectStore {
  const objects = new Map<string, { bytes: Uint8Array; meta: Record<string, string> }>();
  return {
    async list(prefix, max) {
      return [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .slice(0, max)
        .map((key) => ({ key, size: objects.get(key)?.bytes.length ?? 0 }));
    },
    async get(key) {
      const found = objects.get(key);
      return found ? { bytes: found.bytes.slice(), meta: { ...found.meta } } : null;
    },
    async head(key) {
      const found = objects.get(key);
      return found ? { ...found.meta } : null;
    },
    async put(key, bytes, meta = {}) {
      objects.set(key, { bytes: bytes.slice(), meta: { ...meta } });
    },
    async move(from, to) {
      const found = objects.get(from);
      if (!found) throw new Error(`no object ${from}`);
      objects.set(to, found);
      objects.delete(from);
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

/** A client for S3 or for a store that speaks it, which is then addressed by path. */
export const s3Client = (options: {
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** For temporary credentials, which a store refuses without it. */
  sessionToken?: string;
}) =>
  new S3Client({
    // By default a connection that falls silent is waited for without end.
    requestHandler: { connectionTimeout: 10_000, socketTimeout: 60_000 },
    region: options.region,
    ...(options.endpoint && { endpoint: options.endpoint, forcePathStyle: true }),
    credentials: {
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      ...(options.sessionToken && { sessionToken: options.sessionToken }),
    },
  });

export function s3ObjectStore(client: S3Client, bucket: string): ObjectStore {
  const remove = async (key: string) => {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  };
  return {
    async list(prefix, max) {
      const found: { key: string; size: number }[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            MaxKeys: Math.min(max - found.length, 1000),
            ContinuationToken: token,
          }),
        );
        for (const { Key, Size } of page.Contents ?? []) {
          if (Key) found.push({ key: Key, size: Size ?? 0 });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token && found.length < max);
      return found;
    },
    async get(key) {
      try {
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!object.Body) throw new Error(`object ${key} came without a body`);
        return { bytes: await object.Body.transformToByteArray(), meta: object.Metadata ?? {} };
      } catch (error) {
        if (error instanceof NoSuchKey) return null;
        throw error;
      }
    },
    async head(key) {
      try {
        const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return object.Metadata ?? {};
      } catch (error) {
        if (error instanceof NotFound) return null;
        throw error;
      }
    },
    async put(key, bytes, meta) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, Metadata: meta }),
      );
    },
    async move(from, to) {
      const source = [bucket, ...from.split('/')].map(encodeURIComponent).join('/');
      await client.send(new CopyObjectCommand({ Bucket: bucket, Key: to, CopySource: source }));
      await remove(from);
    },
    delete: remove,
  };
}

/**
 * Whether a key reaches further than its one bucket: it may list the buckets, or is not turned
 * away from a bucket that is not there. Both only read. How R2 answers a key limited to one
 * bucket is from its documentation, not tried.
 */
export async function reachesOtherBuckets(client: S3Client): Promise<boolean> {
  const turnedAway = async (look: () => Promise<unknown>) => {
    try {
      await look();
      return false;
    } catch (error) {
      const { $metadata } = error as { $metadata?: { httpStatusCode?: number } };
      if ($metadata?.httpStatusCode === 403) return true;
      if ($metadata?.httpStatusCode === 404) return false;
      throw error;
    }
  };
  const elsewhere = `jodmai-probe-${crypto.randomUUID()}`;
  if (!(await turnedAway(() => client.send(new ListBucketsCommand({}))))) return true;
  return !(await turnedAway(() =>
    client.send(new ListObjectsV2Command({ Bucket: elsewhere, MaxKeys: 1 })),
  ));
}
