package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;

/**
 * Custom roles (F4-07, ADR 0142) with real Supabase Auth tokens: the owner creates them from the permission catalog
 * and gives them to people, the permissions apply on the next request, and the guardrails hold against a manager, a
 * cashier and a crafted request: no owner-only permission ever leaves the owner, and the last owner stays an owner.
 */
class StaffRoleTest extends SecuredApiTest {

    private UUID tenant;
    private Actor owner;
    private Actor manager;

    @BeforeAll
    void seed() {
        tenant = seedTenant();
        owner = seedActor(tenant, Role.OWNER, true);
        manager = seedActor(tenant, Role.MANAGER, true);
    }

    private String roleBody(UUID id, String name, String base, String... permissions) {
        String list = String.join(",", java.util.Arrays.stream(permissions).map(p -> "\"" + p + "\"").toList());
        return "{\"id\":\"" + id + "\",\"name\":\"" + name + "\",\"baseRole\":\"" + base + "\",\"permissions\":[" + list + "]}";
    }

    private UUID createRole(String name, String base, String... permissions) {
        UUID id = Uuid7.next();
        Reply reply = call(owner, HttpMethod.POST, "/roles", roleBody(id, name, base, permissions));
        assertThat(reply.status()).as(reply.body()).isEqualTo(201);
        return id;
    }

    @Test
    void aWeekendCashierWithReportsSeesReportsOnTheNextRequestAndTheChangeIsAudited() {
        Actor cashier = seedActor(tenant, Role.CASHIER, true);
        assertThat(status(cashier, HttpMethod.GET, "/reports/sales", null)).isEqualTo(403);
        UUID role = createRole("Cajero de fin de semana", "cashier", "product.read", "pin.verify", "report.view");

        Reply assigned = call(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"roleId\":\"" + role + "\"}");

        assertThat(assigned.status()).as(assigned.body()).isEqualTo(200);
        assertThat(assigned.body()).contains("\"customRoleId\":\"" + role + "\"", "\"role\":\"cashier\"");
        assertThat(status(cashier, HttpMethod.GET, "/reports/sales", null)).isNotIn(401, 403);
        // Permissions the custom role lacks are gone even if the cashier template had them.
        assertThat(status(cashier, HttpMethod.GET, "/customers", null)).isEqualTo(403);
        assertThat(bodyOf(cashier, "/me")).contains("\"customRoleId\":\"" + role + "\"", "report.view")
                .doesNotContain("customer.read");
        Map<String, Object> audit = admin.queryForMap("""
                SELECT actor_id, new_value::text AS new_value FROM audit_log
                WHERE tenant_id = ? AND entity_id = ? AND action = 'user.role_changed'""", tenant, cashier.id());
        assertThat(audit.get("actor_id")).isEqualTo(owner.id());
        assertThat(audit.get("new_value").toString()).contains(role.toString());
    }

    @Test
    void changingARoleAppliesToItsPeopleOnTheNextRequest() {
        Actor cashier = seedActor(tenant, Role.CASHIER, true);
        UUID role = createRole("Turno de tarde", "cashier", "product.read");
        call(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"roleId\":\"" + role + "\"}");
        assertThat(status(cashier, HttpMethod.GET, "/receivables/aging", null)).isEqualTo(403);

        Reply changed = call(owner, HttpMethod.PUT, "/roles/" + role, roleBody(role, "Turno de tarde", "manager",
                "product.read", "receivables.read"));

        assertThat(changed.status()).as(changed.body()).isEqualTo(200);
        assertThat(status(cashier, HttpMethod.GET, "/receivables/aging", null)).isNotIn(401, 403);
        assertThat(admin.queryForObject("SELECT role FROM app_user WHERE id = ?", String.class, cashier.id()))
                .as("the base moves with the role").isEqualTo("manager");
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND entity_id = ? AND action = 'role.updated'""",
                Long.class, tenant, role)).isEqualTo(1);
    }

    @Test
    void noOwnerOnlyPermissionCanBeGivenToACustomRole() {
        for (Permission ownerOnly : List.of(Permission.ROLE_MANAGE, Permission.USER_ROLE_CHANGE, Permission.USER_INVITE,
                Permission.PROMOTION_MANAGE, Permission.PRICING_SETTINGS, Permission.CUSTOMER_ERASE)) {
            Reply refused = call(owner, HttpMethod.POST, "/roles",
                    roleBody(Uuid7.next(), "Casi dueño " + ownerOnly.id(), "manager", "product.read", ownerOnly.id()));

            assertThat(refused.status()).as(ownerOnly.id()).isEqualTo(422);
            assertThat(refused.body()).contains("owner_only_permission");
        }
        assertThat(admin.queryForObject("SELECT count(*) FROM staff_role WHERE tenant_id = ? AND name LIKE 'Casi dueño%'",
                Long.class, tenant)).isZero();
    }

    @Test
    void aRowWrittenBehindTheCoreStillCannotGrantAnOwnerOnlyPermission() {
        Actor cashier = seedActor(tenant, Role.CASHIER, true);
        UUID role = createRole("Manipulado", "cashier", "product.read");
        call(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"roleId\":\"" + role + "\"}");
        admin.update("INSERT INTO staff_role_permission (tenant_id, role_id, permission) VALUES (?, ?, 'role.manage')",
                tenant, role);
        admin.update("INSERT INTO staff_role_permission (tenant_id, role_id, permission) VALUES (?, ?, 'user.role.change')",
                tenant, role);

        assertThat(status(cashier, HttpMethod.GET, "/roles", null)).isEqualTo(403);
        assertThat(status(cashier, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"role\":\"owner\"}")).isEqualTo(403);
        assertThat(admin.queryForObject("SELECT role FROM app_user WHERE id = ?", String.class, cashier.id())).isEqualTo("cashier");
    }

    @Test
    void aManagerAndACashierCannotManageRolesOrGiveThemselvesOne() {
        Actor cashier = seedActor(tenant, Role.CASHIER, true);
        UUID role = createRole("Encargado de bodega", "manager", "product.read", "product.write", "price.change");

        for (Actor actor : List.of(manager, cashier)) {
            assertThat(status(actor, HttpMethod.GET, "/roles", null)).isEqualTo(403);
            assertThat(status(actor, HttpMethod.POST, "/roles", roleBody(Uuid7.next(), "Mío", "manager", "price.change")))
                    .isEqualTo(403);
            assertThat(status(actor, HttpMethod.PUT, "/roles/" + role, roleBody(role, "Mío", "manager", "price.change")))
                    .isEqualTo(403);
            assertThat(status(actor, HttpMethod.DELETE, "/roles/" + role, null)).isEqualTo(403);
            assertThat(status(actor, HttpMethod.PUT, "/users/" + actor.id() + "/role", "{\"roleId\":\"" + role + "\"}"))
                    .isEqualTo(403);
        }
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND actor_id = ? "
                + "AND action = 'access.denied' AND new_value->>'permission' = 'role.manage'", Long.class, tenant, manager.id()))
                .isPositive();
    }

    @Test
    void theLastOwnerCannotTakeACustomRole() {
        UUID otherTenant = seedTenant();
        Actor onlyOwner = seedActor(otherTenant, Role.OWNER, true);
        UUID role = Uuid7.next();
        assertThat(status(onlyOwner, HttpMethod.POST, "/roles", roleBody(role, "Supervisor", "manager", "product.read")))
                .isEqualTo(201);

        Reply refused = call(onlyOwner, HttpMethod.PUT, "/users/" + onlyOwner.id() + "/role", "{\"roleId\":\"" + role + "\"}");

        assertThat(refused.status()).isEqualTo(409);
        assertThat(admin.queryForObject("SELECT role FROM app_user WHERE id = ?", String.class, onlyOwner.id())).isEqualTo("owner");
        assertThat(status(onlyOwner, HttpMethod.GET, "/roles", null)).isEqualTo(200);
    }

    @Test
    void aRoleOfAnotherBusinessCannotBeGivenOrSeen() {
        UUID otherTenant = seedTenant();
        Actor otherOwner = seedActor(otherTenant, Role.OWNER, true);
        UUID foreign = Uuid7.next();
        assertThat(status(otherOwner, HttpMethod.POST, "/roles", roleBody(foreign, "Ajeno", "manager", "report.view")))
                .isEqualTo(201);
        Actor cashier = seedActor(tenant, Role.CASHIER, true);

        assertThat(status(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"roleId\":\"" + foreign + "\"}"))
                .isEqualTo(404);
        assertThat(bodyOf(owner, "/roles")).doesNotContain(foreign.toString());
        assertThat(status(owner, HttpMethod.PUT, "/roles/" + foreign, roleBody(foreign, "Mío", "manager"))).isEqualTo(404);
    }

    @Test
    void creatingTwiceWithTheSameIdIsIdempotentAndAReusedIdOrNameIsRefused() {
        UUID id = Uuid7.next();
        String body = roleBody(id, "Repartidor", "cashier", "customer.read");

        assertThat(status(owner, HttpMethod.POST, "/roles", body)).isEqualTo(201);
        assertThat(status(owner, HttpMethod.POST, "/roles", body)).isEqualTo(200);
        assertThat(status(owner, HttpMethod.POST, "/roles", roleBody(id, "Repartidor", "cashier", "report.view"))).isEqualTo(409);
        Reply sameName = call(owner, HttpMethod.POST, "/roles", roleBody(Uuid7.next(), " repartidor ", "manager"));
        assertThat(sameName.status()).isEqualTo(409);
        assertThat(sameName.body()).contains("role_name_taken");
        assertThat(call(owner, HttpMethod.POST, "/roles", roleBody(UUID.randomUUID(), "Sin v7", "cashier")).body())
                .contains("invalid_id");
        assertThat(call(owner, HttpMethod.POST, "/roles", roleBody(Uuid7.next(), "Otro dueño", "owner")).body())
                .contains("invalid_base_role");
        assertThat(call(owner, HttpMethod.POST, "/roles", roleBody(Uuid7.next(), "Raro", "cashier", "no.such")).body())
                .contains("unknown_permission");
    }

    @Test
    void aRoleInUseCannotBeRemovedButAFreeOneCanAndBothAreAudited() {
        Actor cashier = seedActor(tenant, Role.CASHIER, true);
        UUID role = createRole("Temporal", "cashier", "product.read");
        call(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"roleId\":\"" + role + "\"}");

        Reply inUse = call(owner, HttpMethod.DELETE, "/roles/" + role, null);
        assertThat(inUse.status()).isEqualTo(409);
        assertThat(inUse.body()).contains("role_in_use");

        assertThat(status(owner, HttpMethod.PUT, "/users/" + cashier.id() + "/role", "{\"role\":\"cashier\"}")).isEqualTo(200);
        assertThat(admin.queryForObject("SELECT custom_role_id FROM app_user WHERE id = ?", UUID.class, cashier.id())).isNull();
        assertThat(status(cashier, HttpMethod.GET, "/customers", null)).as("back to the template").isNotIn(401, 403);
        assertThat(status(owner, HttpMethod.DELETE, "/roles/" + role, null)).isEqualTo(204);
        assertThat(status(owner, HttpMethod.DELETE, "/roles/" + role, null)).isEqualTo(204);
        assertThat(admin.queryForList("""
                SELECT action FROM audit_log WHERE tenant_id = ? AND entity_id = ? ORDER BY created_at""",
                String.class, tenant, role)).containsExactly("role.created", "role.removed");
    }

    @Test
    void theListShowsTheTemplatesReadOnlyAndTheCatalogMarksOwnerOnlyPermissions() {
        createRole("Lista", "manager", "report.view");

        String body = bodyOf(owner, "/roles");

        assertThat(body).contains("\"key\":\"owner\",\"copyable\":false", "\"key\":\"manager\",\"copyable\":true",
                "\"key\":\"cashier\",\"copyable\":true", "{\"id\":\"role.manage\",\"ownerOnly\":true}",
                "{\"id\":\"price.change\",\"ownerOnly\":false}", "\"name\":\"Lista\"");
    }
}
