package io.github.mauriciotorrez1.pos.core.identity.supabase;

import io.github.mauriciotorrez1.pos.core.identity.AccountAlreadyExistsException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderAdmin;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderNotConfiguredException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderUnavailableException;
import java.net.http.HttpClient;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Calls the administration API of Supabase Auth ({@code /auth/v1/invite} and {@code /auth/v1/admin/users}) with the
 * secret key. Nothing of the answer, the address or the key is kept in exceptions or logs.
 */
class SupabaseAdminClient implements IdentityProviderAdmin {

    private final SupabaseAdminProperties properties;
    private final RestClient restClient;

    SupabaseAdminClient(SupabaseAdminProperties properties) {
        this.properties = properties;
        HttpClient httpClient = HttpClient.newBuilder().connectTimeout(properties.connectTimeout()).build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(httpClient);
        factory.setReadTimeout(properties.readTimeout());
        RestClient.Builder builder = RestClient.builder().requestFactory(factory);
        this.restClient = properties.isConfigured() ? builder.baseUrl(properties.url().strip() + "/auth/v1").build() : builder.build();
    }

    @Override
    public UUID invite(String email) {
        requireConfigured();
        try {
            InvitedUser user = restClient.post().uri("/invite")
                    .header("apikey", properties.secretKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("email", email))
                    .exchange((request, response) -> {
                        HttpStatusCode status = response.getStatusCode();
                        if (status.is2xxSuccessful()) {
                            return response.bodyTo(InvitedUser.class);
                        }
                        // 422 email_exists (or the older 400 "already registered") means the address has an account.
                        if (status.value() == 422 || status.value() == 400) {
                            throw new AccountAlreadyExistsException();
                        }
                        throw new IdentityProviderUnavailableException();
                    });
            if (user == null || user.id() == null) {
                throw new IdentityProviderUnavailableException();
            }
            return user.id();
        } catch (RestClientException failure) {
            throw new IdentityProviderUnavailableException();
        }
    }

    @Override
    public void delete(UUID accountId) {
        requireConfigured();
        try {
            restClient.delete().uri("/admin/users/{id}", accountId)
                    .header("apikey", properties.secretKey())
                    .exchange((request, response) -> {
                        int status = response.getStatusCode().value();
                        if (response.getStatusCode().is2xxSuccessful() || status == 404) {
                            return null;
                        }
                        throw new IdentityProviderUnavailableException();
                    });
        } catch (RestClientException failure) {
            throw new IdentityProviderUnavailableException();
        }
    }

    private void requireConfigured() {
        if (!properties.isConfigured()) {
            throw new IdentityProviderNotConfiguredException();
        }
    }

    /**
     * The part of the invited user that the core reads.
     *
     * @param id the id of the new account
     */
    record InvitedUser(UUID id) {
    }
}
