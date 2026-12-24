import { hasThai } from './format.ts';

/** A letter on a colour that stays with the name. */
export function Avatar({ name, warn = false }: { name: string; warn?: boolean }) {
  let sum = 0;
  for (const letter of name) sum = (sum + (letter.codePointAt(0) ?? 0)) % 5;
  const letter = warn ? '!' : [...name.trim()][0]?.toLocaleUpperCase() || '?';
  // Without its loops "ว" reads as a "w" at this size.
  const thai = hasThai(letter);
  return (
    <span
      aria-hidden="true"
      lang={thai ? 'th' : undefined}
      className={`av-${warn ? 'warn' : sum + 1} flex size-9 shrink-0 items-center justify-center rounded-full text-small font-semibold ${thai ? 'font-mail' : ''}`}
    >
      {letter}
    </span>
  );
}
