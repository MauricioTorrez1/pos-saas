package io.github.mauriciotorrez1.pos.core.integrations;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.Map;

/**
 * Sends deliveries with the HTTP client of the JDK. It checks the addresses of the host right before each delivery, so
 * a name that now points at a private address is refused (ADR 0154), never follows a redirect, and reads no body: a
 * receiver cannot make the core download anything.
 */
public class HttpWebhookTransport implements WebhookTransport {

    private final HttpClient client;
    private final WebhookUrlPolicy policy;
    private final Duration requestTimeout;

    /**
     * Creates the transport.
     *
     * @param policy         the check of every address
     * @param connectTimeout how long to wait for a connection
     * @param requestTimeout how long to wait for the answer
     */
    public HttpWebhookTransport(WebhookUrlPolicy policy, Duration connectTimeout, Duration requestTimeout) {
        this.client = HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(connectTimeout)
                .build();
        this.policy = policy;
        this.requestTimeout = requestTimeout;
    }

    @Override
    public Outcome post(URI url, Map<String, String> headers, String body) {
        try {
            policy.checkAddresses(url);
        } catch (InvalidIntegrationRequestException blocked) {
            return new Outcome(null, WebhookUrlPolicy.BLOCKED);
        }
        HttpRequest.Builder request = HttpRequest.newBuilder(url)
                .timeout(requestTimeout)
                .POST(HttpRequest.BodyPublishers.ofString(body));
        headers.forEach(request::header);
        try {
            HttpResponse<Void> response = client.send(request.build(), HttpResponse.BodyHandlers.discarding());
            return new Outcome(response.statusCode(), null);
        } catch (HttpTimeoutException timeout) {
            return new Outcome(null, "timeout");
        } catch (IOException failure) {
            return new Outcome(null, "connection_failed");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return new Outcome(null, "interrupted");
        }
    }
}
