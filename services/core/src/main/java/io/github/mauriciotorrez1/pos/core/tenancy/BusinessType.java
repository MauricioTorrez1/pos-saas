package io.github.mauriciotorrez1.pos.core.tenancy;

import java.util.Arrays;
import java.util.Optional;

/** The kind of business the setup wizard starts from (F4-02, ADR 0156). */
public enum BusinessType {

    /** A hardware store (ferretería, tlapalería). */
    HARDWARE("hardware"),
    /** An ice-cream shop (heladería, nevería). */
    ICE_CREAM("ice_cream"),
    /** Any other shop. */
    OTHER("other");

    private final String code;

    BusinessType(String code) {
        this.code = code;
    }

    /**
     * The code stored in {@code tenant.business_type} and sent by the panel.
     *
     * @return the code, such as {@code ice_cream}
     */
    public String code() {
        return code;
    }

    /**
     * Finds the type of a code.
     *
     * @param code the code
     * @return the type, or empty for an unknown code
     */
    public static Optional<BusinessType> fromCode(String code) {
        return Arrays.stream(values()).filter(type -> type.code.equals(code)).findFirst();
    }
}
