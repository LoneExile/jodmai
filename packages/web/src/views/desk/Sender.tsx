/**
 * How a sender is named. A name is the sender's own claim: it stands alone only for an
 * address the owner knows, and for everybody else the address stands with it.
 */
import type { Person } from '@jodmai/core/api';

export const personName = (person: Person) => person.name || person.address || 'Unknown sender';

/** The address that has to stand beside the name. */
export const besideName = (person: Person) =>
  !person.known && person.name ? person.address : null;

/** An address cut short, where it must be, at its start: its end tells whose it is. */
export function Address({ address, className = '' }: { address: string; className?: string }) {
  return (
    <span className={`block truncate text-left [direction:rtl] ${className}`}>
      <bdi dir="ltr">{address}</bdi>
    </span>
  );
}

/** Goes with the sender wherever a mail of his shows under somebody else's name. */
export function NotTheirs({ person }: { person: Person }) {
  if (!person.notTheirs) return null;
  return (
    <span className="block text-caption font-normal text-warn">
      Not the address you know for {person.notTheirs}
    </span>
  );
}
