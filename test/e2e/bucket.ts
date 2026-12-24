/**
 * A stand-in for the bucket the mail Worker fills: as much of the S3 API as the app asks for,
 * spoken over HTTP, so that the app's own client is what talks to it.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

type Stored = { body: Buffer; meta: Record<string, string> };

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function answer(response: ServerResponse, status: number, xml = '', headers = {}) {
  response.writeHead(status, { 'content-type': 'application/xml', ...headers });
  response.end(xml);
}

export function startBucket(port: number): Promise<void> {
  const objects = new Map<string, Stored>();

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    // Addressed by path: the bucket's name, then the key.
    const key = url.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const found = objects.get(key);
    const beside = Object.fromEntries(
      Object.entries(found?.meta ?? {}).map(([name, value]) => [`x-amz-meta-${name}`, value]),
    );
    if (url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const listed = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const entries = listed
        .map(
          (k) =>
            `<Contents><Key>${escaped(k)}</Key><Size>${objects.get(k)?.body.length}</Size></Contents>`,
        )
        .join('');
      return answer(
        response,
        200,
        `<ListBucketResult>${entries}<IsTruncated>false</IsTruncated></ListBucketResult>`,
      );
    }
    const source = request.headers['x-amz-copy-source'];
    if (request.method === 'PUT' && typeof source === 'string') {
      const from = objects.get(source.split('/').slice(1).map(decodeURIComponent).join('/'));
      if (!from) return answer(response, 404, '<Error><Code>NoSuchKey</Code></Error>');
      objects.set(key, from);
      return answer(response, 200, '<CopyObjectResult><ETag>"1"</ETag></CopyObjectResult>');
    }
    if (request.method === 'PUT') {
      const meta: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (name.startsWith('x-amz-meta-')) meta[name.slice('x-amz-meta-'.length)] = String(value);
      }
      objects.set(key, { body: Buffer.concat(chunks), meta });
      return answer(response, 200);
    }
    if (request.method === 'DELETE') {
      objects.delete(key);
      return answer(response, 204);
    }
    if (!found) return answer(response, 404, '<Error><Code>NoSuchKey</Code></Error>');
    response.writeHead(200, { ...beside, 'content-length': found.body.length });
    response.end(request.method === 'HEAD' ? undefined : found.body);
  }

  const server = createServer((request, response) => void serve(request, response));
  return new Promise((listening) => server.listen(port, '127.0.0.1', listening));
}
