package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.UnlockRule;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The coupons of the current business (F3-15, ADR 0153). Every change is checked with the same code as the register and
 * the panel, saved in its canonical form and recorded in the audit log in the same transaction. Coupons never travel to
 * the registers through the change feed: a register asks for one when the customer gives its code.
 */
@Service
public class Coupons {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String COLUMNS = """
            c.id, c.revision, c.definition::text AS definition, c.updated_at, c.deleted_at,
            (SELECT count(*) FROM coupon_redemption r WHERE r.coupon_id = c.id AND r.status = 'redeemed') AS redeemed,
            (SELECT count(*) FROM coupon_redemption r WHERE r.coupon_id = c.id AND r.status = 'claimed' AND r.expires_at > now()) AS held
            """;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;

    Coupons(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
    }

    /**
     * A stored coupon and how much it was used.
     *
     * @param id          its id, a UUIDv7 the client chose, which is also the idempotency key of its creation
     * @param revision    1 when created, one more with every change
     * @param definition  the canonical definition
     * @param updatedAt   when it last changed
     * @param redeemed    how many sales used it
     * @param held        how many claims set it aside right now, not yet used by a sale
     */
    public record StoredCoupon(UUID id, long revision, ObjectNode definition, Instant updatedAt, long redeemed, long held) {
    }

    /**
     * What a creation did.
     *
     * @param coupon  the saved coupon
     * @param created {@code false} when the same request had already created it
     */
    public record Creation(StoredCoupon coupon, boolean created) {
    }

    private record Row(StoredCoupon coupon, boolean deleted) {
    }

    /**
     * Lists the coupons that were not removed, paused and expired ones included.
     *
     * @return the coupons ordered by id, which is the order they were created in
     */
    public List<StoredCoupon> list() {
        List<Row> rows = transaction.execute(status -> jdbc.query(
                "SELECT " + COLUMNS + " FROM coupon c WHERE c.deleted_at IS NULL ORDER BY c.id", ROW));
        return rows == null ? List.of() : rows.stream().map(Row::coupon).toList();
    }

    /**
     * Creates a coupon. Sending the same id with the same definition again returns the coupon already saved.
     *
     * @param id         a UUIDv7 chosen by the client
     * @param definition the definition, as the contract shapes it
     * @param actorId    the owner who creates it
     * @return the saved coupon, and whether this request created it
     * @throws CouponException            when the definition does not pass, with the shared code
     * @throws InvalidCouponIdException   when the id is not a UUIDv7
     * @throws CouponRuleUnusableException when it unlocks a rule that is missing or not only for coupons
     * @throws CouponConflictException    when the id names another coupon, or the code is taken
     */
    public Creation create(UUID id, JsonNode definition, UUID actorId) {
        if (id == null || id.version() != 7) {
            throw new InvalidCouponIdException();
        }
        CouponDefinition parsed = CouponParser.parse(definition);
        ObjectNode canonical = parsed.toJson();
        return transaction.execute(status -> {
            requireUsableRule(parsed);
            int inserted;
            try {
                inserted = jdbc.update("""
                        INSERT INTO coupon (id, code, revision, definition, created_by, updated_by)
                        VALUES (?, ?, 1, ?::jsonb, ?, ?) ON CONFLICT (id) DO NOTHING""",
                        id, parsed.code(), canonical.toString(), actorId, actorId);
            } catch (DuplicateKeyException taken) {
                throw new CouponConflictException("coupon_code_taken", "Another coupon already uses the code " + parsed.code());
            }
            if (inserted == 0) {
                return find(id, false)
                        .filter(row -> !row.deleted() && row.coupon().revision() == 1 && row.coupon().definition().equals(canonical))
                        .map(row -> new Creation(row.coupon(), false))
                        .orElseThrow(() -> new CouponConflictException("coupon_conflict", "The id " + id + " already names another coupon"));
            }
            StoredCoupon created = find(id, false).orElseThrow().coupon();
            audit(actorId, "coupon.created", id, null, created);
            return new Creation(created, true);
        });
    }

    /**
     * Replaces the definition of a coupon. Its code never changes. Sending the definition it already has changes
     * nothing; any other change must name the revision it was made over.
     *
     * @param id               the coupon
     * @param expectedRevision the revision the owner saw
     * @param definition       the new definition
     * @param actorId          the owner who changes it
     * @return the coupon now saved
     */
    public StoredCoupon update(UUID id, long expectedRevision, JsonNode definition, UUID actorId) {
        CouponDefinition parsed = CouponParser.parse(definition);
        ObjectNode canonical = parsed.toJson();
        return transaction.execute(status -> {
            Row current = find(id, true).filter(row -> !row.deleted()).orElseThrow(() -> new CouponNotFoundException(id));
            if (current.coupon().definition().equals(canonical)) {
                return current.coupon();
            }
            if (!current.coupon().definition().get("code").asString().equals(parsed.code())) {
                throw new CouponConflictException("coupon_code_immutable",
                        "The code of a coupon never changes: archive it and create another one");
            }
            if (current.coupon().revision() != expectedRevision) {
                throw new CouponConflictException("coupon_conflict", "The coupon is at revision " + current.coupon().revision()
                        + ", not " + expectedRevision + ". Read it again before changing it.");
            }
            requireUsableRule(parsed);
            jdbc.update("""
                    UPDATE coupon SET definition = ?::jsonb, revision = revision + 1, updated_by = ?, updated_at = now()
                    WHERE id = ?""", canonical.toString(), actorId, id);
            StoredCoupon updated = find(id, false).orElseThrow().coupon();
            audit(actorId, "coupon.updated", id, current.coupon(), updated);
            return updated;
        });
    }

    /**
     * Removes a coupon: no register can claim it any more and it leaves the list, but its uses stay. Removing it again
     * changes nothing.
     *
     * @param id      the coupon
     * @param actorId the owner who removes it
     */
    public void remove(UUID id, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            Row current = find(id, true).orElseThrow(() -> new CouponNotFoundException(id));
            if (current.deleted()) {
                return;
            }
            jdbc.update("""
                    UPDATE coupon SET deleted_at = now(), revision = revision + 1, updated_by = ?, updated_at = now()
                    WHERE id = ?""", actorId, id);
            audit(actorId, "coupon.removed", id, current.coupon(), null);
        });
    }

    /** A coupon that unlocks a rule needs one that exists and applies only with a coupon. */
    private void requireUsableRule(CouponDefinition coupon) {
        if (!(coupon.benefit() instanceof UnlockRule unlock)) {
            return;
        }
        List<String> definitions = jdbc.queryForList(
                "SELECT definition::text FROM promotion_rule WHERE id = ? AND deleted_at IS NULL", String.class,
                UUID.fromString(unlock.ruleId()));
        boolean couponOnly = definitions.stream()
                .anyMatch(text -> PromotionRuleParser.parse(JSON.readTree(text)).couponOnly());
        if (!couponOnly) {
            throw new CouponRuleUnusableException();
        }
    }

    private Optional<Row> find(UUID id, boolean forUpdate) {
        if (forUpdate) {
            jdbc.query("SELECT id FROM coupon WHERE id = ? FOR UPDATE", (rs, row) -> null, id);
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM coupon c WHERE c.id = ?", ROW, id).stream().findFirst();
    }

    private void audit(UUID actorId, String action, UUID id, StoredCoupon before, StoredCoupon after) {
        auditLog.record(new AuditEntry(actorId, action, "coupon", id,
                before == null ? null : payload(before), after == null ? null : payload(after)));
    }

    private static String payload(StoredCoupon coupon) {
        ObjectNode payload = JSON.createObjectNode().put("revision", coupon.revision());
        payload.set("definition", coupon.definition());
        return payload.toString();
    }

    private static final RowMapper<Row> ROW = (rs, row) -> {
        ObjectNode definition = CouponParser.parse(JSON.readTree(rs.getString("definition"))).toJson();
        StoredCoupon coupon = new StoredCoupon(rs.getObject("id", UUID.class), rs.getLong("revision"), definition,
                rs.getTimestamp("updated_at").toInstant(), rs.getLong("redeemed"), rs.getLong("held"));
        return new Row(coupon, rs.getTimestamp("deleted_at") != null);
    };

    /** The id of a new coupon is not a UUIDv7. */
    public static class InvalidCouponIdException extends RuntimeException {

        InvalidCouponIdException() {
            super("The id of a coupon is a UUIDv7 chosen by the client");
        }
    }

    /** The business has no such coupon. */
    public static class CouponNotFoundException extends RuntimeException {

        CouponNotFoundException(UUID id) {
            super("There is no coupon " + id);
        }
    }

    /** A coupon that unlocks a rule that is missing, removed or applies without a coupon. */
    public static class CouponRuleUnusableException extends RuntimeException {

        CouponRuleUnusableException() {
            super("A coupon unlocks a promotion of version 3 marked only with a coupon that was not removed");
        }
    }

    /** The request does not fit the coupon as it is now. */
    public static class CouponConflictException extends RuntimeException {

        private final String code;

        CouponConflictException(String code, String message) {
            super(message);
            this.code = code;
        }

        /**
         * Returns the code the API answers with.
         *
         * @return {@code coupon_conflict}, {@code coupon_code_taken} or {@code coupon_code_immutable}
         */
        public String code() {
            return code;
        }
    }
}
