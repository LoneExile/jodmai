/** On or off, said to a screen reader as that. */
export function Switch({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group flex h-7 w-12 shrink-0 items-center rounded-full bg-line-strong p-0.5 aria-checked:bg-accent disabled:opacity-50"
    >
      <span className="size-6 rounded-full bg-bg-raised shadow-sm transition-transform group-aria-checked:translate-x-5" />
    </button>
  );
}
