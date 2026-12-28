package io.github.mauriciotorrez1.pos.core.onboarding;

import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderAdmin;
import io.github.mauriciotorrez1.pos.core.onboarding.SignupRefusedException.Reason;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.BusinessSetup;
import io.github.mauriciotorrez1.pos.core.tenancy.BusinessType;
import io.github.mauriciotorrez1.pos.core.tenancy.Plan;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Creates a business from the public sign-up page (F4-01, ADR 0156). The account of the owner is made with the same
 * invitation as AUTH-05: the person gets an e-mail, sets a password and, as an owner, must enroll a TOTP factor on their
 * first sign-in. The account is created first, outside any transaction; then one transaction, with the new business
 * pinned, writes the business, its main branch, the owner, the link the token hook reads, the free plan, the setup of
 * its type and the audit entry. If that fails the account is deleted, so nothing is left half made. The idempotency key
 * becomes the id of the business, so a retry finds it and sends no second e-mail.
 */
@Service
public class SignupService {

    /** The code of the main branch of a business created by the sign-up. */
    static final String MAIN_BRANCH_CODE = "MATRIZ";

    private static final Logger LOG = LoggerFactory.getLogger(SignupService.class);
    private static final Pattern SLUG = Pattern.compile("[a-z0-9][a-z0-9-]{1,38}[a-z0-9]");
    private static final Pattern RFC = Pattern.compile("[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}");
    private static final Pattern EMAIL = Pattern.compile("[^@\\s]{1,64}@[^@\\s]{1,255}\\.[^@\\s]{2,63}");
    private static final int MAX_NAME_LENGTH = 80;
    private static final Set<String> RESERVED_SLUGS = Set.of("admin", "alta", "api", "app", "auth", "ayuda", "blog",
            "factura", "help", "login", "mail", "panel", "pos", "reparacion", "soporte", "status", "support", "tienda",
            "www");
    private static final int SIGNUPS_PER_ADDRESS_PER_DAY = 3;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final IdentityProviderAdmin provider;
    private final PlanLimits plans;
    private final BusinessSetup setup;
    private final AuditLog auditLog;
    private final AttemptLimiter inTotal;
    private final AttemptLimiter perAddress;

    SignupService(JdbcTemplate jdbc, TransactionTemplate transaction, IdentityProviderAdmin provider, PlanLimits plans,
                  BusinessSetup setup, AuditLog auditLog, Clock clock,
                  @Value("${signup.per-hour:30}") int signupsPerHour) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.provider = provider;
        this.plans = plans;
        this.setup = setup;
        this.auditLog = auditLog;
        this.inTotal = new AttemptLimiter(signupsPerHour, Duration.ofHours(1), clock);
        this.perAddress = new AttemptLimiter(SIGNUPS_PER_ADDRESS_PER_DAY, Duration.ofDays(1), clock);
    }

    /**
     * What the visitor filled in. Its {@code toString} hides the e-mail and the RFC.
     *
     * @param ownerName    the name of the person
     * @param email        their e-mail address
     * @param businessName the name of the business
     * @param slug         the short name of the business, unique among every business
     * @param rfc          the RFC of the business, or {@code null}
     * @param businessType the type code, such as {@code ice_cream}
     */
    public record SignupRequest(String ownerName, String email, String businessName, String slug, String rfc,
                                String businessType) {

        @Override
        public String toString() {
            return "SignupRequest[slug=" + slug + ", businessType=" + businessType + ", rest redacted]";
        }
    }

    /**
     * The business the sign-up created or found again.
     *
     * @param tenantId the business
     * @param slug     its short name
     * @param replayed whether the key was already used and nothing was created now
     */
    public record SignupResult(UUID tenantId, String slug, boolean replayed) {
    }

    private record Checked(String ownerName, String email, String businessName, String slug, String rfc, BusinessType type) {
    }

    /**
     * Creates a business, its owner account and its setup.
     *
     * @param idempotencyKey a UUIDv7 chosen by the page; it becomes the id of the business
     * @param request        what the visitor filled in
     * @return the business
     * @throws SignupRefusedException if a field is wrong, the slug is taken, the key was used for another slug or there
     *                                were too many sign-ups
     * @throws io.github.mauriciotorrez1.pos.core.identity.AccountAlreadyExistsException if the address has an account
     */
    public SignupResult signUp(UUID idempotencyKey, SignupRequest request) {
        if (idempotencyKey == null || idempotencyKey.version() != 7) {
            throw new SignupRefusedException(Reason.INVALID_REQUEST, "Idempotency-Key must be a UUIDv7");
        }
        Checked checked = check(request);
        Optional<String> earlier = slugOf(idempotencyKey);
        if (earlier.isPresent()) {
            if (!earlier.get().equals(checked.slug())) {
                throw new SignupRefusedException(Reason.IDEMPOTENCY_CONFLICT, "The key was used for another business");
            }
            return new SignupResult(idempotencyKey, checked.slug(), true);
        }
        if (!perAddress.tryAcquire(sha256(checked.email())) || !inTotal.tryAcquire("all")) {
            throw new SignupRefusedException(Reason.TOO_MANY_ATTEMPTS, "Too many sign-ups. Try again later.");
        }
        if (slugTaken(checked.slug())) {
            throw new SignupRefusedException(Reason.SLUG_TAKEN, "Another business already uses that address");
        }
        UUID accountId = provider.invite(checked.email());
        try {
            TenantContext.runAs(idempotencyKey, () -> transaction.executeWithoutResult(status ->
                    provision(idempotencyKey, accountId, checked)));
        } catch (DuplicateKeyException collision) {
            deleteQuietly(accountId);
            throw new SignupRefusedException(Reason.SLUG_TAKEN, "Another business already uses that address");
        } catch (RuntimeException failure) {
            deleteQuietly(accountId);
            throw failure;
        }
        return new SignupResult(idempotencyKey, checked.slug(), false);
    }

    private void provision(UUID tenantId, UUID accountId, Checked checked) {
        jdbc.update("INSERT INTO tenant (id, name, slug, rfc, business_type) VALUES (?, ?, ?, ?, ?)",
                tenantId, checked.businessName(), checked.slug(), checked.rfc(), checked.type().code());
        jdbc.update("INSERT INTO branch (id, tenant_id, code, name, is_main) VALUES (?, ?, ?, 'Sucursal principal', true)",
                Uuid7.next(), tenantId, MAIN_BRANCH_CODE);
        UUID ownerId = Uuid7.next();
        jdbc.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, 'owner', ?)",
                ownerId, tenantId, checked.ownerName(), accountId.toString());
        jdbc.update("INSERT INTO auth_identity (auth_user_id, tenant_id, app_user_id) VALUES (?, ?, ?)",
                accountId, tenantId, ownerId);
        plans.assign(Plan.FREE, ownerId);
        setup.apply(ownerId, checked.type(), null, null);
        auditLog.record(new AuditEntry(ownerId, "tenant.signed_up", "tenant", tenantId, null,
                "{\"slug\": \"" + checked.slug() + "\", \"plan\": \"" + Plan.FREE.code() + "\", \"business_type\": \""
                        + checked.type().code() + "\"}"));
    }

    /** With the business of the key pinned, row-level security shows it only if it exists. */
    private Optional<String> slugOf(UUID tenantId) {
        List<String> found = TenantContext.callAs(tenantId, () -> transaction.execute(status ->
                jdbc.queryForList("SELECT coalesce(slug, '') FROM tenant WHERE id = ?", String.class, tenantId)));
        return found == null || found.isEmpty() ? Optional.empty() : Optional.of(found.get(0));
    }

    /**
     * With no business pinned, the lookup policy of V56 shows only the business with this slug, if any. A visitor signed
     * in to another business sends that one with the request, and it would hide every slug but its own, so it is unpinned.
     */
    private boolean slugTaken(String slug) {
        Integer count = TenantContext.callWithout(() -> transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.signup_slug', ?, true)", String.class, slug);
            return jdbc.queryForObject("SELECT count(*) FROM tenant WHERE slug = ?", Integer.class, slug);
        }));
        return count != null && count > 0;
    }

    private static Checked check(SignupRequest request) {
        if (request == null) {
            throw invalid("The body must hold the sign-up");
        }
        String ownerName = name(request.ownerName(), "ownerName");
        String businessName = name(request.businessName(), "businessName");
        String email = request.email() == null ? "" : request.email().strip().toLowerCase(Locale.ROOT);
        if (!EMAIL.matcher(email).matches()) {
            throw invalid("email is not a valid address");
        }
        String slug = request.slug() == null ? "" : request.slug().strip();
        if (!SLUG.matcher(slug).matches() || slug.contains("--") || RESERVED_SLUGS.contains(slug)) {
            throw invalid("slug must have 3 to 40 lowercase letters, digits or single dashes, and not be reserved");
        }
        String rfc = request.rfc() == null || request.rfc().isBlank() ? null : request.rfc().strip().toUpperCase(Locale.ROOT);
        if (rfc != null && !RFC.matcher(rfc).matches()) {
            throw invalid("rfc is not a valid RFC");
        }
        BusinessType type = BusinessType.fromCode(request.businessType())
                .orElseThrow(() -> invalid("businessType must be hardware, ice_cream or other"));
        return new Checked(ownerName, email, businessName, slug, rfc, type);
    }

    private static String name(String value, String field) {
        String clean = value == null ? "" : value.strip();
        if (clean.isEmpty() || clean.length() > MAX_NAME_LENGTH) {
            throw invalid(field + " must have 1 to " + MAX_NAME_LENGTH + " characters");
        }
        return clean;
    }

    private static SignupRefusedException invalid(String detail) {
        return new SignupRefusedException(Reason.INVALID_REQUEST, detail);
    }

    private static String sha256(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is part of every JVM", impossible);
        }
    }

    private void deleteQuietly(UUID accountId) {
        try {
            provider.delete(accountId);
        } catch (RuntimeException failure) {
            LOG.warn("Could not delete the account of a failed sign-up; it has no business and cannot sign in", failure);
        }
    }
}
