package io.github.mauriciotorrez1.pos.core.invoicing;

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
 * {@code /invoices/settings}: the invoicing settings of the business (ADR 0093). Whoever issues invoices may read them
 * ({@code invoice.issue}); only the owner changes them ({@code invoice.settings}), because they decide a fiscal rule.
 */
@RestController
class InvoicingSettingsController {

    private final InvoicingSettings settings;
    private final UserDirectory directory;

    InvoicingSettingsController(InvoicingSettings settings, UserDirectory directory) {
        this.settings = settings;
        this.directory = directory;
    }

    /**
     * Reads the settings.
     *
     * @return the settings in force, defaults included
     */
    @GetMapping("/invoices/settings")
    SettingsView read() {
        return new SettingsView(settings.saleInGlobalPolicy().wireName());
    }

    /**
     * Changes the settings. Sending the values already in force changes nothing.
     *
     * @param request the new settings
     * @param jwt the token of the caller
     * @return the settings now in force
     */
    @PutMapping(path = "/invoices/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    SettingsView change(@RequestBody SettingsView request, @AuthenticationPrincipal Jwt jwt) {
        SaleInGlobalPolicy policy = SaleInGlobalPolicy.fromWireName(request == null ? null : request.saleInGlobalPolicy())
                .orElseThrow(InvalidSettingException::new);
        AppUser actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
        return new SettingsView(settings.changeSaleInGlobalPolicy(policy, actor.id()).wireName());
    }

    @ExceptionHandler(InvalidSettingException.class)
    ProblemDetail invalid(InvalidSettingException invalid) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNPROCESSABLE_CONTENT,
                "saleInGlobalPolicy must be refuse, store_only or allow. Nothing changed.");
        problem.setProperty("code", "invalid_setting");
        return problem;
    }

    /**
     * The invoicing settings as the API shows and receives them.
     *
     * @param saleInGlobalPolicy {@code refuse}, {@code store_only} or {@code allow}
     */
    record SettingsView(String saleInGlobalPolicy) {
    }

    /** The request named a setting value that does not exist. */
    static class InvalidSettingException extends RuntimeException {

        InvalidSettingException() {
            super("Unknown invoicing setting value");
        }
    }
}
