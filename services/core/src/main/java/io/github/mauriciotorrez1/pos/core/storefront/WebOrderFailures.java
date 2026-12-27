package io.github.mauriciotorrez1.pos.core.storefront;

import java.util.List;
import java.util.UUID;

/** Why a web order was refused (ADR 0162). None carries the contact data, so logs stay clean. */
final class WebOrderFailures {

    private WebOrderFailures() {
    }

    /** A field of the order is missing or out of range. */
    static class InvalidOrderException extends RuntimeException {

        private final String field;

        InvalidOrderException(String field) {
            super("Invalid web order field: " + field);
            this.field = field;
        }

        String field() {
            return field;
        }
    }

    /** Some products cannot be ordered: not shown anymore ({@code product_unavailable}) or not enough stock. */
    static class StockUnavailableException extends RuntimeException {

        private final String code;
        private final List<UUID> productIds;

        StockUnavailableException(String code, List<UUID> productIds) {
            super("Web order refused: " + code);
            this.code = code;
            this.productIds = List.copyOf(productIds);
        }

        String code() {
            return code;
        }

        List<UUID> productIds() {
            return productIds;
        }
    }

    /** The same idempotency key came with a different order. */
    static class IdempotencyConflictException extends RuntimeException {

        IdempotencyConflictException() {
            super("The idempotency key was used for another order");
        }
    }

    /** The bot check failed, expired or was already used. */
    static class ChallengeFailedException extends RuntimeException {

        ChallengeFailedException() {
            super("The bot check of the checkout failed");
        }
    }

    /** No such order in this storefront: the same answer for an unknown id and one of another business. */
    static class OrderNotFoundException extends RuntimeException {

        OrderNotFoundException() {
            super("The storefront has no such order");
        }
    }

    /** The order is not awaiting payment anymore, so it cannot be cancelled. */
    static class OrderClosedException extends RuntimeException {

        OrderClosedException() {
            super("The web order is not awaiting payment");
        }
    }

    /** The storefront has too many orders waiting for payment, or gets too many checkouts at once. */
    static class OrdersBusyException extends RuntimeException {

        OrdersBusyException() {
            super("Too many web orders at once");
        }
    }
}
