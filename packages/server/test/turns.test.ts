import { describe, expect, it } from 'vitest';
import { oneAfterAnother } from '../src/turns.ts';

describe('one after another', () => {
  it('runs the next after one that failed, and tells each caller how its own run went', async () => {
    const failures: string[] = [];
    let runs = 0;
    const run = oneAfterAnother(
      async () => {
        if (++runs === 1) throw new Error('no');
      },
      (error) => failures.push(error.message),
    );
    const [first, second] = [run(), run()];
    await expect(first).rejects.toThrow('no');
    await run.idle();
    expect(runs).toBe(2);
    await second;
    expect(failures).toEqual(['no']);
  });
});
