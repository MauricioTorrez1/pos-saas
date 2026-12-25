package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The promotion rules of the current business (F3-10, ADR 0141). Every change is checked with the same code as the
 * register, saved in its canonical form, recorded in the audit log and published to the registers in the same
 * transaction, so a rule is never saved without its announcement nor announced without being saved.
 */
@Service
public class PromotionRules {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String COLUMNS = "id, revision, definition::text AS definition, updated_at, deleted_at";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final ChangePublisher feed;

    PromotionRules(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, ChangePublisher feed) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.feed = feed;
    }

    /**
     * A stored rule.
     *
     * @param id         its id, a UUIDv7 the client chose, which is also the idempotency key of its creation
     * @param revision   1 when created, one more with every change
     * @param definition the canonical definition
     * @param updatedAt  when it last changed
     */
    public record StoredPromotionRule(UUID id, long revision, ObjectNode definition, Instant updatedAt) {
    }

    /**
     * What a creation did.
     *
     * @param rule    the saved rule
     * @param created {@code false} when the same request had already created it
     */
    public record Creation(StoredPromotionRule rule, boolean created) {
    }

    private record Row(StoredPromotionRule rule, boolean deleted) {
    }

    /**
     * Lists the rules that were not removed, paused and expired ones included.
     *
     * @return the rules ordered by id, which is the order they were created in
     */
    public List<StoredPromotionRule> list() {
        List<Row> rows = transaction.execute(status -> jdbc.query(
                "SELECT " + COLUMNS + " FROM promotion_rule WHERE deleted_at IS NULL ORDER BY id", ROW));
        return rows == null ? List.of() : rows.stream().map(Row::rule).toList();
    }

    /**
     * Creates a rule. Sending the same id with the same definition again returns the rule already saved, so a client
     * that lost the answer can repeat the request safely.
     *
     * @param id         a UUIDv7 chosen by the client
     * @param definition the definition, as the contract shapes it
     * @param actorId    the owner who creates it
     * @return the saved rule, and whether this request created it
     * @throws PromotionException      when the definition does not pass, with the shared code
     * @throws InvalidRuleIdException  when the id is not a UUIDv7
     * @throws RuleConflictException   when the id already belongs to another rule or definition
     */
    public Creation create(UUID id, JsonNode definition, UUID actorId) {
        requireVersion7(id);
        ObjectNode canonical = PromotionRuleParser.parse(definition).toJson();
        return transaction.execute(status -> {
            int inserted = jdbc.update("""
                    INSERT INTO promotion_rule (id, revision, definition, created_by, updated_by)
                    VALUES (?, 1, ?::jsonb, ?, ?) ON CONFLICT (id) DO NOTHING""", id, canonical.toString(), actorId, actorId);
            if (inserted == 0) {
                return find(id, false)
                        .filter(row -> !row.deleted() && row.rule().revision() == 1 && row.rule().definition().equals(canonical))
                        .map(row -> new Creation(row.rule(), false))
                        .orElseThrow(() -> new RuleConflictException("The id " + id + " already names another rule"));
            }
            StoredPromotionRule created = find(id, false).orElseThrow().rule();
            audit(actorId, "promotion.rule.created", id, null, created);
            feed.publish(ChangePublisher.PROMOTION_RULE, id, payload(created));
            return new Creation(created, true);
        });
    }

    /**
     * Replaces the definition of a rule. Sending the definition it already has changes nothing, so a repeated request
     * is harmless; any other change must name the revision it was made over.
     *
     * @param id               the rule
     * @param expectedRevision the revision the owner saw
     * @param definition       the new definition
     * @param actorId          the owner who changes it
     * @return the rule now saved
     * @throws PromotionException       when the definition does not pass
     * @throws RuleNotFoundException    when there is no such rule, or it was removed
     * @throws RuleConflictException    when someone changed it after the revision the owner saw
     */
    public StoredPromotionRule update(UUID id, long expectedRevision, JsonNode definition, UUID actorId) {
        ObjectNode canonical = PromotionRuleParser.parse(definition).toJson();
        return transaction.execute(status -> {
            Row current = find(id, true).filter(row -> !row.deleted())
                    .orElseThrow(() -> new RuleNotFoundException(id));
            if (current.rule().definition().equals(canonical)) {
                return current.rule();
            }
            if (current.rule().revision() != expectedRevision) {
                throw new RuleConflictException("The rule is at revision " + current.rule().revision()
                        + ", not " + expectedRevision + ". Read it again before changing it.");
            }
            jdbc.update("""
                    UPDATE promotion_rule SET definition = ?::jsonb, revision = revision + 1, updated_by = ?, updated_at = now()
                    WHERE id = ?""", canonical.toString(), actorId, id);
            StoredPromotionRule updated = find(id, false).orElseThrow().rule();
            audit(actorId, "promotion.rule.updated", id, current.rule(), updated);
            feed.publish(ChangePublisher.PROMOTION_RULE, id, payload(updated));
            return updated;
        });
    }

    /**
     * Removes a rule: the registers stop applying it and it leaves the list. Removing it again changes nothing.
     *
     * @param id      the rule
     * @param actorId the owner who removes it
     * @throws RuleNotFoundException when the business never had such a rule
     */
    public void remove(UUID id, UUID actorId) {
        transaction.executeWithoutResult(status -> {
            Row current = find(id, true).orElseThrow(() -> new RuleNotFoundException(id));
            if (current.deleted()) {
                return;
            }
            jdbc.update("""
                    UPDATE promotion_rule SET deleted_at = now(), revision = revision + 1, updated_by = ?, updated_at = now()
                    WHERE id = ?""", actorId, id);
            audit(actorId, "promotion.rule.removed", id, current.rule(), null);
            feed.publishDeletion(ChangePublisher.PROMOTION_RULE, id);
        });
    }

    private Optional<Row> find(UUID id, boolean forUpdate) {
        String lock = forUpdate ? " FOR UPDATE" : "";
        return jdbc.query("SELECT " + COLUMNS + " FROM promotion_rule WHERE id = ?" + lock, ROW, id).stream().findFirst();
    }

    private void audit(UUID actorId, String action, UUID id, StoredPromotionRule before, StoredPromotionRule after) {
        auditLog.record(new AuditEntry(actorId, action, "promotion_rule", id,
                before == null ? null : payload(before).toString(), after == null ? null : payload(after).toString()));
    }

    /** The state the registers download: the revision and the canonical definition. */
    private static ObjectNode payload(StoredPromotionRule rule) {
        ObjectNode payload = JSON.createObjectNode().put("revision", rule.revision());
        payload.set("definition", rule.definition());
        return payload;
    }

    private static void requireVersion7(UUID id) {
        if (id == null || id.version() != 7) {
            throw new InvalidRuleIdException();
        }
    }

    private static final RowMapper<Row> ROW = (rs, row) -> {
        // A definition is written only through the parser, so reading it back canonical keeps equal rules equal.
        ObjectNode definition = PromotionRuleParser.parse(JSON.readTree(rs.getString("definition"))).toJson();
        StoredPromotionRule rule = new StoredPromotionRule(rs.getObject("id", UUID.class), rs.getLong("revision"),
                definition, rs.getTimestamp("updated_at").toInstant());
        return new Row(rule, rs.getTimestamp("deleted_at") != null);
    };

    /** The id of a new rule is not a UUIDv7. */
    public static class InvalidRuleIdException extends RuntimeException {

        InvalidRuleIdException() {
            super("The id of a rule is a UUIDv7 chosen by the client");
        }
    }

    /** The business has no such rule. */
    public static class RuleNotFoundException extends RuntimeException {

        RuleNotFoundException(UUID id) {
            super("There is no promotion rule " + id);
        }
    }

    /** The request does not fit the rule as it is now. */
    public static class RuleConflictException extends RuntimeException {

        RuleConflictException(String message) {
            super(message);
        }
    }
}
