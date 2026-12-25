/** What he is writing, and what did not go. A mail on its way is shown in its conversation. */

import { explain } from '../../api/errors.ts';
import { Alert } from '../../components/Alert.tsx';
import { useCompose } from '../../components/ComposeProvider.tsx';
import { called } from '../../components/Recipients.tsx';
import { useDrafts } from '../../components/SendState.tsx';
import { hasThai, shortTime } from './format.ts';

const BADGE = { failed: 'Not sent', unknown: 'May not have gone' } as const;

export function DraftList() {
  const compose = useCompose();
  const drafts = useDrafts();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <h1 className="px-4 py-3 text-heading font-semibold">Drafts</h1>
      {drafts.isError && <Alert>{explain(drafts.error)}</Alert>}
      {drafts.isPending && <p className="p-3 text-text-muted">Loading…</p>}
      {drafts.data?.length === 0 && <p className="p-3 text-text-muted">No drafts.</p>}
      <ul aria-label="Drafts" className="flex flex-col gap-0.5 px-2">
        {drafts.data?.map((draft) => {
          const to = draft.to.map(called).join(', ');
          const badge =
            draft.state === 'failed' || draft.state === 'unknown' ? BADGE[draft.state] : '';
          const note = badge || (draft.here ? 'Only on this device' : '');
          return (
            <li key={draft.key}>
              <button
                type="button"
                onClick={() => compose.open(draft.key)}
                className={`flex w-full flex-col gap-0.5 rounded-md px-3 py-2.5 text-left ${compose.writing === draft.key ? 'bg-bg-selected' : 'hover:bg-bg-hover'}`}
              >
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 break-words">{to || 'No recipients yet'}</span>
                  {draft.updatedAt && (
                    <span className="shrink-0 text-caption text-text-muted">
                      {shortTime(draft.updatedAt)}
                    </span>
                  )}
                </span>
                <span
                  lang={hasThai(draft.subject) ? 'th' : undefined}
                  className="truncate text-small font-semibold"
                >
                  {draft.subject || '(no subject)'}
                </span>
                {note && (
                  <span className={`text-caption ${badge ? 'text-danger' : 'text-warn'}`}>
                    {note}
                  </span>
                )}
                <span
                  lang={hasThai(draft.preview) ? 'th' : undefined}
                  className="truncate text-small text-text-muted"
                >
                  {draft.preview}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
