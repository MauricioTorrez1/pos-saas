package io.github.mauriciotorrez1.pos.core.promotions;

import java.util.Locale;

/**
 * Why a coupon definition was refused. The register and the panel use the same codes in TypeScript, so a shared case
 * names the error it expects in both languages (ADR 0150).
 */
public enum CouponErrorCode {
    INVALID_COUPON,
    UNSUPPORTED_VERSION,
    INVALID_CODE,
    INVALID_NAME,
    INVALID_USAGE,
    INVALID_VALIDITY,
    INVALID_LIMIT,
    INVALID_BENEFIT;

    /**
     * Returns the code as the shared cases, the API and TypeScript write it.
     *
     * @return the code in lower case: {@code invalid_code}
     */
    public String wireName() {
        return name().toLowerCase(Locale.ROOT);
    }
}
