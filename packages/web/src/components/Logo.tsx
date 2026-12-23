export function Logo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M18.6 16.2 33.4 5a1.6 1.6 0 0 1 1.7-.1l9.4 5.1a1 1 0 0 1 .1 1.7L30.3 22.9a1.6 1.6 0 0 1-1.7.1l-9.9-5.1a1 1 0 0 1-.1-1.7Z" />
      <path d="M34 24.4 47 14.4V43a16 16 0 0 1-16 16h-2a15 15 0 0 1-15-15v-6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5a4 4 0 0 0 8 0Z" />
    </svg>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`flex items-center gap-2.5 text-title font-bold ${className}`}>
      <Logo className="size-8 text-accent" />
      Jodmai
    </span>
  );
}
