import type { Lane } from '@jodmai/core/chat';

const LANES: [Lane, string][] = [
  ['people', 'People'],
  ['updates', 'Updates'],
  ['new', 'New'],
];

/** The three tabs; the two that are not people say how many of theirs hold something unread. */
export function Lanes({
  current,
  unread,
  onPick,
}: {
  current: Lane | null;
  unread: Record<Lane, number> | undefined;
  onPick(lane: Lane): void;
}) {
  return (
    <nav aria-label="Tabs" className="flex gap-1 px-3 py-2">
      {LANES.map(([lane, name]) => (
        <button
          key={lane}
          type="button"
          aria-current={current === lane ? 'page' : undefined}
          onClick={() => onPick(lane)}
          className="h-8 rounded-full border border-transparent px-3 text-small text-text-muted hover:text-text aria-[current=page]:border-line aria-[current=page]:bg-bg-raised aria-[current=page]:font-semibold aria-[current=page]:text-text pointer-coarse:h-11"
        >
          {name}
          {lane !== 'people' && !!unread?.[lane] && (
            <span className="ml-1.5 font-semibold text-accent">{unread[lane]}</span>
          )}
        </button>
      ))}
    </nav>
  );
}
