package io.github.mauriciotorrez1.pos.core.repairs;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.EnumSet;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** The table of transitions of a repair order (F2-19, ADR 0129), checked whole so a change to it is always deliberate. */
class RepairStatusTest {

    private static final Map<String, Set<String>> ALLOWED = Map.of(
            "received", Set.of("diagnosing", "returned", "cancelled"),
            "diagnosing", Set.of("quoted", "returned"),
            "quoted", Set.of("in_repair", "returned"),
            "in_repair", Set.of("waiting_part", "ready"),
            "waiting_part", Set.of("in_repair"),
            "ready", Set.of("delivered"),
            "delivered", Set.of(),
            "returned", Set.of(),
            "cancelled", Set.of());

    @Test
    void everyPairOfStatesFollowsTheTableOfTheAdr() {
        for (RepairStatus from : RepairStatus.values()) {
            for (RepairStatus to : RepairStatus.values()) {
                assertThat(from.canMoveTo(to)).as("%s -> %s", from.code(), to.code())
                        .isEqualTo(ALLOWED.get(from.code()).contains(to.code()));
            }
        }
    }

    @Test
    void theFinalStatesLeadNowhereAndNothingGoesBackToReceived() {
        assertThat(EnumSet.of(RepairStatus.DELIVERED, RepairStatus.RETURNED, RepairStatus.CANCELLED))
                .allSatisfy(status -> assertThat(status.nextStates()).isEmpty());
        assertThat(RepairStatus.values()).noneSatisfy(status -> assertThat(status.canMoveTo(RepairStatus.RECEIVED)).isTrue());
    }

    @Test
    void aStateIsFoundByItsCodeOnly() {
        assertThat(RepairStatus.fromCode("waiting_part")).contains(RepairStatus.WAITING_PART);
        assertThat(RepairStatus.fromCode("WAITING_PART")).isEmpty();
        assertThat(RepairStatus.fromCode("lost")).isEmpty();
    }
}
