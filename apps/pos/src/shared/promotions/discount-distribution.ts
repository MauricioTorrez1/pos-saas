/**
 * Spreads a discount over lines in whole cents, so the lines add up to it exactly (F3-13, ADR 0144). The Java twin is
 * `DiscountDistribution`, and the shared cases prove both give every line the same cents.
 */

/**
 * Splits `totalCents` in proportion to the weights with the largest remainder method: each line first gets the whole
 * cents of its share, and the cents left over go one each to the lines with the largest fraction. A tie goes to the
 * line that comes first on the ticket. No line gets more than its weight when the total is not above their sum.
 *
 * @param totalCents - The discount to spread, at most the sum of the weights.
 * @param weights - What each line takes part with, in cents, in the order of the ticket.
 * @returns One share per weight, adding up to `totalCents`.
 * @throws {RangeError} When the weights add up to zero or less than the total, which the evaluator never asks for.
 */
export function distributeCents(totalCents: number, weights: readonly number[]): number[] {
  const total = BigInt(totalCents);
  const sum = weights.reduce((accumulated, weight) => accumulated + BigInt(weight), 0n);
  if (sum <= 0n || total > sum) {
    throw new RangeError('a discount is spread over lines worth at least as much');
  }
  const shares = weights.map((weight) => (total * BigInt(weight)) / sum);
  const fractions = weights.map((weight, index) => ({ index, remainder: (total * BigInt(weight)) % sum }));
  let left = Number(total - shares.reduce((accumulated, share) => accumulated + share, 0n));
  fractions.sort((first, second) => (first.remainder === second.remainder ? first.index - second.index : first.remainder > second.remainder ? -1 : 1));
  const result = shares.map(Number);
  for (const { index } of fractions) {
    if (left === 0) {
      break;
    }
    result[index]! += 1;
    left -= 1;
  }
  return result;
}
