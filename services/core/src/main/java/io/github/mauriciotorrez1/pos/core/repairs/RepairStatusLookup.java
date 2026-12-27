package io.github.mauriciotorrez1.pos.core.repairs;

import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The public status page of a repair (F2-24, ADR 0137): a customer types the folio of their receipt and their phone
 * number and sees the state of the order and its dates. The folio is a counter, so it can be guessed; the phone is what
 * proves the order is theirs. The page has no session, so the order is found by its folio in a transaction that sees
 * only the orders with that folio (policy {@code repair_order_public_lookup}); its states are then read pinned to that
 * order's business, under the usual row-level security.
 *
 * <p>An unknown folio, a wrong phone and a folio shared by two businesses with the same phone all give the same
 * answer, and every failed attempt counts against the folio typed, whether or not it exists, so neither the answer nor
 * the lock tells an attacker which folios are real.
 */
@Service
class RepairStatusLookup {

    /** How many digits of a phone are compared: a Mexican number without its country code. */
    static final int COMPARED_DIGITS = 10;

    private static final Logger LOG = LoggerFactory.getLogger(RepairStatusLookup.class);
    private static final Pattern FOLIO = Pattern.compile("^[A-Z0-9]{4}-R[A-Z0-9]{2}-[0-9]{5}$");
    private static final Pattern FOLIO_WITHOUT_DASHES = Pattern.compile("^[A-Z0-9]{4}R[A-Z0-9]{2}[0-9]{5}$");
    private static final int MIN_PHONE_DIGITS = 10;
    private static final int MAX_PHONE_DIGITS = 15;
    private static final int MAX_TYPED_LENGTH = 40;
    private static final int FAILURES_PER_FOLIO = 5;
    private static final String ALL = "all";
    private static final byte[] NO_PHONE = "0000000000".getBytes(StandardCharsets.US_ASCII);

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AttemptLimiter failures;
    private final AttemptLimiter lookups;

    RepairStatusLookup(JdbcTemplate jdbc, TransactionTemplate transaction, Clock clock,
            @Value("${repair-status.lookups-per-minute:60}") int lookupsPerMinute) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.failures = new AttemptLimiter(FAILURES_PER_FOLIO, Duration.ofHours(1), clock);
        this.lookups = new AttemptLimiter(lookupsPerMinute, Duration.ofMinutes(1), clock);
    }

    /**
     * Finds the order of a folio and a phone and describes its state.
     *
     * @param typedFolio the folio as the customer typed it, with or without dashes
     * @param typedPhone the phone as the customer typed it, with or without spaces or country code
     * @return the state and its dates
     * @throws RepairStatusFailures.RepairNotFoundException if no order has that folio and phone
     * @throws RepairStatusFailures.TooManyAttemptsException if the folio failed too often, or the page is flooded
     */
    RepairStatusView find(String typedFolio, String typedPhone) {
        // A signed-in customer sends their own business with the request; the folio alone decides which one answers.
        return TenantContext.callWithout(() -> lookUp(typedFolio, typedPhone));
    }

    private RepairStatusView lookUp(String typedFolio, String typedPhone) {
        if (!lookups.tryAcquire(ALL)) {
            throw new RepairStatusFailures.TooManyAttemptsException();
        }
        String folio = normalizeFolio(typedFolio).orElseThrow(RepairStatusFailures.RepairNotFoundException::new);
        if (failures.isExhausted(folio)) {
            throw new RepairStatusFailures.TooManyAttemptsException();
        }
        if (TenantContext.current().isPresent()) {
            throw new IllegalStateException("The status page must look a folio up without a business pinned");
        }
        Optional<byte[]> phone = comparablePhone(typedPhone);
        List<Candidate> withFolio = transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.repair_lookup_folio', ?, true)", String.class, folio);
            return jdbc.query("SELECT tenant_id, id, customer_phone FROM repair_order WHERE folio = ?",
                    (rs, row) -> new Candidate(rs.getObject("tenant_id", UUID.class), rs.getObject("id", UUID.class),
                            rs.getString("customer_phone")), folio);
        });
        // A phone that cannot be one is still compared, so it takes as long as a wrong phone; it never matches.
        List<Candidate> compared = matchingPhone(withFolio, phone.orElse(NO_PHONE));
        List<Candidate> matching = phone.isPresent() ? compared : List.of();
        if (matching.size() != 1) {
            failures.tryAcquire(folio);
            if (matching.size() > 1) {
                LOG.warn("Two businesses share a repair folio and a phone; the status page refuses both");
            }
            throw new RepairStatusFailures.RepairNotFoundException();
        }
        Candidate order = matching.get(0);
        return TenantContext.callAs(order.tenantId(), () -> describe(order.orderId()));
    }

    /**
     * Puts a typed folio in the stored form: capitals, no spaces, and the two dashes even if the customer left them out.
     *
     * @param typed the folio as typed
     * @return the folio, or empty when it cannot be one
     */
    static Optional<String> normalizeFolio(String typed) {
        if (typed == null || typed.length() > MAX_TYPED_LENGTH) {
            return Optional.empty();
        }
        String folio = typed.replaceAll("\\s", "").toUpperCase(Locale.ROOT);
        if (FOLIO.matcher(folio).matches()) {
            return Optional.of(folio);
        }
        if (FOLIO_WITHOUT_DASHES.matcher(folio).matches()) {
            return Optional.of(folio.substring(0, 4) + "-" + folio.substring(4, 7) + "-" + folio.substring(7));
        }
        return Optional.empty();
    }

    /**
     * The part of a phone that is compared: its last ten digits, so {@code +52 55 1234 5678} and {@code 5512345678}
     * are the same number.
     *
     * @param typed the phone as typed or stored
     * @return the digits to compare, or empty when it has fewer than 10 or more than 15 digits
     */
    static Optional<byte[]> comparablePhone(String typed) {
        if (typed == null || typed.length() > MAX_TYPED_LENGTH) {
            return Optional.empty();
        }
        String digits = typed.replaceAll("[^0-9]", "");
        if (digits.length() < MIN_PHONE_DIGITS || digits.length() > MAX_PHONE_DIGITS) {
            return Optional.empty();
        }
        return Optional.of(digits.substring(digits.length() - COMPARED_DIGITS).getBytes(StandardCharsets.US_ASCII));
    }

    private record Candidate(UUID tenantId, UUID orderId, String phone) {
    }

    /**
     * Compares the phone with every candidate in constant time, and with a placeholder when there is none, so the time
     * of the answer does not tell whether the folio exists or how much of the phone was right.
     */
    private static List<Candidate> matchingPhone(List<Candidate> candidates, byte[] typed) {
        if (candidates.isEmpty()) {
            MessageDigest.isEqual(NO_PHONE, typed);
            return List.of();
        }
        return candidates.stream()
                .filter(candidate -> MessageDigest.isEqual(comparablePhone(candidate.phone()).orElse(NO_PHONE), typed))
                .toList();
    }

    /** Must run pinned to the order's business. */
    private RepairStatusView describe(UUID orderId) {
        return transaction.execute(status -> {
            Map<String, Object> order = jdbc.queryForMap("SELECT folio, received_at FROM repair_order WHERE id = ?", orderId);
            List<RepairStatusView.Step> history = jdbc.query("""
                    SELECT to_status, changed_at FROM repair_status_change WHERE order_id = ? ORDER BY step
                    """, (rs, row) -> new RepairStatusView.Step(rs.getString("to_status"),
                    rs.getTimestamp("changed_at").toInstant()), orderId);
            LocalDate warrantyUntil = jdbc.query("SELECT warranty_until FROM repair_delivery WHERE order_id = ?",
                    (rs, row) -> rs.getObject("warranty_until", LocalDate.class), orderId).stream()
                    .filter(Objects::nonNull).findFirst().orElse(null);
            Instant receivedAt = ((Timestamp) order.get("received_at")).toInstant();
            RepairStatusView.Step last = history.isEmpty() ? null : history.getLast();
            return new RepairStatusView((String) order.get("folio"),
                    last == null ? RepairStatus.RECEIVED.code() : last.status(), receivedAt,
                    last == null ? receivedAt : last.changedAt(), history, warrantyUntil);
        });
    }
}
