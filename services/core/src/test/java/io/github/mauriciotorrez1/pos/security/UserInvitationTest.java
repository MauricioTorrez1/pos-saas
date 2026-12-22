package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;

/** Invitations and deactivations of panel accounts (AUTH-05, ADR 0122): only inside the business of the owner. */
class UserInvitationTest extends SecuredApiTest {

    @Autowired
    private FakeIdentityProviderConfiguration.FakeIdentityProvider provider;

    private UUID tenant;
    private Actor owner;
    private UUID otherTenant;
    private Actor otherOwner;

    @BeforeAll
    void seed() {
        tenant = seedTenant();
        owner = seedActor(tenant, Role.OWNER, true);
        otherTenant = seedTenant();
        otherOwner = seedActor(otherTenant, Role.OWNER, true);
    }

    private Reply invite(Actor caller, UUID key, String body) {
        var result = client.post().uri("/users/invitations")
                .header("Authorization", caller.bearer())
                .header("Idempotency-Key", key.toString())
                .contentType(MediaType.APPLICATION_JSON).body(body)
                .exchange().expectBody(String.class).returnResult();
        return new Reply(result.getStatus().value(), result.getResponseBody(), result.getResponseHeaders());
    }

    private static String invitation(String email, String role) {
        return "{\"email\": \"" + email + "\", \"displayName\": \"Ana López\", \"role\": \"" + role + "\"}";
    }

    private static String uniqueEmail() {
        return "persona-" + UUID.randomUUID().toString().substring(0, 8) + "@example.com";
    }

    @Test
    void anInvitationCreatesTheUserAndTheLinkInTheBusinessOfTheTokenEvenIfTheBodyNamesAnother() {
        UUID key = Uuid7.next();
        String email = uniqueEmail();
        String body = "{\"email\": \"" + email.toUpperCase() + "\", \"displayName\": \" Ana López \", \"role\": \"cashier\","
                + " \"tenantId\": \"" + otherTenant + "\"}";

        Reply reply = invite(owner, key, body);

        assertThat(reply.status()).isEqualTo(201);
        assertThat(reply.body()).contains("\"id\":\"" + key + "\"").contains("\"hasAccount\":true").contains("\"role\":\"cashier\"");
        assertThat(provider.hasAccount(email)).isTrue();
        assertThat(admin.queryForObject("SELECT tenant_id FROM app_user WHERE id = ?", UUID.class, key)).isEqualTo(tenant);
        assertThat(admin.queryForObject("SELECT display_name FROM app_user WHERE id = ?", String.class, key)).isEqualTo("Ana López");
        assertThat(admin.queryForObject("SELECT tenant_id FROM auth_identity WHERE app_user_id = ?", UUID.class, key)).isEqualTo(tenant);
        assertThat(admin.queryForObject(
                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'user.invited' AND entity_id = ? AND actor_id = ?",
                Integer.class, tenant, key, owner.id())).isEqualTo(1);
        // The address is not kept by the core: only the identity provider has it.
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE new_value::text ILIKE ?", Integer.class,
                "%" + email + "%")).isZero();
    }

    @Test
    void repeatingTheKeyReturnsTheSamePersonWithoutASecondInvitation() {
        UUID key = Uuid7.next();
        String body = invitation(uniqueEmail(), "manager");
        assertThat(invite(owner, key, body).status()).isEqualTo(201);

        Reply again = invite(owner, key, body);

        assertThat(again.status()).isEqualTo(200);
        assertThat(again.body()).contains("\"id\":\"" + key + "\"");
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE action = 'user.invited' AND entity_id = ?",
                Integer.class, key)).isEqualTo(1);
    }

    @Test
    void anAddressThatAlreadyHasAnAccountIs409AndLeavesNothingBehind() {
        String email = uniqueEmail();
        assertThat(invite(owner, Uuid7.next(), invitation(email, "cashier")).status()).isEqualTo(201);
        UUID second = Uuid7.next();

        Reply reply = invite(otherOwner, second, invitation(email, "cashier"));

        assertThat(reply.status()).isEqualTo(409);
        assertThat(reply.body()).contains("account_exists");
        assertThat(admin.queryForObject("SELECT count(*) FROM app_user WHERE id = ?", Integer.class, second)).isZero();
    }

    @Test
    void aMalformedInvitationIs400() {
        assertThat(invite(owner, Uuid7.next(), invitation("not-an-address", "cashier")).status()).isEqualTo(400);
        assertThat(invite(owner, Uuid7.next(), invitation(uniqueEmail(), "admin")).status()).isEqualTo(400);
        assertThat(invite(owner, UUID.randomUUID(), invitation(uniqueEmail(), "cashier")).status())
                .as("a UUIDv4 key").isEqualTo(400);
    }

    @Test
    void onlyTheOwnerMayInviteAndListPeople() {
        Actor manager = seedActor(tenant, Role.MANAGER, true);

        assertThat(invite(manager, Uuid7.next(), invitation(uniqueEmail(), "cashier")).status()).isEqualTo(403);
        assertThat(status(manager, HttpMethod.GET, "/users", null)).isEqualTo(403);
        assertThat(status(manager, HttpMethod.POST, "/users/" + owner.id() + "/deactivate", null)).isEqualTo(403);
    }

    @Test
    void theListShowsOnlyThePeopleOfTheBusinessOfTheCaller() {
        String body = bodyOf(owner, "/users");

        assertThat(body).contains(owner.id().toString()).doesNotContain(otherOwner.id().toString());
        assertThat(body).contains("\"id\":\"" + owner.id() + "\",\"displayName\"").contains("\"self\":true");
    }

    @Test
    void deactivatingRemovesTheLinkDeletesTheAccountAndKeepsTheUser() {
        UUID key = Uuid7.next();
        String email = uniqueEmail();
        assertThat(invite(owner, key, invitation(email, "cashier")).status()).isEqualTo(201);
        UUID account = admin.queryForObject("SELECT auth_user_id FROM auth_identity WHERE app_user_id = ?", UUID.class, key);

        assertThat(status(owner, HttpMethod.POST, "/users/" + key + "/deactivate", null)).isEqualTo(204);

        assertThat(admin.queryForObject("SELECT active FROM app_user WHERE id = ?", Boolean.class, key)).isFalse();
        assertThat(admin.queryForObject("SELECT count(*) FROM auth_identity WHERE app_user_id = ?", Integer.class, key)).isZero();
        assertThat(provider.wasDeleted(account)).isTrue();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE action = 'user.deactivated' AND entity_id = ?",
                Integer.class, key)).isEqualTo(1);
        assertThat(status(owner, HttpMethod.POST, "/users/" + key + "/deactivate", null))
                .as("an inactive user is not found again").isEqualTo(404);
    }

    @Test
    void anOwnerCannotDeactivateSomeoneOfAnotherBusiness() {
        Actor stranger = seedActor(otherTenant, Role.CASHIER, true);

        assertThat(status(owner, HttpMethod.POST, "/users/" + stranger.id() + "/deactivate", null)).isEqualTo(404);

        assertThat(admin.queryForObject("SELECT active FROM app_user WHERE id = ?", Boolean.class, stranger.id())).isTrue();
    }

    @Test
    void anOwnerCannotDeactivateThemselfButCanDeactivateAnotherOwner() {
        UUID soloTenant = seedTenant();
        Actor first = seedActor(soloTenant, Role.OWNER, true);
        Actor second = seedActor(soloTenant, Role.OWNER, true);

        assertThat(status(first, HttpMethod.POST, "/users/" + first.id() + "/deactivate", null)).isEqualTo(400);
        assertThat(status(first, HttpMethod.POST, "/users/" + second.id() + "/deactivate", null)).isEqualTo(204);
        // The caller is always an active owner, so the business keeps at least one.
        assertThat(admin.queryForObject("SELECT count(*) FROM app_user WHERE tenant_id = ? AND role = 'owner' AND active",
                Integer.class, soloTenant)).isEqualTo(1);
    }
}
