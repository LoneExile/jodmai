import type { QueryClient } from '@tanstack/react-query';
import { blockPerson, unblockPerson } from '../../api/chats.ts';
import { refresh } from '../../api/live.ts';
import type { Undoable } from '../desk/Undo.tsx';

/** Blocks a sender, and gives back what to say of it with the way back. */
export async function block(queries: QueryClient, id: string, name: string): Promise<Undoable> {
  await blockPerson(id);
  return {
    said: `Blocked ${name}.`,
    undo: () => unblockPerson(id).then(() => refresh(queries)),
  };
}
