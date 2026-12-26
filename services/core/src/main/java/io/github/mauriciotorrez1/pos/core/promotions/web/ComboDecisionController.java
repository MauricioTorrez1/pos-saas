package io.github.mauriciotorrez1.pos.core.promotions.web;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.Approval;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.ComboDecisionConflictException;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.ComboDecisionException;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.Decision;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.Dismissal;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.Outcome;
import io.github.mauriciotorrez1.pos.core.promotions.ComboDecisions.Quote;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /promotions/combos}: the owner turns a suggested combo into a promotion or dismisses it (F5-08, ADR 0147).
 * Only the owner ({@code promotion.manage}), because an approval changes what every register charges.
 */
@RestController
class ComboDecisionController {

    private final ComboDecisions decisions;
    private final UserDirectory directory;

    ComboDecisionController(ComboDecisions decisions, UserDirectory directory) {
        this.decisions = decisions;
        this.directory = directory;
    }

    /**
     * Prices a pair with today's catalog: regular price, lowest price that keeps the minimum margin and a suggestion.
     *
     * @param products the two product ids, comma separated
     * @return the quote
     */
    @GetMapping("/promotions/combos/quote")
    Quote quote(@RequestParam(name = "products", required = false) List<UUID> products) {
        return decisions.quote(products);
    }

    /**
     * Lists every decision, newest first.
     *
     * @return the decisions
     */
    @GetMapping("/promotions/combos/decisions")
    List<Decision> list() {
        return decisions.list();
    }

    /**
     * Approves a combo and creates its {@code bundle_price} rule with the same id.
     *
     * @param approval the id, the pair, the price, the validity and the suggestion
     * @param jwt      the token of the caller
     * @return 201 with the decision, or 200 when the same request had already made it
     */
    @PostMapping(path = "/promotions/combos/approvals", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Decision> approve(@RequestBody Approval approval, @AuthenticationPrincipal Jwt jwt) {
        Approval body = approval == null ? new Approval(null, null, null, null, null, null) : approval;
        return answer(decisions.approve(body, actorOf(jwt)));
    }

    /**
     * Dismisses a combo for some days.
     *
     * @param dismissal the id, the pair, the days and the suggestion
     * @param jwt       the token of the caller
     * @return 201 with the decision, or 200 when the same request had already made it
     */
    @PostMapping(path = "/promotions/combos/dismissals", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<Decision> dismiss(@RequestBody Dismissal dismissal, @AuthenticationPrincipal Jwt jwt) {
        Dismissal body = dismissal == null ? new Dismissal(null, null, null, null) : dismissal;
        return answer(decisions.dismiss(body, actorOf(jwt)));
    }

    private static ResponseEntity<Decision> answer(Outcome outcome) {
        return ResponseEntity.status(outcome.created() ? HttpStatus.CREATED : HttpStatus.OK).body(outcome.decision());
    }

    private UUID actorOf(Jwt jwt) {
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return actor.id();
    }

    @ExceptionHandler(ComboDecisionException.class)
    ProblemDetail refused(ComboDecisionException refused) {
        ProblemDetail problem = problem(HttpStatus.UNPROCESSABLE_CONTENT, refused.code(), refused.getMessage() + ". Nothing changed.");
        refused.detail().forEach(problem::setProperty);
        return problem;
    }

    @ExceptionHandler(PromotionException.class)
    ProblemDetail invalidRule(PromotionException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, invalid.code().wireName(), invalid.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(ComboDecisionConflictException.class)
    ProblemDetail conflict(ComboDecisionConflictException conflict) {
        return problem(HttpStatus.CONFLICT, "decision_conflict", conflict.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }
}
