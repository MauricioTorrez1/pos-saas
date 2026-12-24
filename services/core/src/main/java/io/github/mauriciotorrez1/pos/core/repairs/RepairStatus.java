package io.github.mauriciotorrez1.pos.core.repairs;

import java.util.Arrays;
import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;

/**
 * The states of a repair order and the only transitions between them (F2-19, ADR 0132). The register has the same table in
 * {@code apps/pos/src/shared/repairs.ts}; a change that breaks it goes to quarantine.
 */
enum RepairStatus {
    RECEIVED("received"),
    DIAGNOSING("diagnosing"),
    QUOTED("quoted"),
    IN_REPAIR("in_repair"),
    WAITING_PART("waiting_part"),
    READY("ready"),
    DELIVERED("delivered"),
    RETURNED("returned"),
    CANCELLED("cancelled");

    private final String code;

    RepairStatus(String code) {
        this.code = code;
    }

    /**
     * Returns the name of the state on the wire and in the database.
     *
     * @return the code, such as {@code in_repair}
     */
    String code() {
        return code;
    }

    /**
     * Returns the states this one may move to. A final state returns an empty set.
     *
     * @return the allowed targets
     */
    Set<RepairStatus> nextStates() {
        return switch (this) {
            case RECEIVED -> EnumSet.of(DIAGNOSING, RETURNED, CANCELLED);
            case DIAGNOSING -> EnumSet.of(QUOTED, RETURNED);
            case QUOTED -> EnumSet.of(IN_REPAIR, RETURNED);
            case IN_REPAIR -> EnumSet.of(WAITING_PART, READY);
            case WAITING_PART -> EnumSet.of(IN_REPAIR);
            case READY -> EnumSet.of(DELIVERED);
            case DELIVERED, RETURNED, CANCELLED -> EnumSet.noneOf(RepairStatus.class);
        };
    }

    /**
     * Tells whether an order in this state may move to another.
     *
     * @param target the state to move to
     * @return true when the transition is in the table
     */
    boolean canMoveTo(RepairStatus target) {
        return nextStates().contains(target);
    }

    /**
     * Finds a state by its code.
     *
     * @param code the code, such as {@code quoted}
     * @return the state, or empty when no state has that code
     */
    static Optional<RepairStatus> fromCode(String code) {
        return Arrays.stream(values()).filter(status -> status.code.equals(code)).findFirst();
    }
}
