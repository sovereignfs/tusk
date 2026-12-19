/**
 * The requests that open the key, so that **a server that cannot be reached is not taken for one that says no**. The SDK reads any refusal as the key
 * being locked, which asks the person for their password, and core's way forgets the key a browser keeps when the session's secret is refused: a
 * gateway's 502 in front of an instance that is down would do both. So no answer, and an answer that says nothing about the person, are thrown, and said.
 */
const TIMEOUT_MS = 15_000;

export function keyFetch(
  onUnreachable: () => void,
  fetcher: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return async (input, init) => {
    let response: Response;
    try {
      response = await fetcher(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      onUnreachable();
      throw error;
    }
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      onUnreachable();
      throw new Error('the server could not be reached');
    }
    return response;
  };
}
