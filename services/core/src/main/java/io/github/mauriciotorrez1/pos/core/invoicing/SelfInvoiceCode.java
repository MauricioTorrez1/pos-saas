package io.github.mauriciotorrez1.pos.core.invoicing;

import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

/**
 * The 12-letter code a ticket prints so its buyer can invoice it in the public portal (ADR 0088). It is the last
 * 60 bits of the sale id in Crockford base 32, so the register prints it without internet and the core finds it
 * with the generated column {@code sale.self_invoice_code}. Those bits are random in a UUIDv7, so a code cannot be
 * guessed from another one.
 */
public final class SelfInvoiceCode {

    /** Number of letters of a code. */
    public static final int LENGTH = 12;

    private static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private static final int BITS_PER_LETTER = 5;
    private static final long LETTER_MASK = 0x1F;
    private static final long SIXTY_BITS = (1L << 60) - 1;

    private SelfInvoiceCode() {
    }

    /**
     * Computes the code of a sale.
     *
     * @param saleId the sale id
     * @return the code, 12 letters without separators
     */
    public static String of(UUID saleId) {
        long bits = saleId.getLeastSignificantBits() & SIXTY_BITS;
        StringBuilder code = new StringBuilder(LENGTH);
        for (int letter = LENGTH - 1; letter >= 0; letter--) {
            code.append(ALPHABET.charAt((int) ((bits >>> (letter * BITS_PER_LETTER)) & LETTER_MASK)));
        }
        return code.toString();
    }

    /**
     * Reads what a person typed: case, spaces and dashes do not matter, and the letters Crockford base 32 leaves out
     * because they look like digits ({@code O}, {@code I}, {@code L}) are read as those digits.
     *
     * @param typed the text typed or read from the QR
     * @return the code, or empty when the text cannot be one
     */
    public static Optional<String> normalize(String typed) {
        if (typed == null) {
            return Optional.empty();
        }
        String compact = typed.replaceAll("[\\s-]", "").toUpperCase(Locale.ROOT)
                .replace('O', '0').replace('I', '1').replace('L', '1');
        if (compact.length() != LENGTH) {
            return Optional.empty();
        }
        for (int index = 0; index < compact.length(); index++) {
            if (ALPHABET.indexOf(compact.charAt(index)) < 0) {
                return Optional.empty();
            }
        }
        return Optional.of(compact);
    }
}
