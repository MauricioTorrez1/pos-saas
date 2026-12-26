package io.github.mauriciotorrez1.pos.core.promotions.web;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies.Discrepancy;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies.DiscrepancyNotFoundException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies.Filter;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies.InvalidFilterException;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionDiscrepancies.ReviewState;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /promotions/discrepancies}: the sales whose promotion discount the core could not confirm (ADR 0144, ADR 0146).
 * Only the owner reads and reviews them ({@code promotion.manage}); every review is audited.
 */
@RestController
class PromotionDiscrepancyController {

    private final PromotionDiscrepancies discrepancies;
    private final UserDirectory directory;

    PromotionDiscrepancyController(PromotionDiscrepancies discrepancies, UserDirectory directory) {
        this.discrepancies = discrepancies;
        this.directory = directory;
    }

    /**
     * Lists the flagged sales, the newest first.
     *
     * @param from       first business day, {@code YYYY-MM-DD}, inclusive
     * @param to         last business day, inclusive
     * @param registerId only the sales of this register
     * @param state      {@code pending} (the default), {@code reviewed} or {@code all}
     * @return at most {@value PromotionDiscrepancies#MAX_ROWS} sales
     */
    @GetMapping("/promotions/discrepancies")
    List<Discrepancy> list(@RequestParam(required = false) String from, @RequestParam(required = false) String to,
            @RequestParam(required = false) UUID registerId, @RequestParam(required = false) String state) {
        return discrepancies.list(new Filter(day(from, "from"), day(to, "to"), registerId, stateOf(state)));
    }

    /**
     * Marks a flagged sale as reviewed. Marking it again answers the first review.
     *
     * @param id      the discrepancy
     * @param request an optional note
     * @param jwt     the token of the caller
     * @return the flagged sale with its review
     */
    @PostMapping("/promotions/discrepancies/{id}/review")
    Discrepancy review(@PathVariable UUID id, @RequestBody(required = false) ReviewRequest request,
            @AuthenticationPrincipal Jwt jwt) {
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return discrepancies.review(id, actor.id(), request == null ? null : request.note());
    }

    private static LocalDate day(String raw, String name) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return LocalDate.parse(raw.strip());
        } catch (DateTimeParseException invalid) {
            throw new InvalidFilterException(name + " must be a date such as 2026-12-25");
        }
    }

    private static ReviewState stateOf(String raw) {
        if (raw == null || raw.isBlank()) {
            return ReviewState.PENDING;
        }
        try {
            return ReviewState.valueOf(raw.strip().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException invalid) {
            throw new InvalidFilterException("state must be pending, reviewed or all");
        }
    }

    @ExceptionHandler(InvalidFilterException.class)
    ProblemDetail invalid(InvalidFilterException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_filter", invalid.getMessage());
    }

    @ExceptionHandler(DiscrepancyNotFoundException.class)
    ProblemDetail notFound(DiscrepancyNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "discrepancy_not_found", missing.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The body of a review.
     *
     * @param note what the owner found, at most 500 characters; optional
     */
    record ReviewRequest(String note) {
    }
}
