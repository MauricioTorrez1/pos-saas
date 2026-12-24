package io.github.mauriciotorrez1.pos.core.catalog.web;

import io.github.mauriciotorrez1.pos.core.catalog.PricingSettings;
import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /pricing/settings}: the pricing settings of the business (ADR 0136). Only the owner reads and changes them
 * ({@code pricing.settings}), because the minimum margin decides which combos and discounts may ever be offered.
 */
@RestController
class PricingSettingsController {

    private final PricingSettings settings;
    private final UserDirectory directory;

    PricingSettingsController(PricingSettings settings, UserDirectory directory) {
        this.settings = settings;
        this.directory = directory;
    }

    /**
     * Reads the settings.
     *
     * @return the settings in force, defaults included
     */
    @GetMapping("/pricing/settings")
    PricingSettingsView read() {
        return new PricingSettingsView(settings.minMarginBasisPoints());
    }

    /**
     * Changes the settings. Sending the values already in force changes nothing.
     *
     * @param request the new settings
     * @param jwt the token of the caller
     * @return the settings now in force
     */
    @PutMapping(path = "/pricing/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    PricingSettingsView change(@RequestBody PricingSettingsView request, @AuthenticationPrincipal Jwt jwt) {
        Integer basisPoints = request == null ? null : request.minMarginBasisPoints();
        if (basisPoints == null || !PricingSettings.isValidMinMargin(basisPoints)) {
            throw new InvalidPricingSettingException();
        }
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return new PricingSettingsView(settings.changeMinMarginBasisPoints(basisPoints, actor.id()));
    }

    @ExceptionHandler(InvalidPricingSettingException.class)
    ProblemDetail invalid(InvalidPricingSettingException invalid) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNPROCESSABLE_CONTENT,
                "minMarginBasisPoints must be a whole number between 0 and "
                        + PricingSettings.MAX_MIN_MARGIN_BASIS_POINTS + ". Nothing changed.");
        problem.setProperty("code", "invalid_setting");
        return problem;
    }

    /**
     * The pricing settings as the API shows and receives them.
     *
     * @param minMarginBasisPoints lowest margin over the price before VAT, in basis points (1500 is 15 %)
     */
    record PricingSettingsView(Integer minMarginBasisPoints) {
    }

    /** The request sent no minimum margin, or one out of range. */
    static class InvalidPricingSettingException extends RuntimeException {

        InvalidPricingSettingException() {
            super("Invalid pricing setting");
        }
    }
}
