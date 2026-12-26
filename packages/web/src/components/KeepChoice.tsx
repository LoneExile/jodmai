/**
 * Asks once on each device whether mail stays on it to be read with no network, keeps the
 * newest there when he says so, and tells the server what he said.
 */
import { useEffect, useRef } from 'react';
import { tellKeeping } from '../api/devices.ts';
import { setKeeping, useKeeping, useOffline } from '../api/kept.ts';
import { keepSoon } from '../pwa/offline.ts';
import { Button } from './Button.tsx';

export function KeepChoice() {
  const keeps = useKeeping();
  const offline = useOffline();
  const question = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (keeps === null) question.current?.showModal();
  }, [keeps]);
  useEffect(() => {
    if (keeps === null || offline) return;
    // Untold, the list says nothing of it; the next time the app is opened says it again.
    tellKeeping(keeps).catch(() => {});
    if (keeps) keepSoon();
  }, [keeps, offline]);
  if (keeps !== null) return null;
  const choose = (yes: boolean) => void setKeeping(yes).catch(() => {});
  return (
    <dialog
      ref={question}
      aria-labelledby="keep-question"
      // Left without an answer, nothing is kept.
      onCancel={() => choose(false)}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-line bg-bg p-5 text-text shadow-2xl backdrop:bg-black/40"
    >
      <h2 id="keep-question" className="text-heading font-bold">
        Keep mail on this device for offline reading?
      </h2>
      <p className="mt-2 text-small text-text-muted">
        The newest mail stays in this browser, so that it can be read with no network. Say no on a
        device that others use. You can change this under Settings, Devices.
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => choose(false)}>
          Do not keep it
        </Button>
        <Button onClick={() => choose(true)}>Keep mail here</Button>
      </div>
    </dialog>
  );
}
