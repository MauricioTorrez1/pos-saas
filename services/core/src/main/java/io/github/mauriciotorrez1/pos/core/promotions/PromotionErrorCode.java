package io.github.mauriciotorrez1.pos.core.promotions;

import java.util.Locale;

/**
 * Why a promotion rule or an evaluation was refused. The register uses the same codes in TypeScript, so a shared case
 * names the error it expects in both languages (ADR 0141).
 */
public enum PromotionErrorCode {
    INVALID_RULE,
    UNSUPPORTED_VERSION,
    INVALID_NAME,
    INVALID_PRIORITY,
    STACKING_NOT_SUPPORTED,
    INVALID_VALIDITY,
    INVALID_TARGET,
    INVALID_CONDITION,
    UNKNOWN_ACTION,
    INVALID_ACTION_VALUE,
    INVALID_TIME_ZONE,
    INVALID_MOMENT;

    /**
     * Returns the code as the shared cases, the API and TypeScript write it.
     *
     * @return the code in lower case: {@code invalid_priority}
     */
    public String wireName() {
        return name().toLowerCase(Locale.ROOT);
    }
}
