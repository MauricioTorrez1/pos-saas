package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

/**
 * A stored alert, as the panel shows it.
 *
 * @param id             the alert
 * @param rule           the rule that fired, such as {@code return_spike}
 * @param userId         the person involved, or {@code null}
 * @param userName       the name of that person, or {@code null}
 * @param summary        one line for the list
 * @param explanation    why it fired, in plain Spanish
 * @param evidence       the figures and the records involved
 * @param businessDate   the business day it was found
 * @param detectedAt     when it was found
 * @param status         {@code open}, {@code acknowledged} or {@code dismissed}
 * @param resolvedBy     who acknowledged or dismissed it, or {@code null}
 * @param resolvedAt     when, or {@code null}
 * @param resolutionNote what the owner wrote, or {@code null}
 * @param emailed        whether it was sent to the owner e-mail
 */
public record FraudAlert(UUID id, String rule, UUID userId, String userName, String summary, String explanation,
                         JsonNode evidence, LocalDate businessDate, Instant detectedAt, String status, UUID resolvedBy,
                         Instant resolvedAt, String resolutionNote, boolean emailed) {
}
