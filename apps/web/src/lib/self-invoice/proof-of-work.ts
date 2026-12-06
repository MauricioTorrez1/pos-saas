/** A bot challenge the core handed out (ADR 0090). */
export interface Challenge {
  challenge: string;
  bits: number;
}

const BATCH = 256;

/**
 * Tells whether a hash starts with a number of zero bits.
 *
 * @param hash the bytes of the hash
 * @param zeroBits how many leading bits must be zero
 * @returns whether they are
 */
export function hasLeadingZeroBits(hash: Uint8Array, zeroBits: number): boolean {
  let remaining = zeroBits;
  for (const value of hash) {
    if (remaining <= 0) {
      return true;
    }
    if (remaining >= 8) {
      if (value !== 0) {
        return false;
      }
      remaining -= 8;
    } else {
      return value >>> (8 - remaining) === 0;
    }
  }
  return remaining <= 0;
}

/**
 * Finds the nonce that solves a challenge: `SHA-256(challenge + ":" + nonce)` must start with `bits` zero bits. It
 * runs in the buyer's browser with Web Crypto and takes about a second at the core's default difficulty; it hashes in
 * batches so the page stays responsive.
 *
 * @param challenge the challenge
 * @param digest the hash function; tests pass their own
 * @returns the nonce, as text
 */
export async function solveChallenge(
  challenge: Challenge,
  digest: (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer> = (data) => crypto.subtle.digest('SHA-256', data),
): Promise<string> {
  const encoder = new TextEncoder();
  for (let start = 0; ; start += BATCH) {
    const nonces = Array.from({ length: BATCH }, (_, offset) => String(start + offset));
    const hashes = await Promise.all(nonces.map((nonce) => digest(encoder.encode(`${challenge.challenge}:${nonce}`))));
    const found = hashes.findIndex((hash) => hasLeadingZeroBits(new Uint8Array(hash), challenge.bits));
    if (found >= 0) {
      return nonces[found]!;
    }
  }
}
