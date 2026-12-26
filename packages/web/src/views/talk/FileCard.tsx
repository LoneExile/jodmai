import { FileText, Image } from 'lucide-react';
import { ServerLink } from '../../components/NeedsServer.tsx';
import { fileSize } from '../desk/format.ts';

export function FileCard({
  file,
  note,
}: {
  file: { id: string; filename: string; contentType: string; size: number };
  /** Said after its size. */
  note?: string;
}) {
  const Icon = file.contentType.startsWith('image/') ? Image : FileText;
  return (
    <ServerLink
      href={`/api/attachments/${file.id}`}
      download={file.filename}
      className="flex items-center gap-3 rounded-md border border-line bg-bg p-3 hover:bg-bg-hover"
    >
      <Icon className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block truncate text-small font-semibold">{file.filename}</span>
        <span className="block truncate text-caption text-text-muted">
          {fileSize(file.size)}
          {note && ` · ${note}`}
        </span>
      </span>
    </ServerLink>
  );
}
