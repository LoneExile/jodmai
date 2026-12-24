/** `jodmai import` in a process of its own, killed at a chosen step. For the kill tests. */
import { fsBlobStore } from '../../src/blobs/fs.ts';
import { importMail } from '../../src/cli/import.ts';
import { createDb } from '../../src/db/client.ts';
import { consoleLog } from '../../src/log.ts';
import { createMailReader } from '../../src/mail/reader.ts';

const [url = '', data = '', path = '', owner = '', at = '0'] = process.argv.slice(2);

/** A step is a statement the database has answered, or a message's bytes written. */
let steps = 0;
const step = () => {
  if (++steps === Number(at)) process.kill(process.pid, 'SIGKILL');
};

const base = createDb(url);
const db = base.withPlugin({
  transformQuery: ({ node }) => node,
  transformResult: async ({ result }) => {
    step();
    return result;
  },
});
const stored = fsBlobStore(data);
const blobs: typeof stored = {
  ...stored,
  put: async (bytes) => {
    const written = await stored.put(bytes);
    step();
    return written;
  },
};
const reader = createMailReader();
await importMail({ db, blobs, reader, log: consoleLog }, owner, path, { pauses: [] });
await reader.close();
await base.destroy();
process.stdout.write(`steps ${steps}\n`);
