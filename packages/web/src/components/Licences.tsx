/** The notices that come with what Jodmai is built from, written by the build. */
export function Licences({ className = '' }: { className?: string }) {
  return (
    <a
      href="/third-party.txt"
      target="_blank"
      rel="noopener"
      className={`text-caption text-text-muted underline ${className}`}
    >
      Licences
    </a>
  );
}
