package io.github.mauriciotorrez1.pos.core.branches;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The branches of the business and their registers (F4-05, ADR 0151). The owner creates and renames branches; a register
 * joins a branch with the enrollment key of ADR 0043 and never leaves it. Everything runs for the business of the
 * current transaction (ADR 0035).
 */
@Service
public class Branches {

    /** The longest name of a branch. */
    public static final int MAX_NAME_LENGTH = 80;

    private static final Pattern CODE = Pattern.compile("[A-Z0-9]{1,10}");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final PlanLimits plans;

    Branches(JdbcTemplate jdbc, AuditLog auditLog, PlanLimits plans) {
        this.plans = plans;
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * Lists the branches with their registers, the main branch first and then by code.
     *
     * @return the branches
     */
    @Transactional(readOnly = true)
    public List<BranchView> list() {
        Map<UUID, List<BranchView.RegisterView>> registers = new LinkedHashMap<>();
        jdbc.query("""
                SELECT r.id, r.branch_id, r.code, r.name, d.register_id IS NOT NULL AS enrolled, d.revoked_at IS NOT NULL AS revoked
                FROM register r LEFT JOIN register_device d ON d.tenant_id = r.tenant_id AND d.register_id = r.id
                WHERE r.kind = 'device'
                ORDER BY r.code
                """, rs -> {
            registers.computeIfAbsent(rs.getObject("branch_id", UUID.class), key -> new ArrayList<>())
                    .add(new BranchView.RegisterView(rs.getObject("id", UUID.class), rs.getString("code"), rs.getString("name"),
                            rs.getBoolean("enrolled"), rs.getBoolean("revoked")));
        });
        UUID main = mainBranch();
        return jdbc.query("SELECT id, code, name FROM branch ORDER BY code", (rs, row) -> {
            UUID id = rs.getObject("id", UUID.class);
            return new BranchView(id, rs.getString("code"), rs.getString("name"), id.equals(main),
                    List.copyOf(registers.getOrDefault(id, List.of())));
        }).stream().sorted((a, b) -> Boolean.compare(b.main(), a.main())).toList();
    }

    /**
     * Creates a branch with no registers yet.
     *
     * @param actorId who creates it
     * @param code    1 to 10 uppercase letters or digits, unique in the business; it never changes
     * @param name    1 to 80 characters
     * @return the new branch
     * @throws InvalidBranchException   if the code or the name is not valid
     * @throws BranchCodeTakenException if another branch has the code
     */
    @Transactional
    public BranchView create(UUID actorId, String code, String name) {
        String cleanCode = requireCode(code);
        String cleanName = requireName(name);
        plans.requireRoomFor(LimitedResource.BRANCHES, 1);
        UUID id = Uuid7.next();
        try {
            jdbc.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, current_tenant_id(), ?, ?)", id, cleanCode, cleanName);
        } catch (DuplicateKeyException taken) {
            throw new BranchCodeTakenException(cleanCode);
        }
        ObjectNode value = JSON.createObjectNode();
        value.put("code", cleanCode);
        value.put("name", cleanName);
        auditLog.record(new AuditEntry(actorId, "branch.created", "branch", id, null, value.toString()));
        return new BranchView(id, cleanCode, cleanName, false, List.of());
    }

    /**
     * Gives a branch a new name. Its code stays.
     *
     * @param actorId who renames it
     * @param id      the branch
     * @param name    1 to 80 characters
     * @return the branch with its new name
     * @throws InvalidBranchException if the name is not valid
     * @throws UnknownBranchException if the business has no such branch
     */
    @Transactional
    public BranchView rename(UUID actorId, UUID id, String name) {
        String cleanName = requireName(name);
        List<String> previous = jdbc.queryForList("SELECT name FROM branch WHERE id = ?", String.class, id);
        if (previous.isEmpty()) {
            throw new UnknownBranchException("branch", id);
        }
        jdbc.update("UPDATE branch SET name = ?, updated_at = now() WHERE id = ?", cleanName, id);
        ObjectNode before = JSON.createObjectNode().put("name", previous.get(0));
        ObjectNode after = JSON.createObjectNode().put("name", cleanName);
        auditLog.record(new AuditEntry(actorId, "branch.renamed", "branch", id, before.toString(), after.toString()));
        return list().stream().filter(branch -> branch.id().equals(id)).findFirst().orElseThrow();
    }

    /**
     * Returns the main branch of the business, where every record without a register counts.
     *
     * @return its id
     */
    @Transactional(readOnly = true)
    public UUID mainBranch() {
        return jdbc.queryForObject("SELECT main_branch_id()", UUID.class);
    }

    private static String requireCode(String code) {
        if (code == null || !CODE.matcher(code.strip()).matches()) {
            throw new InvalidBranchException("code must be 1 to 10 uppercase letters or digits");
        }
        return code.strip();
    }

    private static String requireName(String name) {
        if (name == null || name.isBlank() || name.strip().length() > MAX_NAME_LENGTH) {
            throw new InvalidBranchException("name must have 1 to " + MAX_NAME_LENGTH + " characters");
        }
        return name.strip();
    }
}
