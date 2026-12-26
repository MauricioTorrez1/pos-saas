package io.github.mauriciotorrez1.pos.core.promotions.web;

import io.github.mauriciotorrez1.pos.core.identity.DeviceIdentity;
import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions;
import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions.Claim;
import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions.ClaimConflictException;
import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions.ClaimRule;
import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions.CouponRefusedException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * {@code /coupons/redemptions}: a register claims a coupon before charging and gives the claim back when it will not use
 * it (F3-15, ADR 0153). Only a register, with its device credential (ADR 0054), calls them; the bodies are in
 * {@code coupon-claim-request.schema.json} and {@code coupon-claim-response.schema.json}.
 */
@RestController
class CouponRedemptionController {

    private final CouponRedemptions redemptions;

    CouponRedemptionController(CouponRedemptions redemptions) {
        this.redemptions = redemptions;
    }

    /**
     * Claims a coupon. The same redemption id answers the same claim.
     *
     * @param request        the redemption id, the code and the customer of the sale, if any
     * @param authentication the register
     * @return 200 with the claim, 422 with the reason it cannot be used, or 409 for an id of another claim
     */
    @PostMapping(path = "/coupons/redemptions", consumes = MediaType.APPLICATION_JSON_VALUE)
    ClaimView claim(@RequestBody ClaimRequest request, Authentication authentication) {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        ClaimRequest body = request == null ? new ClaimRequest(null, null, null) : request;
        return ClaimView.of(redemptions.claim(device.registerId(), body.redemptionId(), body.code(), body.customerId()));
    }

    /**
     * Gives a claim back. Releasing it again, or one already used, answers the same.
     *
     * @param id             the redemption id
     * @param authentication the register
     * @return 204
     */
    @DeleteMapping("/coupons/redemptions/{id}")
    ResponseEntity<Void> release(@PathVariable UUID id, Authentication authentication) {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        redemptions.release(device.registerId(), id);
        return ResponseEntity.noContent().build();
    }

    @ExceptionHandler(CouponRefusedException.class)
    ProblemDetail refused(CouponRefusedException refused) {
        return CouponController.problem(HttpStatus.UNPROCESSABLE_CONTENT, refused.code(), refused.getMessage());
    }

    @ExceptionHandler(ClaimConflictException.class)
    ProblemDetail conflict(ClaimConflictException conflict) {
        return CouponController.problem(HttpStatus.CONFLICT, "claim_conflict", conflict.getMessage());
    }

    /**
     * The body of a claim.
     *
     * @param redemptionId the UUIDv7 the register chose
     * @param code         the code the cashier typed
     * @param customerId   the customer of the sale, or {@code null}
     */
    record ClaimRequest(UUID redemptionId, String code, UUID customerId) {
    }

    /**
     * A claim as the register reads it.
     *
     * @param redemptionId    the id the register chose
     * @param expiresAt       when it stops counting without a sale
     * @param coupon          the coupon: id, revision and definition
     * @param rules           what the register adds to the evaluation
     * @param unlockedRuleIds the rules it unlocks
     * @param offlineAllowed  whether the register may keep it to accept it offline
     */
    record ClaimView(UUID redemptionId, String expiresAt, CouponPart coupon, List<RulePart> rules, List<UUID> unlockedRuleIds,
            boolean offlineAllowed) {

        static ClaimView of(Claim claim) {
            return new ClaimView(claim.redemptionId(), claim.expiresAt().toString(),
                    new CouponPart(claim.couponId(), claim.couponRevision(), claim.definition()),
                    claim.rules().stream().map(RulePart::of).toList(), claim.unlockedRuleIds(), claim.offlineAllowed());
        }
    }

    /**
     * The coupon of a claim.
     *
     * @param id         its id
     * @param revision   its revision
     * @param definition its definition
     */
    record CouponPart(UUID id, long revision, JsonNode definition) {
    }

    /**
     * A rule of a claim.
     *
     * @param id         its id
     * @param revision   its revision
     * @param definition its definition
     */
    record RulePart(UUID id, long revision, JsonNode definition) {

        static RulePart of(ClaimRule rule) {
            return new RulePart(rule.id(), rule.revision(), rule.definition());
        }
    }
}
