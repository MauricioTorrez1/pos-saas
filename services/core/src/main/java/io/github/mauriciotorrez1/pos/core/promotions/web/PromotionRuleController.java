package io.github.mauriciotorrez1.pos.core.promotions.web;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRules;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRules.InvalidRuleIdException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRules.RuleConflictException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRules.RuleNotFoundException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRules.StoredPromotionRule;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

/**
 * {@code /promotions/rules}: the promotion rules of the business (F3-10, ADR 0141). Only the owner reads and changes
 * them ({@code promotion.manage}), because a rule changes what every register charges. The panel of F3-16 will call
 * these endpoints; until then they are the way to create a rule.
 */
@RestController
class PromotionRuleController {

    private final PromotionRules rules;
    private final UserDirectory directory;

    PromotionRuleController(PromotionRules rules, UserDirectory directory) {
        this.rules = rules;
        this.directory = directory;
    }

    /**
     * Lists the rules that were not removed.
     *
     * @return the rules ordered by id
     */
    @GetMapping("/promotions/rules")
    List<RuleView> list() {
        return rules.list().stream().map(RuleView::of).toList();
    }

    /**
     * Creates a rule. The client chooses its UUIDv7, which makes a repeated request return the same rule.
     *
     * @param request the id and the definition
     * @param jwt     the token of the caller
     * @return 201 with the rule, or 200 when it already existed with that same definition
     */
    @PostMapping(path = "/promotions/rules", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<RuleView> create(@RequestBody CreateRequest request, @AuthenticationPrincipal Jwt jwt) {
        CreateRequest body = request == null ? new CreateRequest(null, null) : request;
        // A missing id is refused by the service as invalid_id, before the definition is read.
        PromotionRules.Creation creation = rules.create(body.id(), body.definition(), actorOf(jwt));
        return ResponseEntity.status(creation.created() ? HttpStatus.CREATED : HttpStatus.OK).body(RuleView.of(creation.rule()));
    }

    /**
     * Replaces the definition of a rule made over the revision the owner saw.
     *
     * @param id      the rule
     * @param request the revision seen and the new definition
     * @param jwt     the token of the caller
     * @return the rule now saved
     */
    @PutMapping(path = "/promotions/rules/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    RuleView update(@PathVariable UUID id, @RequestBody UpdateRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null || request.revision() == null) {
            throw new MissingRevisionException();
        }
        return RuleView.of(rules.update(id, request.revision(), request.definition(), actorOf(jwt)));
    }

    /**
     * Removes a rule; the registers stop applying it. Removing it again answers the same.
     *
     * @param id  the rule
     * @param jwt the token of the caller
     * @return 204
     */
    @DeleteMapping("/promotions/rules/{id}")
    ResponseEntity<Void> remove(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        rules.remove(id, actorOf(jwt));
        return ResponseEntity.noContent().build();
    }

    private UUID actorOf(Jwt jwt) {
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return actor.id();
    }

    @ExceptionHandler(PromotionException.class)
    ProblemDetail invalidDefinition(PromotionException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, invalid.code().wireName(), invalid.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(InvalidRuleIdException.class)
    ProblemDetail invalidId(InvalidRuleIdException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_id", invalid.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(MissingRevisionException.class)
    ProblemDetail missingRevision(MissingRevisionException missing) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "missing_revision", missing.getMessage());
    }

    @ExceptionHandler(RuleNotFoundException.class)
    ProblemDetail notFound(RuleNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "rule_not_found", missing.getMessage());
    }

    @ExceptionHandler(RuleConflictException.class)
    ProblemDetail conflict(RuleConflictException conflict) {
        return problem(HttpStatus.CONFLICT, "rule_conflict", conflict.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The body of a creation.
     *
     * @param id         a UUIDv7 chosen by the client, the idempotency key
     * @param definition the definition, as packages/contracts shapes it
     */
    record CreateRequest(UUID id, JsonNode definition) {
    }

    /**
     * The body of a change.
     *
     * @param revision   the revision the owner saw
     * @param definition the new definition
     */
    record UpdateRequest(Long revision, JsonNode definition) {
    }

    /**
     * A rule as the API shows it.
     *
     * @param id         its id
     * @param revision   its revision, to send back when changing it
     * @param definition its canonical definition
     * @param updatedAt  when it last changed, ISO 8601
     */
    record RuleView(UUID id, long revision, JsonNode definition, String updatedAt) {

        static RuleView of(StoredPromotionRule rule) {
            return new RuleView(rule.id(), rule.revision(), rule.definition(), rule.updatedAt().toString());
        }
    }

    /** A change that does not say which revision it was made over. */
    static class MissingRevisionException extends RuntimeException {

        MissingRevisionException() {
            super("revision is required: the revision of the rule the change was made over. Nothing changed.");
        }
    }
}
