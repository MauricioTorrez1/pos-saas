package io.github.mauriciotorrez1.pos.core.dining;

import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Writes the table a completed sale charged (F4-19, ADR 0158). The sales call it in the transaction of their own
 * operation. Like the lines of a sale, it does not reference the table: a sale is never sent to quarantine because the
 * owner turned its table off.
 */
@Service
public class DiningSales {

    private final JdbcTemplate jdbc;

    DiningSales(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Writes the table of a sale, when it has one.
     *
     * @param operation the {@code sale.completed} operation, already stored by the sales
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordSale(RegisterOperation operation) {
        JsonNode sale = operation.payload();
        JsonNode dining = sale.get("dining");
        if (dining == null || dining.isNull()) {
            return;
        }
        UUID saleId = Payload.uuid(sale, "saleId");
        jdbc.update("INSERT INTO sale_dining (sale_id, order_id, table_id, table_name, covers) VALUES (?, ?, ?, ?, ?)",
                saleId, Payload.uuid(dining, "orderId"), Payload.uuid(dining, "tableId"), Payload.text(dining, "tableName"),
                (int) Payload.number(dining, "covers"));
    }
}
