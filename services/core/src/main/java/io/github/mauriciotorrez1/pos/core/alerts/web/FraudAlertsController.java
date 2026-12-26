package io.github.mauriciotorrez1.pos.core.alerts.web;

import io.github.mauriciotorrez1.pos.core.alerts.FraudAlert;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlertAlreadyResolvedException;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlertEngine;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlertNotFoundException;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlertSettings;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlertThresholds;
import io.github.mauriciotorrez1.pos.core.alerts.FraudAlerts;
import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /fraud-alerts}: the fraud alerts of the business (F4-09, ADR 0146). Only the owner sees them, reviews them and
 * chooses their thresholds ({@code fraud.alert.manage}), because they speak about the staff.
 */
@RestController
class FraudAlertsController {

    private final FraudAlerts alerts;
    private final FraudAlertEngine engine;
    private final FraudAlertSettings settings;
    private final UserDirectory directory;
    private final Clock clock;

    FraudAlertsController(FraudAlerts alerts, FraudAlertEngine engine, FraudAlertSettings settings,
                          UserDirectory directory, Clock clock) {
        this.alerts = alerts;
        this.engine = engine;
        this.settings = settings;
        this.directory = directory;
        this.clock = clock;
    }

    /**
     * Lists the alerts, newest first.
     *
     * @param status {@code open}, {@code acknowledged} or {@code dismissed}; absent for all
     * @return the alerts
     */
    @GetMapping("/fraud-alerts")
    List<FraudAlert> list(@RequestParam(required = false) String status) {
        if (status != null && !FraudAlerts.STATUSES.contains(status)) {
            throw new InvalidRequestException("status must be open, acknowledged or dismissed.");
        }
        return alerts.list(Optional.ofNullable(status));
    }

    /**
     * Reads one alert with the records involved.
     *
     * @param id the alert
     * @return the alert
     */
    @GetMapping("/fraud-alerts/{id}")
    FraudAlert read(@PathVariable UUID id) {
        return alerts.find(id);
    }

    /**
     * Marks an alert as looked into.
     *
     * @param id      the alert
     * @param request an optional note
     * @param jwt     the token of the owner
     * @return the reviewed alert
     */
    @PostMapping("/fraud-alerts/{id}/acknowledge")
    FraudAlert acknowledge(@PathVariable UUID id, @RequestBody(required = false) ReviewRequest request,
                           @AuthenticationPrincipal Jwt jwt) {
        return review(id, "acknowledged", request, jwt);
    }

    /**
     * Marks an alert as nothing to worry about.
     *
     * @param id      the alert
     * @param request an optional note
     * @param jwt     the token of the owner
     * @return the reviewed alert
     */
    @PostMapping("/fraud-alerts/{id}/dismiss")
    FraudAlert dismiss(@PathVariable UUID id, @RequestBody(required = false) ReviewRequest request,
                       @AuthenticationPrincipal Jwt jwt) {
        return review(id, "dismissed", request, jwt);
    }

    /**
     * Runs the rules now instead of waiting for the next round.
     *
     * @return how many new alerts were stored
     */
    @PostMapping("/fraud-alerts/evaluate")
    Map<String, Integer> evaluate() {
        return Map.of("created", engine.evaluate(clock.instant()).size());
    }

    /**
     * Reads the thresholds in force, defaults included.
     *
     * @return the thresholds
     */
    @GetMapping("/fraud-alerts/settings")
    FraudAlertThresholds readSettings() {
        return settings.current();
    }

    /**
     * Replaces the thresholds. Every field is required.
     *
     * @param request the new thresholds
     * @param jwt     the token of the owner
     * @return the thresholds now in force
     */
    @PutMapping(path = "/fraud-alerts/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    FraudAlertThresholds changeSettings(@RequestBody FraudAlertThresholds request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidRequestException("The body must hold every threshold.");
        }
        List<String> invalid = request.invalidFields();
        if (!invalid.isEmpty()) {
            throw new InvalidRequestException("Out of range: " + String.join(", ", invalid) + ". Nothing changed.");
        }
        return settings.change(request, actor(jwt).id());
    }

    private FraudAlert review(UUID id, String status, ReviewRequest request, Jwt jwt) {
        String note = request == null ? null : request.note();
        if (note != null && note.strip().length() > FraudAlerts.MAX_NOTE_LENGTH) {
            throw new InvalidRequestException("note must be at most " + FraudAlerts.MAX_NOTE_LENGTH + " characters.");
        }
        return alerts.resolve(id, status, note, actor(jwt).id(), clock.instant());
    }

    private AppUser actor(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
    }

    @ExceptionHandler(FraudAlertNotFoundException.class)
    ProblemDetail notFound(FraudAlertNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "not_found", "The business has no such alert.");
    }

    @ExceptionHandler(FraudAlertAlreadyResolvedException.class)
    ProblemDetail alreadyReviewed(FraudAlertAlreadyResolvedException reviewed) {
        return problem(HttpStatus.CONFLICT, "already_reviewed", "The alert was already reviewed. Nothing changed.");
    }

    @ExceptionHandler(InvalidRequestException.class)
    ProblemDetail invalid(InvalidRequestException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", invalid.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The body of a review.
     *
     * @param note what the owner wants to remember about it, up to 500 characters
     */
    record ReviewRequest(String note) {
    }

    /** The request is malformed or out of range. */
    static class InvalidRequestException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        InvalidRequestException(String message) {
            super(message);
        }
    }
}
