package io.github.mauriciotorrez1.pos.core.storefront;

/** Why a storefront request was refused (ADR 0155). None of them carries the slug or the product, so logs stay clean. */
final class StorefrontFailures {

    private StorefrontFailures() {
    }

    /** No storefront has that slug, or it is turned off: the same answer, so the page does not tell which. */
    static class StorefrontNotFoundException extends RuntimeException {

        StorefrontNotFoundException() {
            super("No storefront is open under that address");
        }
    }

    /** The product is not published, not active, removed, without a price or of another business: the same answer. */
    static class PublishedProductNotFoundException extends RuntimeException {

        PublishedProductNotFoundException() {
            super("The storefront has no such product");
        }
    }

    /** The public storefront is getting more requests than the core serves. */
    static class TooManyRequestsException extends RuntimeException {

        TooManyRequestsException() {
            super("Too many storefront requests");
        }
    }

    /** The owner asked for a slug another business already has. */
    static class SlugTakenException extends RuntimeException {

        SlugTakenException() {
            super("That storefront address is taken");
        }
    }

    /** The owner sent a setting or a product field out of range. */
    static class InvalidStorefrontException extends RuntimeException {

        private final String field;

        InvalidStorefrontException(String field) {
            super("Invalid storefront field: " + field);
            this.field = field;
        }

        String field() {
            return field;
        }
    }

    /** The owner tried to publish a product the catalog does not have, or removed. */
    static class CatalogProductNotFoundException extends RuntimeException {

        CatalogProductNotFoundException() {
            super("The catalog has no such product");
        }
    }
}
