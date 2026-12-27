package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The webhooks cannot be aimed at the core, its network or the cloud metadata server (SSRF, ADR 0157). */
class WebhookUrlPolicyTest {

    private static WebhookUrlPolicy resolvingTo(String... addresses) {
        return new WebhookUrlPolicy(host -> {
            List<InetAddress> resolved = new java.util.ArrayList<>();
            for (String address : addresses) {
                resolved.add(InetAddress.getByName(address));
            }
            return resolved;
        }, false);
    }

    @ParameterizedTest
    @ValueSource(strings = {"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.10", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254", "198.18.0.1"})
    void privateLoopbackLinkLocalAndMetadataAddressesAreNotPublic(String address) throws UnknownHostException {
        assertThat(WebhookUrlPolicy.isPublic(InetAddress.getByName(address))).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "34.120.0.1"})
    void publicAddressesArePublic(String address) throws UnknownHostException {
        assertThat(WebhookUrlPolicy.isPublic(InetAddress.getByName(address))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"http://hooks.example.com/pos", "ftp://hooks.example.com", "https://user:pass@hooks.example.com/",
            "https://hooks.example.com/#frag", "https://localhost/hook", "https://metadata.google.internal/computeMetadata/v1/",
            "https://api.localhost/x", "not a url", ""})
    void onlyPlainHttpsUrlsToPublicNamesAreAccepted(String url) {
        assertThatThrownBy(() -> resolvingTo("8.8.8.8").check(url)).isInstanceOf(InvalidIntegrationRequestException.class);
    }

    @Test
    void aNameThatResolvesToAnyPrivateAddressIsRefused() {
        assertThatThrownBy(() -> resolvingTo("8.8.8.8", "10.0.0.5").check("https://hooks.example.com/pos"))
                .isInstanceOf(InvalidIntegrationRequestException.class).hasMessageContaining("public address");
        assertThatThrownBy(() -> resolvingTo("169.254.169.254").check("https://169.254.169.254/latest/meta-data"))
                .isInstanceOf(InvalidIntegrationRequestException.class);
    }

    @Test
    void aPublicHttpsUrlIsAccepted() {
        assertThat(resolvingTo("93.184.215.14").check("https://hooks.example.com/pos?token=abc"))
                .isEqualTo(URI.create("https://hooks.example.com/pos?token=abc"));
    }

    @Test
    void aNameThatDoesNotResolveIsRefused() {
        WebhookUrlPolicy unresolvable = new WebhookUrlPolicy(host -> {
            throw new UnknownHostException(host);
        }, false);

        assertThatThrownBy(() -> unresolvable.check("https://nowhere.example/")).isInstanceOf(InvalidIntegrationRequestException.class);
    }

    @Test
    void theTransportChecksTheAddressAgainRightBeforeSendingSoARebindIsBlocked() {
        // The name was public when it was saved; now it points at the metadata server.
        HttpWebhookTransport transport = new HttpWebhookTransport(resolvingTo("169.254.169.254"), Duration.ofSeconds(1), Duration.ofSeconds(1));

        WebhookTransport.Outcome outcome = transport.post(URI.create("https://hooks.example.com/pos"), Map.of(), "{}");

        assertThat(outcome.statusCode()).isNull();
        assertThat(outcome.error()).isEqualTo(WebhookUrlPolicy.BLOCKED);
        assertThat(outcome.succeeded()).isFalse();
    }
}
