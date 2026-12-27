package io.github.mauriciotorrez1.pos.core.integrations;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.security.SecureRandom;
import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * Creates, lists and revokes the API keys of a business, and checks the key of each call to the public API (F4-10,
 * ADR 0154). Only the owner manages them; every creation and revocation is audited.
 */
@Service
public class ApiKeys {

    /** The most keys a business may hold at once, revoked ones aside. */
    static final int MAX_ACTIVE_KEYS = 20;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String COLUMNS = "id, name, prefix, scopes, created_at, last_used_at, revoked_at";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final SecureRandom random = new SecureRandom();

    ApiKeys(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
    }

    /**
     * Creates a key. The id the panel chose is the idempotency key: repeating the request with the same name and scopes
     * answers the same key without its secret, which was shown only the first time.
     *
     * @param actorId the owner who creates it
     * @param id      a UUIDv7 chosen by the client
     * @param name    what the owner calls it
     * @param scopes  the ids of what it may read
     * @return the key, with its secret the first time
     * @throws InvalidIntegrationRequestException if the id, name or scopes break a rule, or there are too many keys
     * @throws IntegrationConflictException       if the id already names another key
     */
    @Transactional
    public IssuedApiKey create(UUID actorId, UUID id, String name, List<String> scopes) {
        Validation.requireUuidV7(id, "id");
        String cleanName = Validation.name(name, 80);
        Set<ApiScope> granted = parseScopes(scopes);
        Optional<ApiKeyView> existing = find(id);
        if (existing.isPresent()) {
            ApiKeyView key = existing.get();
            if (!key.name().equals(cleanName) || !Set.copyOf(key.scopes()).equals(ids(granted))) {
                throw new IntegrationConflictException("The id " + id + " already names another API key");
            }
            return new IssuedApiKey(key, null, true);
        }
        Integer active = jdbc.queryForObject("SELECT count(*) FROM api_key WHERE revoked_at IS NULL", Integer.class);
        if (active != null && active >= MAX_ACTIVE_KEYS) {
            throw new InvalidIntegrationRequestException("A business may hold at most " + MAX_ACTIVE_KEYS + " active API keys");
        }
        String secret = ApiKeyToken.generate(TenantContext.current().orElseThrow(), random);
        String prefix = ApiKeyToken.prefixOf(secret);
        jdbc.update("INSERT INTO api_key (id, name, prefix, key_hash, scopes, created_by) VALUES (?, ?, ?, ?, ?::text[], ?)",
                id, cleanName, prefix, ApiKeyToken.hash(secret), "{" + String.join(",", ids(granted)) + "}", actorId);
        auditLog.record(new AuditEntry(actorId, "api_key.created", "api_key", id, null,
                JSON.writeValueAsString(new KeyAudit(cleanName, prefix, List.copyOf(ids(granted))))));
        return new IssuedApiKey(find(id).orElseThrow(), secret, false);
    }

    /**
     * Lists the keys of the business, the newest first, revoked ones included.
     *
     * @return the keys, never their secrets
     */
    @Transactional(readOnly = true)
    public List<ApiKeyView> list() {
        return jdbc.query("SELECT " + COLUMNS + " FROM api_key ORDER BY created_at DESC, id DESC", ApiKeys::view);
    }

    /**
     * Revokes a key: the next call with it is answered 401. Revoking twice changes nothing.
     *
     * @param actorId the owner who revokes it
     * @param id      the key
     * @return the key after the change
     * @throws IntegrationNotFoundException if the key is not of this business
     */
    @Transactional
    public ApiKeyView revoke(UUID actorId, UUID id) {
        find(id).orElseThrow(() -> new IntegrationNotFoundException("API key", id));
        int changed = jdbc.update("UPDATE api_key SET revoked_at = now(), revoked_by = ? WHERE id = ? AND revoked_at IS NULL",
                actorId, id);
        if (changed > 0) {
            auditLog.record(new AuditEntry(actorId, "api_key.revoked", "api_key", id, null, null));
        }
        return find(id).orElseThrow();
    }

    /**
     * Finds the key of a call. The lookup runs inside the business named by the key, so a key can never match a key of
     * another business. Unknown, malformed and revoked keys all give the same empty answer. A valid key records when it
     * was used, at most once a minute, so a busy key does not write on every call.
     *
     * @param key the whole key, as received
     * @return who is calling, or empty if the key is not valid
     */
    public Optional<ApiKeyIdentity> authenticate(String key) {
        Optional<UUID> tenant = ApiKeyToken.tenantOf(key);
        if (tenant.isEmpty()) {
            return Optional.empty();
        }
        String hash = ApiKeyToken.hash(key);
        return TenantContext.callAs(tenant.get(), () -> transaction.execute(status -> {
            Optional<ApiKeyIdentity> identity = jdbc.query("SELECT id, scopes FROM api_key WHERE key_hash = ? AND revoked_at IS NULL",
                    (rs, row) -> new ApiKeyIdentity(rs.getObject("id", UUID.class), tenant.get(), scopesOf(rs.getArray("scopes"))),
                    hash).stream().findFirst();
            identity.ifPresent(found -> jdbc.update("""
                    UPDATE api_key SET last_used_at = now()
                     WHERE id = ? AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')
                    """, found.keyId()));
            return identity;
        }));
    }

    private Optional<ApiKeyView> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM api_key WHERE id = ?", ApiKeys::view, id).stream().findFirst();
    }

    private static Set<ApiScope> parseScopes(List<String> scopes) {
        if (scopes == null || scopes.isEmpty()) {
            throw new InvalidIntegrationRequestException("scopes must name at least one of catalog:read, stock:read, sales:read");
        }
        Set<ApiScope> parsed = EnumSet.noneOf(ApiScope.class);
        for (String scope : scopes) {
            parsed.add(ApiScope.fromId(scope).orElseThrow(() ->
                    new InvalidIntegrationRequestException("Unknown scope " + scope + "; use catalog:read, stock:read or sales:read")));
        }
        return parsed;
    }

    private static Set<String> ids(Set<ApiScope> scopes) {
        Set<String> ids = new LinkedHashSet<>();
        scopes.forEach(scope -> ids.add(scope.id()));
        return ids;
    }

    private static Set<ApiScope> scopesOf(Array array) throws SQLException {
        Set<ApiScope> scopes = EnumSet.noneOf(ApiScope.class);
        for (Object id : (Object[]) array.getArray()) {
            ApiScope.fromId((String) id).ifPresent(scopes::add);
        }
        return scopes;
    }

    private static ApiKeyView view(ResultSet rs, int row) throws SQLException {
        List<String> scopes = new ArrayList<>(Arrays.stream((Object[]) rs.getArray("scopes").getArray()).map(String.class::cast).toList());
        return new ApiKeyView(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("prefix"), List.copyOf(scopes),
                instant(rs.getTimestamp("created_at")), instant(rs.getTimestamp("last_used_at")), instant(rs.getTimestamp("revoked_at")));
    }

    private static Instant instant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    private record KeyAudit(String name, String prefix, List<String> scopes) {
    }
}
