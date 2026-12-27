package io.github.mauriciotorrez1.pos.core.integrations;

import java.net.URI;
import java.util.Map;

/** Sends one delivery over HTTP. The core uses {@link HttpWebhookTransport}; tests may pass their own. */
public interface WebhookTransport {

    /**
     * What the receiver answered, or why there was no answer.
     *
     * @param statusCode the HTTP status, or {@code null} if there was none
     * @param error      a short reason the core wrote, such as {@code timeout}, or {@code null} when it answered
     */
    record Outcome(Integer statusCode, String error) {

        /**
         * Tells whether the receiver took the delivery.
         *
         * @return {@code true} for a 2xx answer
         */
        public boolean succeeded() {
            return statusCode != null && statusCode >= 200 && statusCode < 300;
        }
    }

    /**
     * Posts a body.
     *
     * @param url     the endpoint
     * @param headers the headers, the signature among them
     * @param body    the JSON body
     * @return the outcome; never throws for a network failure
     */
    Outcome post(URI url, Map<String, String> headers, String body);
}
