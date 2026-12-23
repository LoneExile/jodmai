import type { HttpBindings } from '@hono/node-server';
import type { Session, User } from '../auth/sessions.ts';

export type Env = {
  /** Absent when a request does not come over a socket. */
  Bindings: Partial<HttpBindings> | undefined;
  Variables: { user: User; session: Session };
};
