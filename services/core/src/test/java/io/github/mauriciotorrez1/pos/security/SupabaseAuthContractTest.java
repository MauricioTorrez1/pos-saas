package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;

/**
 * The contract between the real {@code supabase/auth} image, the access token hook of V32 and the core (AUTH-06,
 * ADR 0125): tokens signed with ES256 by GoTrue pass the core's checks, the hook decides who gets a token and for
 * which business, and an owner needs the second factor.
 */
class SupabaseAuthContractTest extends SecuredApiTest {

    @Test
    void aTokenFromSupabaseAuthCarriesTheBusinessOfTheLinkAndPassesTheCore() {
        UUID tenant = seedTenant();
        Actor cashier = seedActor(tenant, Role.CASHIER, true);

        Reply me = call(cashier, HttpMethod.GET, "/me", null);

        assertThat(me.status()).isEqualTo(200);
        assertThat(me.body()).contains(tenant.toString()).contains("\"role\":\"cashier\"");
    }

    @Test
    void aRefreshedTokenKeepsTheBusiness() {
        UUID tenant = seedTenant();
        UUID userId = Uuid7.next();
        String email = SupabaseAuthTestClient.newEmail("refresh");
        link(tenant, userId, Role.MANAGER, email);

        SupabaseAuthTestClient.Session refreshed = supabaseAuth.refresh(supabaseAuth.signIn(email));

        assertThat(status(refreshed, "/me")).isEqualTo(200);
    }

    @Test
    void anAccountWithoutALinkOrWithAnInactiveUserGetsNoToken() {
        UUID tenant = seedTenant();
        String unlinked = SupabaseAuthTestClient.newEmail("unlinked");
        supabaseAuth.createUser(unlinked);
        UUID retiredId = Uuid7.next();
        String retired = SupabaseAuthTestClient.newEmail("retired");
        link(tenant, retiredId, Role.CASHIER, retired);
        admin.update("UPDATE app_user SET active = false WHERE tenant_id = ? AND id = ?", tenant, retiredId);

        assertThat(supabaseAuth.signInStatus(unlinked)).isEqualTo(403);
        assertThat(supabaseAuth.signInStatus(retired)).isEqualTo(403);
    }

    @Test
    void anOwnerNeedsTheSecondFactor() {
        UUID tenant = seedTenant();
        UUID ownerId = Uuid7.next();
        String email = SupabaseAuthTestClient.newEmail("owner");
        link(tenant, ownerId, Role.OWNER, email);
        SupabaseAuthTestClient.Session withPasswordOnly = supabaseAuth.signIn(email);

        assertThat(status(withPasswordOnly, "/me")).isEqualTo(403);
        assertThat(status(supabaseAuth.enrollTotp(withPasswordOnly), "/me")).isEqualTo(200);
    }

    @Test
    void theServiceRoleKeyThatSupabaseAcceptsIsRejectedByTheCore() {
        // GoTrue takes it for the admin API, but it is HS256 and has the role service_role: the core wants neither.
        String serviceRoleKey = supabaseAuth.serviceRoleKey();
        supabaseAuth.createUser(SupabaseAuthTestClient.newEmail("admin"));

        assertThat(client.get().uri("/me").header("Authorization", "Bearer " + serviceRoleKey)
                .exchange().returnResult().getStatus().value()).isEqualTo(401);
    }

    private int status(SupabaseAuthTestClient.Session session, String path) {
        return client.get().uri(path).header("Authorization", "Bearer " + session.accessToken())
                .exchange().returnResult().getStatus().value();
    }
}
