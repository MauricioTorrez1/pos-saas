package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.UnlockRule;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.StoredRule;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The uses of the coupons (F3-15, ADR 0153). A register claims a coupon before charging; the claim sets one use aside
 * for 30 minutes, so two registers never sell the last use of a coupon twice. The sale that used it turns the claim into
 * a redemption when it reaches the core. Every request is keyed by the UUIDv7 the register chose, so repeating it never
 * counts twice. A sale is never refused because of its coupon: the customer already paid (ADR 0144), so a use outside
 * the rules is kept, marked and audited for the owner.
 */
@Service
public class CouponRedemptions {

    /** How long a claim counts without a sale. */
    static final Duration CLAIM_LIFETIME = Duration.ofMinutes(30);
    /** The audit action of a use the core kept although it broke a rule of its coupon. */
    static final String OUT_OF_POLICY = "coupon.redemption.out_of_policy";

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("America/Mexico_City");
    private static final String COUNTED = "(status = 'redeemed' OR (status = 'claimed' AND expires_at > ?))";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final Clock clock;

    @Autowired
    CouponRedemptions(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this(jdbc, transaction, auditLog, Clock.systemUTC());
    }

    CouponRedemptions(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.clock = clock;
    }

    /**
     * A rule the register adds to the evaluation of the sale.
     *
     * @param id         the rule: the coupon itself for a percent or an amount, or the rule it unlocks
     * @param revision   its revision, which the lines record
     * @param definition its definition
     */
    public record ClaimRule(UUID id, long revision, JsonNode definition) {
    }

    /**
     * A claim the core accepted.
     *
     * @param redemptionId   the id the register chose
     * @param expiresAt      when it stops counting if no sale used it
     * @param couponId       the coupon
     * @param couponRevision its revision
     * @param definition     its definition
     * @param rules          what the register adds to the evaluation: none or one rule
     * @param unlockedRuleIds the rules it unlocks: none or one
     * @param offlineAllowed whether a register may keep it to accept it without internet
     */
    public record Claim(UUID redemptionId, Instant expiresAt, UUID couponId, long couponRevision, ObjectNode definition,
            List<ClaimRule> rules, List<UUID> unlockedRuleIds, boolean offlineAllowed) {
    }

    /**
     * What the coupon of a sale adds to its revalidation.
     *
     * @param rules           the rule of a coupon of a percent or an amount, if it has one
     * @param unlockedRuleIds the rule it unlocks, if it unlocks one
     */
    public record SaleCoupon(List<StoredRule> rules, Set<String> unlockedRuleIds) {

        /** A sale without a coupon, or one the core could not read. */
        public static final SaleCoupon NONE = new SaleCoupon(List.of(), Set.of());
    }

    private record Redemption(UUID couponId, String code, String registerId, String status, Instant expiresAt,
            UUID saleId, String definition) {
    }

    private record CouponRow(UUID id, long revision, CouponDefinition definition, ObjectNode json, boolean deleted) {
    }

    /**
     * Claims a coupon for a register that is about to charge. Asking again with the same id answers the same claim.
     *
     * @param registerId   the register, from its device credential
     * @param redemptionId the UUIDv7 the register chose, the idempotency key
     * @param typedCode    the code the cashier typed; spaces at the ends and small letters are fine
     * @param customerId   the customer attached to the sale, or {@code null}
     * @return the claim
     * @throws CouponRefusedException when the coupon cannot be used now, with the reason
     * @throws ClaimConflictException when the id already names a claim of another code or register
     */
    public Claim claim(UUID registerId, UUID redemptionId, String typedCode, UUID customerId) {
        if (redemptionId == null || redemptionId.version() != 7) {
            throw new CouponRefusedException("invalid_redemption_id", "The id of a claim is a UUIDv7 chosen by the register");
        }
        String code = typedCode == null ? "" : CouponParser.normalize(typedCode);
        Instant now = clock.instant();
        return transaction.execute(status -> {
            Optional<Redemption> existing = redemption(redemptionId, false);
            if (existing.isPresent()) {
                return replay(existing.get(), redemptionId, registerId, code);
            }
            CouponRow coupon = couponByCode(code).orElseThrow(() -> refuse("coupon_not_found", "There is no coupon " + code));
            CouponDefinition definition = coupon.definition();
            LocalDate today = LocalDate.ofInstant(now, BUSINESS_ZONE);
            if (!definition.active()) {
                throw refuse("coupon_inactive", "The coupon is paused");
            }
            if (definition.validFrom() != null && today.isBefore(definition.validFrom())) {
                throw refuse("coupon_not_started", "The coupon starts on " + definition.validFrom());
            }
            if (definition.validUntil() != null && today.isAfter(definition.validUntil())) {
                throw refuse("coupon_expired", "The coupon ended on " + definition.validUntil());
            }
            ClaimRule unlocked = unlockedRule(definition);
            Integer limit = definition.totalLimit();
            if (limit != null && counted(coupon.id(), null, now) >= limit) {
                throw refuse("coupon_exhausted", "The coupon was used as many times as it allows");
            }
            if (definition.maxPerBuyer() != null) {
                if (customerId == null) {
                    throw refuse("coupon_customer_required", "The coupon has a limit per customer, so the sale needs its customer");
                }
                if (counted(coupon.id(), customerId, now) >= definition.maxPerBuyer()) {
                    throw refuse("coupon_buyer_limit", "The customer already used the coupon as many times as it allows");
                }
            }
            Instant expiresAt = now.plus(CLAIM_LIFETIME);
            jdbc.update("""
                    INSERT INTO coupon_redemption (id, coupon_id, code, coupon_revision, definition, register_id, customer_id,
                                                   status, claimed_at, expires_at)
                    VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, 'claimed', ?, ?)""",
                    redemptionId, coupon.id(), code, coupon.revision(), coupon.json().toString(), registerId, customerId,
                    Timestamp.from(now), Timestamp.from(expiresAt));
            return claimOf(redemptionId, expiresAt, coupon.id(), coupon.revision(), definition, unlocked);
        });
    }

    /**
     * Gives back a claim the register will not use: the cashier took the coupon off or cancelled the sale. Releasing a
     * claim twice, one already used by a sale, or one that does not exist changes nothing.
     *
     * @param registerId   the register, from its device credential
     * @param redemptionId the claim
     */
    public void release(UUID registerId, UUID redemptionId) {
        transaction.executeWithoutResult(status -> jdbc.update("""
                UPDATE coupon_redemption SET status = 'released', released_at = ?, expires_at = NULL
                WHERE id = ? AND register_id = ? AND status = 'claimed'""",
                Timestamp.from(clock.instant()), redemptionId, registerId));
    }

    /**
     * Records the use of a coupon by a sale that reached the core, in the transaction that stores the sale. A claimed
     * use becomes redeemed; a use the register accepted offline is inserted redeemed. One id is one use, so a sale sent
     * again never counts twice. A use outside the rules is kept and marked ({@code out_of_policy}) and audited.
     *
     * @param saleId      the sale, already stored in this transaction
     * @param registerId  the register that sent it
     * @param customerId  its customer, or {@code null}
     * @param completedAt when it was completed
     * @param coupon      the {@code coupon} of the sale, as {@code sync-push-request} shapes it
     * @return what the coupon adds to the revalidation of the promotions of the sale
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public SaleCoupon recordSale(UUID saleId, UUID registerId, UUID customerId, OffsetDateTime completedAt, JsonNode coupon) {
        UUID redemptionId = UUID.fromString(coupon.get("redemptionId").asString());
        UUID couponId = UUID.fromString(coupon.get("couponId").asString());
        String code = coupon.get("code").asString();
        long revision = coupon.get("couponRevision").asLong();
        boolean offline = coupon.get("offline").asBoolean();
        Instant completed = completedAt.toInstant();
        Optional<Redemption> claimed = redemption(redemptionId, true);
        Optional<CouponRow> current = couponById(couponId);
        String outOfPolicy;
        String definition;
        if (claimed.isPresent()) {
            Redemption redemption = claimed.get();
            definition = redemption.definition();
            if ("redeemed".equals(redemption.status())) {
                if (!saleId.equals(redemption.saleId())) {
                    flag(saleId, redemptionId, couponId, "redemption_reused");
                }
                return saleCouponOf(couponId, revision, definition);
            }
            outOfPolicy = claimOutOfPolicy(redemption, redemptionId, completed);
            jdbc.update("""
                    UPDATE coupon_redemption SET status = 'redeemed', sale_id = ?, customer_id = coalesce(customer_id, ?),
                           redeemed_at = ?, expires_at = NULL, out_of_policy = ?
                    WHERE id = ?""", saleId, customerId, Timestamp.from(completed), outOfPolicy, redemptionId);
        } else {
            definition = current.map(row -> row.json().toString()).orElse(null);
            outOfPolicy = offlineOutOfPolicy(current, offline, completedAt);
            jdbc.update("""
                    INSERT INTO coupon_redemption (id, coupon_id, code, coupon_revision, definition, register_id, customer_id,
                                                   sale_id, status, offline, claimed_at, redeemed_at, out_of_policy)
                    VALUES (?, ?, ?, ?, ?::jsonb, ?, ?, ?, 'redeemed', ?, ?, ?, ?)""",
                    redemptionId, couponId, code, revision, definition, registerId, customerId, saleId, offline,
                    Timestamp.from(completed), Timestamp.from(completed), outOfPolicy);
        }
        if (outOfPolicy != null) {
            flag(saleId, redemptionId, couponId, outOfPolicy);
        }
        return saleCouponOf(couponId, revision, definition);
    }

    /** A claim used after it expired or was released counts again; past the limit, the use is beyond the rules. */
    private String claimOutOfPolicy(Redemption redemption, UUID redemptionId, Instant completed) {
        boolean stillHeld = "claimed".equals(redemption.status()) && redemption.expiresAt() != null
                && !completed.isAfter(redemption.expiresAt());
        if (stillHeld) {
            return null;
        }
        CouponDefinition definition = CouponParser.parse(JSON.readTree(redemption.definition()));
        Integer limit = definition.totalLimit();
        if (limit == null) {
            return null;
        }
        Long others = jdbc.queryForObject("SELECT count(*) FROM coupon_redemption WHERE coupon_id = ? AND id <> ? AND "
                + COUNTED, Long.class, redemption.couponId(), redemptionId, Timestamp.from(clock.instant()));
        return others != null && others >= limit ? "limit_exceeded" : "claim_expired";
    }

    /** A use without a claim is fine only for a coupon a register may accept offline, in force that day. */
    private static String offlineOutOfPolicy(Optional<CouponRow> current, boolean offline, OffsetDateTime completedAt) {
        if (current.isEmpty()) {
            return "coupon_unknown";
        }
        CouponRow coupon = current.get();
        if (coupon.deleted()) {
            return "coupon_removed";
        }
        LocalDate day = completedAt.atZoneSameInstant(BUSINESS_ZONE).toLocalDate();
        CouponDefinition definition = coupon.definition();
        boolean eligible = offline && definition.isOfflineEligible() && definition.active() && definition.coversDay(day);
        return eligible ? null : "not_offline_eligible";
    }

    private SaleCoupon saleCouponOf(UUID couponId, long revision, String definition) {
        if (definition == null) {
            return SaleCoupon.NONE;
        }
        CouponDefinition coupon;
        try {
            coupon = CouponParser.parse(JSON.readTree(definition));
        } catch (CouponException unreadable) {
            return SaleCoupon.NONE;
        }
        if (coupon.benefit() instanceof UnlockRule unlock) {
            return new SaleCoupon(List.of(), Set.of(unlock.ruleId()));
        }
        return new SaleCoupon(List.of(new StoredRule(couponId.toString(), coupon.promotionRule(couponId))), Set.of());
    }

    private void flag(UUID saleId, UUID redemptionId, UUID couponId, String reason) {
        ObjectNode detail = JSON.createObjectNode().put("reason", reason).put("redemptionId", redemptionId.toString())
                .put("couponId", couponId.toString());
        auditLog.record(new AuditEntry(null, OUT_OF_POLICY, "sale", saleId, null, detail.toString()));
    }

    private Claim replay(Redemption redemption, UUID redemptionId, UUID registerId, String code) {
        if (!redemption.code().equals(code) || !redemption.registerId().equals(registerId.toString())) {
            throw new ClaimConflictException();
        }
        if (!"claimed".equals(redemption.status())) {
            throw refuse("coupon_claim_closed", "That claim was already used or released; claim the coupon again");
        }
        CouponDefinition definition = CouponParser.parse(JSON.readTree(redemption.definition()));
        Long revision = jdbc.queryForObject("SELECT coupon_revision FROM coupon_redemption WHERE id = ?", Long.class, redemptionId);
        return claimOf(redemptionId, redemption.expiresAt(), redemption.couponId(), revision == null ? 1 : revision, definition,
                unlockedRule(definition));
    }

    private static Claim claimOf(UUID redemptionId, Instant expiresAt, UUID couponId, long revision, CouponDefinition definition,
                                 ClaimRule unlocked) {
        List<ClaimRule> rules = unlocked == null
                ? List.of(new ClaimRule(couponId, revision, definition.promotionRule(couponId)))
                : List.of(unlocked);
        List<UUID> unlockedIds = unlocked == null ? List.of() : List.of(unlocked.id());
        return new Claim(redemptionId, expiresAt, couponId, revision, definition.toJson(), rules, unlockedIds,
                definition.isOfflineEligible());
    }

    /** The rule a coupon unlocks, which must still exist, be in force and apply only with a coupon. */
    private ClaimRule unlockedRule(CouponDefinition definition) {
        if (!(definition.benefit() instanceof UnlockRule unlock)) {
            return null;
        }
        UUID ruleId = UUID.fromString(unlock.ruleId());
        List<ClaimRule> rules = jdbc.query(
                "SELECT revision, definition::text AS definition FROM promotion_rule WHERE id = ? AND deleted_at IS NULL",
                (rs, row) -> new ClaimRule(ruleId, rs.getLong("revision"), JSON.readTree(rs.getString("definition"))), ruleId);
        LocalDate today = LocalDate.ofInstant(clock.instant(), BUSINESS_ZONE);
        return rules.stream()
                .filter(rule -> {
                    PromotionRuleDefinition parsed = PromotionRuleParser.parse(rule.definition());
                    return parsed.couponOnly() && parsed.isInForceOn(today);
                })
                .findFirst()
                .orElseThrow(() -> refuse("coupon_rule_unavailable", "The promotion of the coupon is paused, expired or removed"));
    }

    private long counted(UUID couponId, UUID customerId, Instant now) {
        Long count = customerId == null
                ? jdbc.queryForObject("SELECT count(*) FROM coupon_redemption WHERE coupon_id = ? AND " + COUNTED, Long.class,
                        couponId, Timestamp.from(now))
                : jdbc.queryForObject("SELECT count(*) FROM coupon_redemption WHERE coupon_id = ? AND customer_id = ? AND "
                        + COUNTED, Long.class, couponId, customerId, Timestamp.from(now));
        return count == null ? 0 : count;
    }

    private Optional<Redemption> redemption(UUID id, boolean forUpdate) {
        return jdbc.query("""
                SELECT coupon_id, code, register_id::text AS register_id, status, expires_at, sale_id, definition::text AS definition
                FROM coupon_redemption WHERE id = ?""" + (forUpdate ? " FOR UPDATE" : ""),
                (rs, row) -> new Redemption(rs.getObject("coupon_id", UUID.class), rs.getString("code"),
                        rs.getString("register_id"), rs.getString("status"),
                        rs.getTimestamp("expires_at") == null ? null : rs.getTimestamp("expires_at").toInstant(),
                        rs.getObject("sale_id", UUID.class), rs.getString("definition")), id).stream().findFirst();
    }

    /** Locks the coupon, so two claims of its last use are counted one after the other. */
    private Optional<CouponRow> couponByCode(String code) {
        return jdbc.query("SELECT id, revision, definition::text AS definition, deleted_at FROM coupon "
                + "WHERE code = ? AND deleted_at IS NULL FOR UPDATE", COUPON, code).stream().findFirst();
    }

    private Optional<CouponRow> couponById(UUID id) {
        return jdbc.query("SELECT id, revision, definition::text AS definition, deleted_at FROM coupon WHERE id = ?", COUPON, id)
                .stream().findFirst();
    }

    private static final org.springframework.jdbc.core.RowMapper<CouponRow> COUPON = (rs, row) -> {
        CouponDefinition definition = CouponParser.parse(JSON.readTree(rs.getString("definition")));
        return new CouponRow(rs.getObject("id", UUID.class), rs.getLong("revision"), definition, definition.toJson(),
                rs.getTimestamp("deleted_at") != null);
    };

    private static CouponRefusedException refuse(String code, String message) {
        return new CouponRefusedException(code, message);
    }

    /** The coupon cannot be used now; the code says why, as the register shows it. */
    public static class CouponRefusedException extends RuntimeException {

        private final String code;

        CouponRefusedException(String code, String message) {
            super(message);
            this.code = code;
        }

        /**
         * Returns the reason.
         *
         * @return such as {@code coupon_exhausted}
         */
        public String code() {
            return code;
        }
    }

    /** The id of a claim already names a claim of another code or register. */
    public static class ClaimConflictException extends RuntimeException {

        ClaimConflictException() {
            super("The id already names a claim of another coupon or register; choose a new one");
        }
    }
}
