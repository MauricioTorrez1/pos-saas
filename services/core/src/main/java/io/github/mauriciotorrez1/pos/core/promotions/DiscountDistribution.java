package io.github.mauriciotorrez1.pos.core.promotions;

import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Spreads a discount over lines in whole cents, so the lines add up to it exactly (F3-13, ADR 0144). The TypeScript
 * twin is {@code discount-distribution.ts}, and the shared cases prove both give every line the same cents.
 */
public final class DiscountDistribution {

    private DiscountDistribution() {
    }

    /**
     * Splits {@code totalCents} in proportion to the weights with the largest remainder method: each line first gets
     * the whole cents of its share, and the cents left over go one each to the lines with the largest fraction. A tie
     * goes to the line that comes first on the ticket. No line gets more than its weight when the total is not above
     * their sum.
     *
     * @param totalCents the discount to spread, at most the sum of the weights
     * @param weights    what each line takes part with, in cents, in the order of the ticket
     * @return one share per weight, adding up to {@code totalCents}
     * @throws IllegalArgumentException when the weights add up to zero or less than the total
     */
    public static List<Long> distribute(long totalCents, List<Long> weights) {
        BigInteger total = BigInteger.valueOf(totalCents);
        BigInteger sum = weights.stream().map(BigInteger::valueOf).reduce(BigInteger.ZERO, BigInteger::add);
        if (sum.signum() <= 0 || total.compareTo(sum) > 0) {
            throw new IllegalArgumentException("a discount is spread over lines worth at least as much");
        }
        List<Long> shares = new ArrayList<>(weights.size());
        List<BigInteger> remainders = new ArrayList<>(weights.size());
        long given = 0;
        for (long weight : weights) {
            BigInteger[] division = total.multiply(BigInteger.valueOf(weight)).divideAndRemainder(sum);
            shares.add(division[0].longValueExact());
            remainders.add(division[1]);
            given += division[0].longValueExact();
        }
        List<Integer> order = new ArrayList<>();
        for (int index = 0; index < weights.size(); index++) {
            order.add(index);
        }
        order.sort(Comparator.<Integer, BigInteger>comparing(remainders::get).reversed().thenComparing(index -> index));
        long left = totalCents - given;
        for (int position = 0; position < left; position++) {
            int index = order.get(position);
            shares.set(index, shares.get(index) + 1);
        }
        return List.copyOf(shares);
    }
}
