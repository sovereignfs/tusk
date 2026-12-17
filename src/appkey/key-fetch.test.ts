import { describe, expect, it, vi } from 'vitest';
import { keyFetch } from './key-fetch';

/** A server that cannot be reached is not one that says no: the SDK would ask for a password, or forget the key this browser keeps. */
describe('the requests that open the key', () => {
  const answering = (status: number) => {
    const unreachable = vi.fn();
    const ask = keyFetch(unreachable, async () => new Response('{}', { status }));
    return { unreachable, ask };
  };

  it('hand on an answer about the person as it is', async () => {
    for (const status of [200, 401, 403, 404]) {
      const { ask, unreachable } = answering(status);
      expect((await ask('/x')).status).toBe(status);
      expect(unreachable).not.toHaveBeenCalled();
    }
  });

  it('are thrown, and said, for an answer that says nothing about the person', async () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
      const { ask, unreachable } = answering(status);
      await expect(ask('/x'), String(status)).rejects.toThrow();
      expect(unreachable).toHaveBeenCalledOnce();
    }
  });

  it('are thrown, and said, with no answer at all, and give up on one that never comes', async () => {
    const unreachable = vi.fn();
    let signal: AbortSignal | null | undefined;
    const ask = keyFetch(unreachable, async (_input, init) => {
      signal = init?.signal;
      throw new TypeError('no network');
    });
    await expect(ask('/x')).rejects.toThrow('no network');
    expect(unreachable).toHaveBeenCalledOnce();
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});
