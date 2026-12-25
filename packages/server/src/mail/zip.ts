/** Many files as one archive, made while it is sent so that one file at a time is held. */
import { Zip, ZipPassThrough } from 'fflate';

/** A name a file system takes as it stands: no folders, no dot first, none twice. */
function named(filename: string, taken: Set<string>): string {
  const plain =
    filename
      .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(-120)
      .toWellFormed() || 'file';
  const dot = plain.lastIndexOf('.');
  const [stem, suffix] = dot > 0 ? [plain.slice(0, dot), plain.slice(dot)] : [plain, ''];
  let name = plain;
  for (let next = 2; taken.has(name.toLowerCase()); next++) name = `${stem} (${next})${suffix}`;
  taken.add(name.toLowerCase());
  return name;
}

/** What `read` cannot give is left out. */
export function zipped<T extends { filename: string }>(
  files: T[],
  read: (file: T) => Promise<Uint8Array | undefined>,
): ReadableStream<Uint8Array> {
  const taken = new Set<string>();
  let next = 0;
  let zip: Zip;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) return controller.error(error);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
    },
    async pull() {
      // Something must be given each time it is asked, or it is not asked again.
      for (;;) {
        const file = files[next++];
        if (!file) return zip.end();
        const bytes = await read(file);
        if (!bytes) continue;
        // Stored as they are: what mail carries is mostly compressed already.
        const entry = new ZipPassThrough(named(file.filename, taken));
        zip.add(entry);
        entry.push(bytes, true);
        return;
      }
    },
  });
}
