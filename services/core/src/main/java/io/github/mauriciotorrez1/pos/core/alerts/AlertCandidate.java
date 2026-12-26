package io.github.mauriciotorrez1.pos.core.alerts;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Something a rule found, before the engine decides whether to store it.
 *
 * @param rule        the rule that found it
 * @param subjectKey  who or what it is about (a person, a price change, a day); the cool-down is per rule and subject
 * @param periodKey   the period of the finding, so the same finding is stored once
 * @param userId      the person involved, or {@code null}
 * @param summary     one line for the list
 * @param explanation why it fired, in plain Spanish, with the numbers it was compared with
 * @param numbers     the figures behind the explanation, for the panel
 * @param items       the records involved
 */
record AlertCandidate(FraudRuleKind rule, String subjectKey, String periodKey, UUID userId, String summary,
                      String explanation, Map<String, Object> numbers, List<EvidenceItem> items) {

    /**
     * Returns the key that stores the finding once.
     *
     * @return the rule, subject and period joined by colons
     */
    String dedupeKey() {
        return rule.id() + ":" + subjectKey + ":" + periodKey;
    }
}
