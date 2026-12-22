/**
 * Checks a new password against the Pwned Passwords list with k-anonymity (AUTH-05, ADR 0122): only the first five
 * characters of its SHA-1 leave the server, and the answer lists every leaked suffix that starts with them, so the
 * service never learns which password was checked.
 */

/** How long the check may take before the password is accepted without it. */
export const PWNED_TIMEOUT_MS = 3000;

/** Outcome of the check. `unknown` means the service did not answer in time; the password is then accepted. */
export type PwnedVerdict = 'leaked' | 'clean' | 'unknown';

async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * Reads a range answer: one `SUFFIX:COUNT` per line. Padding lines (count `0`, from `Add-Padding`) do not count.
 *
 * @param body - The text of the answer.
 * @param suffix - The last 35 characters of the SHA-1, in upper case.
 * @returns `true` if the suffix is listed with a count above zero.
 */
export function rangeContains(body: string, suffix: string): boolean {
  return body.split('\n').some((line) => {
    const [candidate, count] = line.trim().split(':');
    return candidate?.toUpperCase() === suffix && Number.parseInt(count ?? '0', 10) > 0;
  });
}

/**
 * Tells whether a password appears in a known leak.
 *
 * It fails open: a timeout, a network error or a 5xx answer gives `unknown`, and the caller accepts the password,
 * because the 12-character policy with symbols still applies and Supabase checks again when its own leaked-password
 * protection is on (ADR 0122).
 *
 * @param password - The new password. It is hashed here and never sent.
 * @param baseUrl - Base of the range API, for example `https://api.pwnedpasswords.com`.
 * @param fetcher - HTTP client; tests pass a fake.
 * @returns Whether the password was found, was not found, or could not be checked.
 */
export async function checkPwnedPassword(
  password: string,
  baseUrl: URL,
  fetcher: typeof fetch = fetch,
): Promise<PwnedVerdict> {
  const hash = await sha1Hex(password);
  const prefix = hash.slice(0, 5);
  try {
    const response = await fetcher(new URL(`/range/${prefix}`, baseUrl), {
      // Padding makes every answer about the same size, so its length tells an observer nothing either.
      headers: { 'Add-Padding': 'true', Accept: 'text/plain' },
      cache: 'no-store',
      signal: AbortSignal.timeout(PWNED_TIMEOUT_MS),
    });
    if (!response.ok) {
      return 'unknown';
    }
    return rangeContains(await response.text(), hash.slice(5)) ? 'leaked' : 'clean';
  } catch {
    return 'unknown';
  }
}
