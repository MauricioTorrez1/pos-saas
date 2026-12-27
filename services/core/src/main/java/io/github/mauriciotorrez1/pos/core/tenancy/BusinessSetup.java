package io.github.mauriciotorrez1.pos.core.tenancy;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/**
 * The setup of a business by its type (F4-02, ADR 0156). Applying a type writes the single {@code tenant_setup} row of
 * the business, so running the wizard again never duplicates anything; the minimum margin is only seeded when the
 * owner never set one, so a second run does not undo their decision.
 */
@Service
public class BusinessSetup {

    /** The longest ticket header the register prints. */
    public static final int MAX_TICKET_HEADER_LENGTH = 400;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final TypeReference<Map<String, String>> SHORTCUTS = new TypeReference<>() {
    };

    private final JdbcTemplate jdbc;
    private final PlanLimits plans;
    private final AuditLog auditLog;

    BusinessSetup(JdbcTemplate jdbc, PlanLimits plans, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.plans = plans;
        this.auditLog = auditLog;
    }

    /**
     * What the wizard chose for a business, and what of it the plan turns on.
     *
     * @param businessType     the type of business
     * @param modules          the modules the owner chose
     * @param effectiveModules the chosen modules that the plan also turns on
     * @param units            the base units of its products
     * @param categories       the suggested categories
     * @param taxRateBp        the VAT rate of a new product, in basis points
     * @param pricesIncludeTax whether typed prices include VAT
     * @param ticketHeader     the header of the ticket
     * @param shortcuts        suggested keys of the register, by action
     * @param revision         how many times the wizard ran
     * @param appliedAt        when it last ran
     */
    public record SetupView(BusinessType businessType, Set<PlanModule> modules, Set<PlanModule> effectiveModules,
                            List<String> units, List<String> categories, int taxRateBp, boolean pricesIncludeTax,
                            String ticketHeader, Map<String, String> shortcuts, int revision, Instant appliedAt) {
    }

    /**
     * Reads the setup of the business of the transaction.
     *
     * @return the setup, or empty if the wizard never ran (a business set up by hand)
     */
    @Transactional(readOnly = true)
    public Optional<SetupView> current() {
        Plan plan = plans.currentPlan();
        return jdbc.query("""
                SELECT business_type, modules, units, categories, default_tax_rate_bp, prices_include_tax, ticket_header,
                       shortcuts::text AS shortcuts, revision, applied_at
                FROM tenant_setup
                """, (rs, row) -> view(rs, plan)).stream().findFirst();
    }

    /**
     * Applies the defaults of a type to the business of the transaction, replacing what the wizard wrote before.
     *
     * @param actorId      who runs it, for the audit entry
     * @param type         the type of business
     * @param modules      the modules the owner chose, or {@code null} for those of the type
     * @param ticketHeader the header of the ticket, or {@code null} for one made from the name of the business
     * @return the setup as stored
     * @throws IllegalArgumentException if the ticket header is blank or too long
     */
    @Transactional
    public SetupView apply(UUID actorId, BusinessType type, Set<PlanModule> modules, String ticketHeader) {
        BusinessDefaults defaults = BusinessDefaults.of(type);
        Set<PlanModule> chosen = modules == null ? defaults.modules() : modules;
        String header = ticketHeader == null ? defaultHeader(defaults) : ticketHeader.strip();
        if (header.isEmpty() || header.length() > MAX_TICKET_HEADER_LENGTH) {
            throw new IllegalArgumentException("ticketHeader must have 1 to " + MAX_TICKET_HEADER_LENGTH + " characters");
        }
        String shortcuts = JSON.writeValueAsString(defaults.shortcuts());
        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO tenant_setup (business_type, modules, units, categories, default_tax_rate_bp,
                                              prices_include_tax, ticket_header, shortcuts, revision, applied_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, 1, ?)
                    ON CONFLICT (tenant_id) DO UPDATE SET
                        business_type = excluded.business_type, modules = excluded.modules, units = excluded.units,
                        categories = excluded.categories, default_tax_rate_bp = excluded.default_tax_rate_bp,
                        prices_include_tax = excluded.prices_include_tax, ticket_header = excluded.ticket_header,
                        shortcuts = excluded.shortcuts, revision = tenant_setup.revision + 1,
                        applied_by = excluded.applied_by, applied_at = now()
                    """);
            statement.setString(1, type.code());
            statement.setArray(2, connection.createArrayOf("text", chosen.stream().map(PlanModule::key).sorted().toArray()));
            statement.setArray(3, connection.createArrayOf("text", defaults.units().toArray()));
            statement.setArray(4, connection.createArrayOf("text", defaults.categories().toArray()));
            statement.setInt(5, defaults.taxRateBp());
            statement.setBoolean(6, defaults.pricesIncludeTax());
            statement.setString(7, header);
            statement.setString(8, shortcuts);
            statement.setObject(9, actorId);
            return statement;
        });
        jdbc.update("UPDATE tenant SET business_type = ?, updated_at = now() WHERE id = current_tenant_id()", type.code());
        // Only the first time: a margin the owner set in Ajustes is theirs (ADR 0136).
        jdbc.update("INSERT INTO pricing_setting (min_margin_bp, updated_by) VALUES (?, ?) ON CONFLICT (tenant_id) DO NOTHING",
                defaults.minMarginBp(), actorId);
        SetupView stored = current().orElseThrow();
        auditLog.record(new AuditEntry(actorId, "business.setup_applied", "tenant", tenantId(), null,
                "{\"business_type\": \"" + type.code() + "\", \"revision\": " + stored.revision() + "}"));
        return stored;
    }

    private String defaultHeader(BusinessDefaults defaults) {
        Map<String, String> business = jdbc.queryForObject("SELECT name, rfc FROM tenant WHERE id = current_tenant_id()",
                (rs, row) -> {
                    Map<String, String> found = new LinkedHashMap<>();
                    found.put("name", rs.getString("name"));
                    found.put("rfc", rs.getString("rfc"));
                    return found;
                });
        StringBuilder header = new StringBuilder(business.get("name"));
        if (business.get("rfc") != null) {
            header.append("\nRFC: ").append(business.get("rfc"));
        }
        header.append('\n').append(defaults.ticketFarewell());
        return header.length() > MAX_TICKET_HEADER_LENGTH ? header.substring(0, MAX_TICKET_HEADER_LENGTH) : header.toString();
    }

    private UUID tenantId() {
        return jdbc.queryForObject("SELECT current_tenant_id()", UUID.class);
    }

    private static SetupView view(ResultSet rs, Plan plan) throws SQLException {
        Set<PlanModule> modules = modules(rs.getArray("modules"));
        Set<PlanModule> effective = modules.isEmpty() ? EnumSet.noneOf(PlanModule.class) : EnumSet.copyOf(modules);
        effective.retainAll(plan.modules());
        return new SetupView(BusinessType.fromCode(rs.getString("business_type")).orElse(BusinessType.OTHER), modules,
                Set.copyOf(effective), strings(rs.getArray("units")), strings(rs.getArray("categories")),
                rs.getInt("default_tax_rate_bp"), rs.getBoolean("prices_include_tax"), rs.getString("ticket_header"),
                JSON.readValue(rs.getString("shortcuts"), SHORTCUTS), rs.getInt("revision"),
                rs.getTimestamp("applied_at").toInstant());
    }

    private static Set<PlanModule> modules(Array stored) throws SQLException {
        return strings(stored).stream().map(PlanModule::fromKey).flatMap(Optional::stream)
                .collect(Collectors.toCollection(() -> EnumSet.noneOf(PlanModule.class)));
    }

    private static List<String> strings(Array stored) throws SQLException {
        return Arrays.stream((Object[]) stored.getArray()).map(String::valueOf).toList();
    }
}
