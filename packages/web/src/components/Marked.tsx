/** Text with the words searched for marked in it. */
export function Marked({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return text;
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  // Split at a group, the pieces that matched are the odd ones.
  return text.split(new RegExp(`(${pattern})`, 'giu')).map((part, i) =>
    i % 2 ? (
      <mark
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
        key={i}
        className="bg-transparent text-accent underline decoration-2 underline-offset-4"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
