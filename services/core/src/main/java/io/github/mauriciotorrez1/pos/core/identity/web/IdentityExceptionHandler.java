package io.github.mauriciotorrez1.pos.core.identity.web;

import io.github.mauriciotorrez1.pos.core.identity.AccountAlreadyExistsException;
import io.github.mauriciotorrez1.pos.core.identity.BranchNotFoundException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderNotConfiguredException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderUnavailableException;
import io.github.mauriciotorrez1.pos.core.identity.InvalidEnrollmentCodeException;
import io.github.mauriciotorrez1.pos.core.identity.InvalidPinException;
import io.github.mauriciotorrez1.pos.core.identity.InvalidRequestDataException;
import io.github.mauriciotorrez1.pos.core.identity.LastOwnerException;
import io.github.mauriciotorrez1.pos.core.identity.NotAllowedException;
import io.github.mauriciotorrez1.pos.core.identity.RegisterCodeTakenException;
import io.github.mauriciotorrez1.pos.core.identity.RegisterNotFoundException;
import io.github.mauriciotorrez1.pos.core.identity.StaffRoleException;
import io.github.mauriciotorrez1.pos.core.identity.TooManyEnrollmentAttemptsException;
import io.github.mauriciotorrez1.pos.core.identity.UserNotFoundException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Turns the errors of the identity module into {@code application/problem+json} answers. The details
 * are fixed texts: they never echo a PIN, a code or a token.
 */
@RestControllerAdvice(basePackageClasses = IdentityExceptionHandler.class)
class IdentityExceptionHandler {

    @ExceptionHandler(UserNotFoundException.class)
    ProblemDetail userNotFound(UserNotFoundException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "The user does not exist");
    }

    @ExceptionHandler(BranchNotFoundException.class)
    ProblemDetail branchNotFound(BranchNotFoundException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "The branch does not exist");
    }

    @ExceptionHandler(RegisterNotFoundException.class)
    ProblemDetail registerNotFound(RegisterNotFoundException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "The register does not exist");
    }

    @ExceptionHandler(LastOwnerException.class)
    ProblemDetail lastOwner(LastOwnerException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, "A business needs at least one active owner");
    }

    @ExceptionHandler(StaffRoleException.class)
    ResponseEntity<ProblemDetail> staffRoleRefused(StaffRoleException e) {
        HttpStatus status = HttpStatus.valueOf(e.reason().status());
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, e.getMessage() + ". Nothing changed.");
        problem.setProperty("error", e.reason().code());
        return ResponseEntity.status(status).body(problem);
    }

    @ExceptionHandler(RegisterCodeTakenException.class)
    ProblemDetail registerCodeTaken(RegisterCodeTakenException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, "A register already uses that code");
    }

    @ExceptionHandler(AccountAlreadyExistsException.class)
    ProblemDetail accountExists(AccountAlreadyExistsException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, e.getMessage());
        problem.setProperty("error", "account_exists");
        return problem;
    }

    @ExceptionHandler(IdentityProviderNotConfiguredException.class)
    ProblemDetail providerNotConfigured(IdentityProviderNotConfiguredException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage());
        problem.setProperty("error", "invitations_not_configured");
        return problem;
    }

    @ExceptionHandler(IdentityProviderUnavailableException.class)
    ProblemDetail providerUnavailable(IdentityProviderUnavailableException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_GATEWAY, e.getMessage());
        problem.setProperty("error", "identity_provider_unavailable");
        return problem;
    }

    @ExceptionHandler(NotAllowedException.class)
    ProblemDetail notAllowed(NotAllowedException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.FORBIDDEN, e.getMessage());
    }

    @ExceptionHandler({InvalidRequestDataException.class, InvalidPinException.class})
    ProblemDetail invalidRequest(RuntimeException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, e.getMessage());
    }

    @ExceptionHandler(InvalidEnrollmentCodeException.class)
    ProblemDetail invalidEnrollmentCode(InvalidEnrollmentCodeException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, e.getMessage());
    }

    @ExceptionHandler(TooManyEnrollmentAttemptsException.class)
    ResponseEntity<ProblemDetail> tooManyEnrollmentAttempts(TooManyEnrollmentAttemptsException e) {
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, String.valueOf(e.retryAfter().toSeconds()))
                .body(ProblemDetail.forStatusAndDetail(HttpStatus.TOO_MANY_REQUESTS, e.getMessage()));
    }
}
