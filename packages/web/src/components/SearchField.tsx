import { Search, X } from 'lucide-react';
import { searchFor, useSearch } from '../api/search.ts';

export const SEARCH_ID = 'search';

/** Where the search is typed; `/` comes here. */
export const focusSearch = () => document.getElementById(SEARCH_ID)?.focus();

export function SearchField({ label, className = '' }: { label: string; className?: string }) {
  const q = useSearch();
  return (
    <div
      className={`mx-3 flex h-10 shrink-0 items-center gap-2 rounded-lg border border-transparent px-3 focus-within:border-accent focus-within:bg-bg pointer-coarse:h-11 ${className}`}
    >
      <Search className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      <input
        id={SEARCH_ID}
        type="search"
        enterKeyHint="search"
        aria-label={label}
        placeholder={label}
        maxLength={1000}
        value={q}
        onChange={(event) => searchFor(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          searchFor('');
          event.currentTarget.blur();
        }}
        className="h-full min-w-0 flex-1 bg-transparent outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {q && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => searchFor('')}
          className="-mr-1 rounded-sm p-1 text-text-muted hover:text-text"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
