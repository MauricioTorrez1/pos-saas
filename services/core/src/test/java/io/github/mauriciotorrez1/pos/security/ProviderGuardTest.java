package io.github.mauriciotorrez1.pos.security;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** Only Supabase Auth may sign people in since Keycloak left (AUTH-08, ADR 0125). */
class ProviderGuardTest {

    @Test
    void supabaseIsAccepted() {
        assertThatCode(() -> SecurityConfiguration.requireSupabase("supabase")).doesNotThrowAnyException();
    }

    @Test
    void anOldKeycloakSettingStopsTheCore() {
        assertThatThrownBy(() -> SecurityConfiguration.requireSupabase("keycloak"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("must be supabase");
    }

    @Test
    void aTypoStopsTheCoreInsteadOfFallingBackToAnotherIssuer() {
        assertThatThrownBy(() -> SecurityConfiguration.requireSupabase("supabse"))
                .isInstanceOf(IllegalStateException.class);
    }
}
