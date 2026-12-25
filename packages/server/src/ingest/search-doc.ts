import { searchable } from '@jodmai/core/search';

type Searched = {
  subject: string;
  from_name: string | null;
  from_addr: string | null;
  body_text: string;
};

/** Everything of a mail that is searched, as the column holds it. */
export const searchDoc = (
  { subject, from_name, from_addr, body_text }: Searched,
  participants: { role: string; name: string | null; address: string }[] = [],
  filenames: string[] = [],
): string =>
  searchable(
    [
      subject,
      from_name,
      from_addr,
      ...participants
        .filter((p) => p.role === 'to' || p.role === 'cc' || p.role === 'bcc')
        .map((p) => (p.name ? `${p.name} ${p.address}` : p.address)),
      body_text,
      ...filenames,
    ]
      .filter(Boolean)
      .join('\n'),
  );
