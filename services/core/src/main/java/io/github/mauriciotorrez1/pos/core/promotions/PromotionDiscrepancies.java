package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The sales of the current business whose promotion discount the core could not confirm (F3-14, ADR 0144), as the
 * owner reviews them (ADR 0147). Each one shows, line by line, what the register took off and what the rules in force
 * when the sale was completed give, with the rule and revision behind each amount. The owner marks one as reviewed;
 * the mark is a record of its own, written with its audit entry in the same transaction.
 */
@Service
public class PromotionDiscrepancies {

    /** The most sales one page lists; the filters narrow it down. */
    public static final int MAX_ROWS = 100;
    /** The action of the audit entry of a review. */
    static final String REVIEW_ACTION = "promotion.discrepancy.reviewed";

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String BUSINESS_TIME_ZONE = "America/Mexico_City";
    private static final int MAX_NOTE_LENGTH = 500;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;

    PromotionDiscrepancies(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
    }

    /** Which flagged sales to list. */
    public enum ReviewState {
        /** Not reviewed yet: what the screen opens with. */
        PENDING,
        /** Already reviewed. */
        REVIEWED,
        /** Both. */
        ALL
    }

    /**
     * The filters of the list. Every field is optional.
     *
     * @param from       first business day, inclusive
     * @param to         last business day, inclusive
     * @param registerId only the sales of this register
     * @param state      reviewed, pending or both
     */
    public record Filter(LocalDate from, LocalDate to, UUID registerId, ReviewState state) {

        /** Defaults the state to pending and refuses days out of order. */
        public Filter {
            state = state == null ? ReviewState.PENDING : state;
            if (from != null && to != null && from.isAfter(to)) {
                throw new InvalidFilterException("from must not be after to");
            }
        }
    }

    /**
     * One rule behind an amount of a line.
     *
     * @param ruleId        the rule
     * @param ruleRevision  the revision that gave the amount; {@code null} when the core no longer knows it
     * @param ruleName      its name at that revision; {@code null} when unknown
     * @param discountCents what it took off
     */
    public record RuleAmount(UUID ruleId, Long ruleRevision, String ruleName, long discountCents) {
    }

    /**
     * A line whose discount differs.
     *
     * @param lineId                the line
     * @param lineNumber            its place on the ticket; {@code null} when the line is not found
     * @param productName           the product as the ticket printed it
     * @param appliedBaseCents      what the register says it cost before promotions
     * @param expectedBaseCents     what it costs before promotions by the rules
     * @param appliedDiscountCents  what the register took off
     * @param expectedDiscountCents what the rules take off
     * @param appliedRules          the rules the register applied, with their revisions
     * @param expectedRules         the rules that apply, with the revision in force when the sale was completed
     */
    public record DiscrepancyLine(UUID lineId, Integer lineNumber, String productName, long appliedBaseCents,
            long expectedBaseCents, long appliedDiscountCents, long expectedDiscountCents, List<RuleAmount> appliedRules,
            List<RuleAmount> expectedRules) {
    }

    /**
     * Who reviewed a flagged sale.
     *
     * @param reviewedAt   when
     * @param reviewedBy   the user
     * @param reviewerName their name
     * @param note         what they wrote, if anything
     */
    public record Review(Instant reviewedAt, UUID reviewedBy, String reviewerName, String note) {
    }

    /**
     * A flagged sale.
     *
     * @param id                    the discrepancy
     * @param saleId                the sale
     * @param folio                 its folio on its register
     * @param registerId            the register that charged it
     * @param registerName          its name
     * @param completedAt           when it was charged
     * @param detectedAt            when the core flagged it
     * @param reason                {@code discount_differs} or {@code could_not_revalidate}
     * @param appliedDiscountCents  what the register took off the whole sale
     * @param expectedDiscountCents what the rules take off; {@code null} when the core could not evaluate it
     * @param error                 why the core could not evaluate it, when that is the reason
     * @param lines                 the lines that differ; empty when the core could not evaluate the sale
     * @param review                the review; {@code null} while pending
     */
    public record Discrepancy(UUID id, UUID saleId, long folio, UUID registerId, String registerName, Instant completedAt,
            Instant detectedAt, String reason, long appliedDiscountCents, Long expectedDiscountCents, String error,
            List<DiscrepancyLine> lines, Review review) {
    }

    /**
     * Lists the flagged sales that match the filter, the newest first.
     *
     * @param filter the days, the register and the review state
     * @return at most {@link #MAX_ROWS} sales
     */
    public List<Discrepancy> list(Filter filter) {
        List<Discrepancy> found = transaction.execute(status -> {
            List<Map<String, Object>> rows = jdbc.queryForList(LIST_SQL, filter.from(), filter.from(), filter.to(),
                    filter.to(), filter.registerId(), filter.registerId(), filter.state().name(), filter.state().name(),
                    MAX_ROWS);
            List<Discrepancy> discrepancies = new ArrayList<>(rows.size());
            for (Map<String, Object> row : rows) {
                discrepancies.add(toDiscrepancy(row));
            }
            return discrepancies;
        });
        return found == null ? List.of() : found;
    }

    /**
     * Marks a flagged sale as reviewed and audits it. Marking it again changes nothing and returns the first review.
     *
     * @param id         the discrepancy
     * @param reviewerId the owner who reviewed it
     * @param note       an optional note, at most 500 characters
     * @return the flagged sale with its review
     * @throws DiscrepancyNotFoundException when the business has no such discrepancy
     * @throws InvalidFilterException       when the note is too long
     */
    public Discrepancy review(UUID id, UUID reviewerId, String note) {
        String cleanNote = note == null || note.isBlank() ? null : note.strip();
        if (cleanNote != null && cleanNote.length() > MAX_NOTE_LENGTH) {
            throw new InvalidFilterException("note must be at most " + MAX_NOTE_LENGTH + " characters");
        }
        return transaction.execute(status -> {
            Map<String, Object> row = findRow(id).orElseThrow(() -> new DiscrepancyNotFoundException(id));
            if (row.get("reviewed_at") != null) {
                return toDiscrepancy(row);
            }
            jdbc.update("INSERT INTO promotion_discrepancy_review (discrepancy_id, reviewed_by, note) VALUES (?, ?, ?)",
                    id, reviewerId, cleanNote);
            ObjectNode value = JSON.createObjectNode().put("saleId", row.get("sale_id").toString())
                    .put("reason", (String) row.get("reason"));
            auditLog.record(new AuditEntry(reviewerId, REVIEW_ACTION, "promotion_discrepancy", id, null, value.toString()));
            return toDiscrepancy(findRow(id).orElseThrow());
        });
    }

    private Optional<Map<String, Object>> findRow(UUID id) {
        return jdbc.queryForList(BASE_SQL + " WHERE d.id = ?", id).stream().findFirst();
    }

    private Discrepancy toDiscrepancy(Map<String, Object> row) {
        UUID saleId = (UUID) row.get("sale_id");
        OffsetDateTime completedAt = ((java.sql.Timestamp) row.get("completed_at")).toInstant().atOffset(java.time.ZoneOffset.UTC);
        JsonNode detail = JSON.readTree((String) row.get("detail"));
        List<DiscrepancyLine> lines = detail.has("lines") ? toLines(saleId, completedAt, detail.get("lines")) : List.of();
        String error = detail.has("error") ? detail.get("error").asString() : null;
        Review review = row.get("reviewed_at") == null ? null : new Review(
                ((java.sql.Timestamp) row.get("reviewed_at")).toInstant(), (UUID) row.get("reviewed_by"),
                (String) row.get("reviewer_name"), (String) row.get("note"));
        return new Discrepancy((UUID) row.get("id"), saleId, ((Number) row.get("folio")).longValue(),
                (UUID) row.get("register_id"), (String) row.get("register_name"), completedAt.toInstant(),
                ((java.sql.Timestamp) row.get("detected_at")).toInstant(), (String) row.get("reason"),
                ((Number) row.get("applied_discount_cents")).longValue(),
                row.get("expected_discount_cents") == null ? null : ((Number) row.get("expected_discount_cents")).longValue(),
                error, lines, review);
    }

    /** The lines of the detail, with the ticket's names and the names and revisions of their rules. */
    private List<DiscrepancyLine> toLines(UUID saleId, OffsetDateTime completedAt, JsonNode detailLines) {
        Map<UUID, Map<String, Object>> ticket = new HashMap<>();
        for (Map<String, Object> line : jdbc.queryForList(
                "SELECT id, line_number, product_name FROM sale_line WHERE sale_id = ?", saleId)) {
            ticket.put((UUID) line.get("id"), line);
        }
        Map<String, String> appliedNames = new HashMap<>();
        for (Map<String, Object> promotion : jdbc.queryForList(
                "SELECT sale_line_id, rule_id, rule_name FROM sale_line_promotion WHERE sale_id = ?", saleId)) {
            appliedNames.put(promotion.get("sale_line_id") + "/" + promotion.get("rule_id"), (String) promotion.get("rule_name"));
        }
        Map<String, Map<String, Object>> inForce = rulesInForce(completedAt);
        List<DiscrepancyLine> lines = new ArrayList<>();
        for (JsonNode entry : detailLines) {
            UUID lineId = UUID.fromString(entry.get("lineId").asString());
            Map<String, Object> line = ticket.get(lineId);
            List<RuleAmount> applied = new ArrayList<>();
            for (JsonNode rule : entry.get("appliedRules")) {
                String ruleId = rule.get("ruleId").asString();
                applied.add(new RuleAmount(UUID.fromString(ruleId), rule.get("ruleRevision").asLong(),
                        appliedNames.get(lineId + "/" + ruleId), rule.get("discountCents").asLong()));
            }
            List<RuleAmount> expected = new ArrayList<>();
            for (JsonNode rule : entry.get("expectedRules")) {
                String ruleId = rule.get("ruleId").asString();
                Map<String, Object> revision = inForce.get(ruleId);
                expected.add(new RuleAmount(UUID.fromString(ruleId),
                        revision == null ? null : ((Number) revision.get("revision")).longValue(),
                        revision == null ? null : (String) revision.get("name"), rule.get("discountCents").asLong()));
            }
            lines.add(new DiscrepancyLine(lineId, line == null ? null : ((Number) line.get("line_number")).intValue(),
                    line == null ? null : (String) line.get("product_name"), entry.get("appliedBaseCents").asLong(),
                    entry.get("expectedBaseCents").asLong(), entry.get("appliedDiscountCents").asLong(),
                    entry.get("expectedDiscountCents").asLong(), applied, expected));
        }
        return lines;
    }

    /** The newest revision of every rule recorded by the moment the sale was completed, as the check used it. */
    private Map<String, Map<String, Object>> rulesInForce(OffsetDateTime completedAt) {
        Map<String, Map<String, Object>> byRule = new HashMap<>();
        for (Map<String, Object> row : jdbc.queryForList("""
                SELECT DISTINCT ON (rule_id) rule_id::text AS rule_id, revision, definition->>'name' AS name
                FROM promotion_rule_revision WHERE recorded_at <= ? ORDER BY rule_id, revision DESC
                """, completedAt)) {
            byRule.put((String) row.get("rule_id"), row);
        }
        return byRule;
    }

    private static final String BASE_SQL = """
            SELECT d.id, d.sale_id, d.detected_at, d.reason, d.applied_discount_cents, d.expected_discount_cents,
                   d.detail::text AS detail, s.folio, s.register_id, s.completed_at, r.name AS register_name,
                   v.reviewed_at, v.reviewed_by, v.note, u.display_name AS reviewer_name
            FROM promotion_discrepancy d
            JOIN sale s ON s.tenant_id = d.tenant_id AND s.id = d.sale_id
            LEFT JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
            LEFT JOIN promotion_discrepancy_review v ON v.tenant_id = d.tenant_id AND v.discrepancy_id = d.id
            LEFT JOIN app_user u ON u.tenant_id = v.tenant_id AND u.id = v.reviewed_by
            """;

    // A sale counts on the business day it was captured for (E1-60), else on the local day it was charged.
    private static final String LIST_SQL = BASE_SQL + """
            WHERE (?::date IS NULL OR coalesce(s.business_date, (s.completed_at AT TIME ZONE '%1$s')::date) >= ?::date)
              AND (?::date IS NULL OR coalesce(s.business_date, (s.completed_at AT TIME ZONE '%1$s')::date) <= ?::date)
              AND (?::uuid IS NULL OR s.register_id = ?::uuid)
              AND (?::text = 'ALL' OR (?::text = 'REVIEWED') = (v.discrepancy_id IS NOT NULL))
            ORDER BY d.detected_at DESC, d.id DESC
            LIMIT ?
            """.formatted(BUSINESS_TIME_ZONE);

    /** The business has no such discrepancy. */
    public static class DiscrepancyNotFoundException extends RuntimeException {

        DiscrepancyNotFoundException(UUID id) {
            super("No flagged sale " + id + " in this business");
        }
    }

    /** A filter or a note the list or the review cannot take. */
    public static class InvalidFilterException extends RuntimeException {

        public InvalidFilterException(String message) {
            super(message);
        }
    }
}
