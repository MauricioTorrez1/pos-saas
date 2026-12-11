package io.github.mauriciotorrez1.pos.core.sales;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.LocalDate;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores a sale moved to another business day (E1-74, ADR 0107). The sale row never changes: the move is its own
 * record, and {@link SaleLookup} reads the day of the latest move. The core checks again what the register checked: the
 * sale must exist, the move must change its day, and a sale never moves to a day after the moment of the move. A move
 * sent twice is stored once, by its id.
 */
@Component
class SaleDayMoveRecorder implements OperationRecorder {

    static final String SALE_DAY_MOVED = "sale.day_moved";

    private final JdbcTemplate jdbc;

    SaleDayMoveRecorder(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> types() {
        return Set.of(SALE_DAY_MOVED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        JsonNode move = operation.payload();
        UUID saleId = Payload.uuid(move, "saleId");
        Integer known = jdbc.queryForObject("SELECT count(*) FROM sale WHERE id = ?", Integer.class, saleId);
        if (known == null || known == 0) {
            throw new OperationRejectedException("The move is of a sale the core does not have");
        }
        LocalDate fromDate = Payload.nullableDate(move, "fromDate");
        LocalDate toDate = Payload.nullableDate(move, "toDate");
        if (fromDate.equals(toDate)) {
            throw new OperationRejectedException("A move must change the day of the sale");
        }
        LocalDate movedOn = operation.occurredAt().atZone(SalesOperationRecorder.REGISTER_ZONE).toLocalDate();
        if (toDate.isAfter(movedOn)) {
            throw new OperationRejectedException("A sale cannot move to a day after the move");
        }
        jdbc.update("""
                INSERT INTO sale_day_move (id, op_id, sale_id, from_date, to_date, moved_by, authorized_by, reason, occurred_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT DO NOTHING
                """,
                Payload.uuid(move, "moveId"), operation.opId(), saleId, fromDate, toDate, Payload.uuid(move, "movedBy"),
                Payload.uuid(move, "authorizedBy"), Payload.text(move, "reason"), Payload.at(operation.occurredAt()));
    }
}
