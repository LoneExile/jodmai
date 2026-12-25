import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { memoryObjectStore, s3Client, s3ObjectStore } from '@jodmai/providers/object-store';
import type { ObjectStore } from '@jodmai/providers/types';
import { describe, expect, it } from 'vitest';

type Stored = { body: Uint8Array; meta: Record<string, string> };

/** Stands in for the S3 API: the few commands the store sends, two keys per page. */
function fakeS3(): S3Client {
  const objects = new Map<string, Stored>();
  const missing = () => new NoSuchKey({ message: 'no such key', $metadata: {} });
  const send = async (command: unknown) => {
    if (command instanceof PutObjectCommand) {
      const { Key, Body, Metadata } = command.input;
      objects.set(Key as string, { body: (Body as Uint8Array).slice(), meta: { ...Metadata } });
      return {};
    }
    if (command instanceof GetObjectCommand) {
      const found = objects.get(command.input.Key as string);
      if (!found) throw missing();
      return {
        Body: { transformToByteArray: async () => found.body.slice() },
        Metadata: found.meta,
      };
    }
    if (command instanceof HeadObjectCommand) {
      const found = objects.get(command.input.Key as string);
      if (!found) throw new NotFound({ message: 'not found', $metadata: {} });
      return { Metadata: found.meta };
    }
    if (command instanceof CopyObjectCommand) {
      const source = (command.input.CopySource as string).split('/').slice(1);
      const found = objects.get(source.map(decodeURIComponent).join('/'));
      if (!found) throw missing();
      objects.set(command.input.Key as string, found);
      return {};
    }
    if (command instanceof DeleteObjectCommand) {
      objects.delete(command.input.Key as string);
      return {};
    }
    if (command instanceof ListObjectsV2Command) {
      const { Prefix = '', MaxKeys = 1000, ContinuationToken } = command.input;
      const keys = [...objects.keys()].filter((k) => k.startsWith(Prefix)).sort();
      const start = Number(ContinuationToken ?? 0);
      const end = start + Math.min(MaxKeys, 2);
      return {
        Contents: keys
          .slice(start, end)
          .map((Key) => ({ Key, Size: objects.get(Key)?.body.length })),
        IsTruncated: end < keys.length,
        NextContinuationToken: String(end),
      };
    }
    throw new Error('unexpected command');
  };
  return { send } as unknown as S3Client;
}

const stores: [string, () => ObjectStore][] = [
  ['memory', memoryObjectStore],
  ['s3', () => s3ObjectStore(fakeS3(), 'bucket')],
];

describe.each(stores)('%s object store', (_name, create) => {
  const data = new Uint8Array([0, 1, 2, 255]);

  it('returns what was put, with its metadata, and null for a missing key', async () => {
    const store = create();
    await store.put('inbound/a b.eml', data, { from: 'a@example.com' });
    expect(await store.get('inbound/a b.eml')).toEqual({
      bytes: data,
      meta: { from: 'a@example.com' },
    });
    expect(await store.get('inbound/none')).toBeNull();
  });

  it('tells what is beside an object without its bytes, and null for a missing key', async () => {
    const store = create();
    await store.put('inbound/a.eml', data, { from: 'a@example.com' });
    expect(await store.head('inbound/a.eml')).toEqual({ from: 'a@example.com' });
    expect(await store.head('inbound/none')).toBeNull();
  });

  it('lists a prefix in key order, at most max', async () => {
    const store = create();
    for (const key of ['inbound/3', 'inbound/1', 'done/9', 'inbound/2', 'inbound/4']) {
      await store.put(key, data);
    }
    expect(await store.list('inbound/', 3)).toEqual([
      { key: 'inbound/1', size: 4 },
      { key: 'inbound/2', size: 4 },
      { key: 'inbound/3', size: 4 },
    ]);
    expect(await store.list('inbound/', 100)).toHaveLength(4);
  });

  it('moves and deletes', async () => {
    const store = create();
    await store.put('inbound/x y#1.eml', data, { v: '1' });
    await store.move('inbound/x y#1.eml', 'done/x y#1.eml');
    expect(await store.get('inbound/x y#1.eml')).toBeNull();
    expect((await store.get('done/x y#1.eml'))?.meta).toEqual({ v: '1' });
    await store.delete('done/x y#1.eml');
    expect(await store.list('done/', 10)).toEqual([]);
    await expect(store.move('inbound/none', 'done/none')).rejects.toThrow();
  });
});

describe('s3Client', () => {
  /** What one listing asked of a store on this machine. */
  async function asked(sessionToken?: string): Promise<IncomingHttpHeaders> {
    let headers: IncomingHttpHeaders = {};
    const server = createServer((request, response) => {
      headers = request.headers;
      response.writeHead(200, { 'content-type': 'application/xml' });
      response.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = s3Client({
      region: 'auto',
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      accessKeyId: 'id',
      secretAccessKey: 'secret',
      ...(sessionToken && { sessionToken }),
    });
    try {
      await s3ObjectStore(client, 'bucket').list('inbound/', 1);
    } finally {
      client.destroy();
      server.close();
    }
    return headers;
  }

  it('sends the session token of temporary credentials, and none without one', async () => {
    const temporary = await asked('a-session-token');
    expect(temporary['x-amz-security-token']).toBe('a-session-token');
    // Signed too, or the store would not take it.
    expect(temporary.authorization).toContain('x-amz-security-token');
    expect(await asked()).not.toHaveProperty('x-amz-security-token');
  });
});
