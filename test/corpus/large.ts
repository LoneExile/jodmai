/** Mail too big to keep as files: built when a test needs it. */
const encoder = new TextEncoder();
const head = 'From: big@example.com\r\nTo: me@example.org\r\nSubject: big\r\nMIME-Version: 1.0\r\n';

const message = (rest: string): Uint8Array => encoder.encode(head + rest);

export function deeplyNested(levels: number): Uint8Array {
  let part = 'Content-Type: text/plain\r\n\r\nbottom\r\n';
  for (let level = 0; level < levels; level++) {
    part = `Content-Type: multipart/mixed; boundary="n${level}"\r\n\r\n--n${level}\r\n${part}--n${level}--\r\n`;
  }
  return message(part);
}

export function manyParts(count: number): Uint8Array {
  const part = '--p\r\nContent-Type: application/octet-stream\r\n\r\nx\r\n';
  return message(`Content-Type: multipart/mixed; boundary="p"\r\n\r\n${part.repeat(count)}--p--\r\n`);
}

export function hugeHeaders(bytes: number): Uint8Array {
  const line = `X-Padding: ${'a'.repeat(900)}\r\n`;
  return message(`${line.repeat(Math.ceil(bytes / line.length))}\r\nbody\r\n`);
}

export function bigAttachment(bytes: number): Uint8Array {
  const line = `${'QUJD'.repeat(19)}\r\n`;
  return message(
    'Content-Type: application/octet-stream\r\n' +
      'Content-Disposition: attachment; filename="big.bin"\r\n' +
      `Content-Transfer-Encoding: base64\r\n\r\n${line.repeat(Math.ceil(bytes / 57))}`,
  );
}

export function deepHtml(levels: number): Uint8Array {
  const body = `${'<div><blockquote>'.repeat(levels)}deep${'</blockquote></div>'.repeat(levels)}`;
  return message(`Content-Type: text/html\r\n\r\n<p>top</p>${body}\r\n`);
}

export function longReferences(count: number): Uint8Array {
  const ids = Array.from({ length: count }, (_, i) => `<r${i}@mail.example>`).join('\r\n ');
  return message(`References: ${ids}\r\n\r\nbody\r\n`);
}
