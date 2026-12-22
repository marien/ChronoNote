/** §554: a request that never gets an answer (a phone between two networks) kept the sync busy for good, and with it the
 * choice between two versions. Notes are small: a minute is plenty, also on a slow connection. */
const TIMEOUT_MS = 60_000;

export async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}
