package io.github.mauriciotorrez1.pos.core.integrations.web;

import io.github.mauriciotorrez1.pos.core.integrations.DeliveryView;
import io.github.mauriciotorrez1.pos.core.integrations.InvalidIntegrationRequestException;
import io.github.mauriciotorrez1.pos.core.integrations.IssuedWebhook;
import io.github.mauriciotorrez1.pos.core.integrations.WebhookDispatcher;
import io.github.mauriciotorrez1.pos.core.integrations.WebhookEndpoints;
import io.github.mauriciotorrez1.pos.core.integrations.WebhookView;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /webhooks}: the owner registers the URLs that receive signed events, reads their delivery log and sends a
 * test event (F4-11, ADR 0154). The signing secret is in the answer of a creation or a rotation only.
 */
@RestController
class WebhooksController {

    private final WebhookEndpoints endpoints;
    private final WebhookDispatcher dispatcher;
    private final Actors actors;

    WebhooksController(WebhookEndpoints endpoints, WebhookDispatcher dispatcher, Actors actors) {
        this.endpoints = endpoints;
        this.dispatcher = dispatcher;
        this.actors = actors;
    }

    /**
     * Lists the endpoints.
     *
     * @return the endpoints, the oldest first
     */
    @GetMapping("/webhooks")
    List<WebhookView> list() {
        return endpoints.list();
    }

    /**
     * Registers an endpoint.
     *
     * @param request its client id, URL, note and events
     * @param jwt     the token of the owner
     * @return 201 with the endpoint and its secret, or 200 without the secret when the id was already used for it
     */
    @PostMapping(path = "/webhooks", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<IssuedWebhook> create(@RequestBody WebhookRequest request, @AuthenticationPrincipal Jwt jwt) {
        WebhookRequest body = require(request);
        IssuedWebhook issued = endpoints.create(actors.of(jwt), body.id(), body.url(), body.description(), body.events());
        return ResponseEntity.status(issued.replayed() ? HttpStatus.OK : HttpStatus.CREATED).body(issued);
    }

    /**
     * Changes an endpoint.
     *
     * @param id      the endpoint
     * @param request its URL, note, events and whether it is on
     * @param jwt     the token of the owner
     * @return the endpoint after the change
     */
    @PutMapping(path = "/webhooks/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    WebhookView update(@PathVariable UUID id, @RequestBody WebhookRequest request, @AuthenticationPrincipal Jwt jwt) {
        WebhookRequest body = require(request);
        return endpoints.update(actors.of(jwt), id, body.url(), body.description(), body.events(),
                body.enabled() == null || body.enabled());
    }

    /**
     * Removes an endpoint.
     *
     * @param id  the endpoint
     * @param jwt the token of the owner
     */
    @DeleteMapping("/webhooks/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        endpoints.delete(actors.of(jwt), id);
    }

    /**
     * Replaces the signing secret of an endpoint.
     *
     * @param id  the endpoint
     * @param jwt the token of the owner
     * @return the endpoint with its new secret
     */
    @PostMapping("/webhooks/{id}/rotate-secret")
    IssuedWebhook rotate(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        return endpoints.rotateSecret(actors.of(jwt), id);
    }

    /**
     * Sends a test event to an endpoint now and answers how it went.
     *
     * @param id  the endpoint
     * @param jwt the token of the owner
     * @return the delivery after its first attempt
     */
    @PostMapping("/webhooks/{id}/test")
    DeliveryView test(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        UUID delivery = endpoints.enqueueTest(actors.of(jwt), id);
        dispatcher.deliverNow(delivery);
        return endpoints.delivery(delivery);
    }

    /**
     * Reads the delivery log of an endpoint.
     *
     * @param id    the endpoint
     * @param limit how many, up to 100
     * @return the deliveries, the newest first
     */
    @GetMapping("/webhooks/{id}/deliveries")
    List<DeliveryView> deliveries(@PathVariable UUID id, @RequestParam(defaultValue = "50") int limit) {
        return endpoints.deliveries(id, limit);
    }

    private static WebhookRequest require(WebhookRequest request) {
        if (request == null) {
            throw new InvalidIntegrationRequestException("The body must hold the url and the events");
        }
        return request;
    }

    /**
     * The body of a new or changed endpoint.
     *
     * @param id          a UUIDv7 chosen by the panel, the idempotency key of a creation; ignored by a change
     * @param url         where the events go
     * @param description a note, or {@code null}
     * @param events      the ids of the events it receives
     * @param enabled     whether it receives events; ignored by a creation, {@code true} when absent
     */
    record WebhookRequest(UUID id, String url, String description, List<String> events, Boolean enabled) {
    }
}
