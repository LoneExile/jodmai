/** Ten failed attempts per client in 15 minutes; the next is refused. In memory. */
const WINDOW = 15 * 60_000;
const LIMIT = 10;
const MAX_CLIENTS = 10_000;

export function attemptLimiter(clock: () => Date) {
  const failures = new Map<string, number[]>();
  const recent = (client: string): number[] => {
    const since = clock().getTime() - WINDOW;
    return (failures.get(client) ?? []).filter((time) => time > since);
  };
  return {
    blocked: (client: string): boolean => recent(client).length >= LIMIT,
    failed(client: string): void {
      const times = recent(client);
      times.push(clock().getTime());
      // Re-inserted, so that the first key is the one longest quiet.
      failures.delete(client);
      failures.set(client, times);
      if (failures.size > MAX_CLIENTS) failures.delete(failures.keys().next().value as string);
    },
  };
}
