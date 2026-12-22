package io.github.mauriciotorrez1.pos.core.identity;

/** This deployment has no key to administer the accounts of the panel (only Supabase Auth has one). */
public class IdentityProviderNotConfiguredException extends RuntimeException {

    /** Creates the exception. Its message never includes an address or a key. */
    public IdentityProviderNotConfiguredException() {
        super("Inviting users needs the Supabase administration key");
    }
}
