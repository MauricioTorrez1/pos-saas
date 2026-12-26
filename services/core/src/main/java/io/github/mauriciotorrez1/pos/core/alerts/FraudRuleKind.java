package io.github.mauriciotorrez1.pos.core.alerts;

import java.util.Arrays;
import java.util.Optional;

/** The rules of ADR 0146, by the name the database and the API use. */
public enum FraudRuleKind {

    /** A person registered far more returns than usual. */
    RETURN_SPIKE("return_spike"),
    /** The same person closed several cuts short of cash. */
    CUT_SHORTAGE("cut_shortage"),
    /** A price was cut steeply without the owner. */
    PRICE_DROP("price_drop"),
    /** Sales, returns or cash withdrawals at hours the business almost never works. */
    OFF_HOURS("off_hours");

    private final String id;

    FraudRuleKind(String id) {
        this.id = id;
    }

    /**
     * Returns the stable name of the rule.
     *
     * @return the snake-case name, such as {@code return_spike}
     */
    public String id() {
        return id;
    }

    /**
     * Finds a rule by its stable name.
     *
     * @param id the name
     * @return the rule, or empty when none has that name
     */
    public static Optional<FraudRuleKind> fromId(String id) {
        return Arrays.stream(values()).filter(kind -> kind.id.equals(id)).findFirst();
    }
}
