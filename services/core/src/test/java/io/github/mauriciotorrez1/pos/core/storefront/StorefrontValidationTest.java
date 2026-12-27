package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.storefront.StorefrontFailures.InvalidStorefrontException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** What the owner may set on the storefront (ADR 0155), and the short cache of the public side. */
class StorefrontValidationTest {

    private static StorefrontSettings.Settings settings(String slug) {
        return new StorefrontSettings.Settings(slug, " Tlapalería Torres ", "  ", true, 2_000, 3_000);
    }

    @Test
    void theSlugIsTidiedAndTheTextsTrimmed() {
        StorefrontSettings.Settings checked = StorefrontSettings.validate(settings(" Tlapaleria-Torres "));
        assertThat(checked.slug()).isEqualTo("tlapaleria-torres");
        assertThat(checked.displayName()).isEqualTo("Tlapalería Torres");
        assertThat(checked.description()).as("a blank description is absent").isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"ab", "-tienda", "tienda-", "tien--da", "tienda torres", "tienda_torres", "tienda/../x",
            "una-direccion-demasiado-larga-para-la-tienda-x"})
    void aSlugThatCannotBeAnAddressIsRefused(String slug) {
        assertThatThrownBy(() -> StorefrontSettings.validate(settings(slug)))
                .isInstanceOfSatisfying(InvalidStorefrontException.class, failed -> assertThat(failed.field()).isEqualTo("slug"));
    }

    @Test
    void aNegativeOrHugeMarginIsRefused() {
        assertThatThrownBy(() -> StorefrontSettings.validate(
                new StorefrontSettings.Settings("tienda", "Tienda", null, true, -1, 0)))
                .isInstanceOfSatisfying(InvalidStorefrontException.class, failed -> assertThat(failed.field()).isEqualTo("safetyMarginMilli"));
        assertThatThrownBy(() -> StorefrontSettings.validate(
                new StorefrontSettings.Settings("tienda", "Tienda", null, true, 0, StorefrontSettings.MAX_MILLI + 1)))
                .isInstanceOfSatisfying(InvalidStorefrontException.class, failed -> assertThat(failed.field()).isEqualTo("lowStockMilli"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"http://example.com/a.jpg", "javascript:alert(1)", "https://example.com/a.jpg\" onerror=\"x",
            "https://user:pass@example.com/a.jpg", "https:///a.jpg", "data:image/png;base64,AAAA", "https://exa mple.com/a.jpg"})
    void onlyAPlainHttpsImageIsShown(String url) {
        assertThat(StorefrontSettings.isSafeImageUrl(url)).isFalse();
    }

    @Test
    void anHttpsImageWithAHostIsShown() {
        assertThat(StorefrontSettings.isSafeImageUrl("https://cdn.example.com/products/martillo.jpg?w=600")).isTrue();
    }

    @Test
    void emptyStorefrontFieldsOfAProductAreAbsent() {
        StorefrontSettings.Publication checked = StorefrontSettings.validate(
                new StorefrontSettings.Publication("  Herramienta ", "", " ", null));
        assertThat(checked).isEqualTo(new StorefrontSettings.Publication("Herramienta", null, null, null));
    }

    @Test
    void theCacheKeepsAnAnswerForItsLifetimeOnlyAndStaysBounded() {
        MutableClock clock = new MutableClock();
        ShortLivedCache<Integer> cache = new ShortLivedCache<>(Duration.ofSeconds(30), 2, clock);
        AtomicInteger computed = new AtomicInteger();

        assertThat(cache.get("a", computed::incrementAndGet)).isEqualTo(1);
        assertThat(cache.get("a", computed::incrementAndGet)).as("kept").isEqualTo(1);
        clock.advance(Duration.ofSeconds(30));
        assertThat(cache.get("a", computed::incrementAndGet)).as("expired").isEqualTo(2);

        cache.get("b", computed::incrementAndGet);
        int beforeFull = computed.get();
        cache.get("c", computed::incrementAndGet);
        cache.get("c", computed::incrementAndGet);
        assertThat(computed.get()).as("full: the third key is computed every time, never kept").isEqualTo(beforeFull + 2);

        cache.clear();
        cache.get("a", computed::incrementAndGet);
        assertThat(computed.get()).as("cleared").isEqualTo(beforeFull + 3);
    }

    private static final class MutableClock extends Clock {

        private Instant now = Instant.parse("2026-12-26T12:00:00Z");

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
