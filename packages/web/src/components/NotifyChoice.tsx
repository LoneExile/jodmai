/** Whether a sender's mail rings: by the rules, always or never. */
import type { NotifyChoice as Choice } from '@jodmai/core/api';

const CHOICES = [
  [null, 'Default'],
  ['always', 'Always'],
  ['never', 'Never'],
] as const;

export function NotifyChoice({
  label,
  value,
  onChoose,
}: {
  label: string;
  value: Choice | null;
  onChoose(choice: Choice | null): void;
}) {
  return (
    <fieldset aria-label={label} className="flex rounded-md bg-bg-subtle p-1">
      {CHOICES.map(([choice, name]) => (
        <button
          key={name}
          type="button"
          aria-pressed={value === choice}
          onClick={() => onChoose(choice)}
          className="h-8 flex-1 rounded-md px-3 text-small text-text-muted aria-pressed:bg-bg-raised aria-pressed:font-semibold aria-pressed:text-text aria-pressed:shadow-sm pointer-coarse:h-10"
        >
          {name}
        </button>
      ))}
    </fieldset>
  );
}
