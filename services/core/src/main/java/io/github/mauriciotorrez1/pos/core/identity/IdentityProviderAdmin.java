package io.github.mauriciotorrez1.pos.core.identity;

import java.util.UUID;

/**
 * The administration side of the identity provider that signs people in to the panel (Supabase Auth, ADR 0115).
 * It holds the only secret key that can create accounts, so it lives in the core and never in the panel.
 */
public interface IdentityProviderAdmin {

    /**
     * Creates an account for an e-mail address and sends it the invitation e-mail.
     *
     * @param email the address, already validated
     * @return the id of the new account ({@code sub} of its tokens)
     * @throws AccountAlreadyExistsException        if the address already has an account
     * @throws IdentityProviderNotConfiguredException if this deployment has no administration key
     * @throws IdentityProviderUnavailableException  if the provider failed or did not answer
     */
    UUID invite(String email);

    /**
     * Deletes an account, which also ends its sessions. Deleting one that no longer exists is not an error.
     *
     * @param accountId the id of the account
     * @throws IdentityProviderNotConfiguredException if this deployment has no administration key
     * @throws IdentityProviderUnavailableException  if the provider failed or did not answer
     */
    void delete(UUID accountId);
}
