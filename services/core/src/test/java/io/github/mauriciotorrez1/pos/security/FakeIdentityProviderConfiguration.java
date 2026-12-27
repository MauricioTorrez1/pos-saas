package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.identity.AccountAlreadyExistsException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderAdmin;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/** Replaces the Supabase administration API with an in-memory one, so the invitation tests need no Supabase. */
@TestConfiguration(proxyBeanMethods = false)
public class FakeIdentityProviderConfiguration {

    /** Accounts kept in memory: one per address, like Supabase Auth. */
    public static final class FakeIdentityProvider implements IdentityProviderAdmin {

        private final Map<String, UUID> accountsByEmail = new ConcurrentHashMap<>();
        private final Set<UUID> deleted = ConcurrentHashMap.newKeySet();
        private final Map<String, Integer> invitations = new ConcurrentHashMap<>();

        @Override
        public UUID invite(String email) {
            invitations.merge(email, 1, Integer::sum);
            UUID created = Uuid7.next();
            if (accountsByEmail.putIfAbsent(email, created) != null) {
                throw new AccountAlreadyExistsException();
            }
            return created;
        }

        @Override
        public void delete(UUID accountId) {
            accountsByEmail.values().remove(accountId);
            deleted.add(accountId);
        }

        /**
         * Tells whether an address has an account.
         *
         * @param email the address, in lower case
         * @return {@code true} if it was invited and not deleted
         */
        public boolean hasAccount(String email) {
            return accountsByEmail.containsKey(email);
        }

        /**
         * Counts the invitation e-mails an address was sent, including the ones refused because it had an account.
         *
         * @param email the address, in lower case
         * @return how many times the core asked to invite it
         */
        public int invitationsTo(String email) {
            return invitations.getOrDefault(email, 0);
        }

        /**
         * Finds the account of an address.
         *
         * @param email the address, in lower case
         * @return the account id, or {@code null} if it has none
         */
        public UUID accountOf(String email) {
            return accountsByEmail.get(email);
        }

        /**
         * Tells whether an account was deleted.
         *
         * @param accountId the account
         * @return {@code true} if the core asked to delete it
         */
        public boolean wasDeleted(UUID accountId) {
            return deleted.contains(accountId);
        }
    }

    @Bean
    @Primary
    FakeIdentityProvider fakeIdentityProvider() {
        return new FakeIdentityProvider();
    }
}
