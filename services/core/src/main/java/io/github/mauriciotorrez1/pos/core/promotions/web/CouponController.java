package io.github.mauriciotorrez1.pos.core.promotions.web;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.promotions.CouponException;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons.CouponConflictException;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons.CouponNotFoundException;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons.CouponRuleUnusableException;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons.InvalidCouponIdException;
import io.github.mauriciotorrez1.pos.core.promotions.Coupons.StoredCoupon;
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
 * {@code /coupons}: the coupons of the business (F3-15, ADR 0153). Only the owner reads and changes them
 * ({@code promotion.manage}), because a coupon changes what every register charges.
 */
@RestController
class CouponController {

    private final Coupons coupons;
    private final UserDirectory directory;

    CouponController(Coupons coupons, UserDirectory directory) {
        this.coupons = coupons;
        this.directory = directory;
    }

    /**
     * Lists the coupons that were not removed, with how much each was used.
     *
     * @return the coupons ordered by id
     */
    @GetMapping("/coupons")
    List<CouponView> list() {
        return coupons.list().stream().map(CouponView::of).toList();
    }

    /**
     * Creates a coupon. The client chooses its UUIDv7, which makes a repeated request return the same coupon.
     *
     * @param request the id and the definition
     * @param jwt     the token of the caller
     * @return 201 with the coupon, or 200 when it already existed with that same definition
     */
    @PostMapping(path = "/coupons", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<CouponView> create(@RequestBody CreateRequest request, @AuthenticationPrincipal Jwt jwt) {
        CreateRequest body = request == null ? new CreateRequest(null, null) : request;
        Coupons.Creation creation = coupons.create(body.id(), body.definition(), actorOf(jwt));
        return ResponseEntity.status(creation.created() ? HttpStatus.CREATED : HttpStatus.OK).body(CouponView.of(creation.coupon()));
    }

    /**
     * Replaces the definition of a coupon made over the revision the owner saw. Its code never changes.
     *
     * @param id      the coupon
     * @param request the revision seen and the new definition
     * @param jwt     the token of the caller
     * @return the coupon now saved
     */
    @PutMapping(path = "/coupons/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    CouponView update(@PathVariable UUID id, @RequestBody UpdateRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null || request.revision() == null) {
            throw new MissingRevisionException();
        }
        return CouponView.of(coupons.update(id, request.revision(), request.definition(), actorOf(jwt)));
    }

    /**
     * Removes a coupon; no register can claim it any more. Removing it again answers the same.
     *
     * @param id  the coupon
     * @param jwt the token of the caller
     * @return 204
     */
    @DeleteMapping("/coupons/{id}")
    ResponseEntity<Void> remove(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        coupons.remove(id, actorOf(jwt));
        return ResponseEntity.noContent().build();
    }

    private UUID actorOf(Jwt jwt) {
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return actor.id();
    }

    @ExceptionHandler(CouponException.class)
    ProblemDetail invalidDefinition(CouponException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, invalid.code().wireName(), invalid.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(InvalidCouponIdException.class)
    ProblemDetail invalidId(InvalidCouponIdException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_id", invalid.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(CouponRuleUnusableException.class)
    ProblemDetail ruleUnusable(CouponRuleUnusableException unusable) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "coupon_rule_not_coupon_only", unusable.getMessage() + ". Nothing changed.");
    }

    @ExceptionHandler(MissingRevisionException.class)
    ProblemDetail missingRevision(MissingRevisionException missing) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "missing_revision", missing.getMessage());
    }

    @ExceptionHandler(CouponNotFoundException.class)
    ProblemDetail notFound(CouponNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "coupon_not_found", missing.getMessage());
    }

    @ExceptionHandler(CouponConflictException.class)
    ProblemDetail conflict(CouponConflictException conflict) {
        return problem(HttpStatus.CONFLICT, conflict.code(), conflict.getMessage());
    }

    static ProblemDetail problem(HttpStatus status, String code, String detail) {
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
     * A coupon as the API shows it.
     *
     * @param id         its id
     * @param revision   its revision, to send back when changing it
     * @param definition its canonical definition
     * @param updatedAt  when it last changed, ISO 8601
     * @param redeemed   how many sales used it
     * @param held       how many claims hold it right now
     */
    record CouponView(UUID id, long revision, JsonNode definition, String updatedAt, long redeemed, long held) {

        static CouponView of(StoredCoupon coupon) {
            return new CouponView(coupon.id(), coupon.revision(), coupon.definition(), coupon.updatedAt().toString(),
                    coupon.redeemed(), coupon.held());
        }
    }

    /** A change that does not say which revision it was made over. */
    static class MissingRevisionException extends RuntimeException {

        MissingRevisionException() {
            super("revision is required: the revision of the coupon the change was made over. Nothing changed.");
        }
    }
}
