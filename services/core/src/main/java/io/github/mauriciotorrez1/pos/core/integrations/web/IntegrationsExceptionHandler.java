package io.github.mauriciotorrez1.pos.core.integrations.web;

import io.github.mauriciotorrez1.pos.core.integrations.IntegrationConflictException;
import io.github.mauriciotorrez1.pos.core.integrations.IntegrationNotFoundException;
import io.github.mauriciotorrez1.pos.core.integrations.InvalidIntegrationRequestException;
import io.github.mauriciotorrez1.pos.core.integrations.WebhookSecretsUnavailableException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/** Turns the errors of the API keys, the webhooks and the public API into problem details with a stable {@code code}. */
@RestControllerAdvice(basePackageClasses = IntegrationsExceptionHandler.class)
class IntegrationsExceptionHandler {

    @ExceptionHandler(InvalidIntegrationRequestException.class)
    ProblemDetail invalid(InvalidIntegrationRequestException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", invalid.getMessage());
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    ProblemDetail mismatch(MethodArgumentTypeMismatchException mismatch) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", mismatch.getName() + " has a wrong format");
    }

    @ExceptionHandler(IntegrationNotFoundException.class)
    ProblemDetail notFound(IntegrationNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "not_found", missing.getMessage());
    }

    @ExceptionHandler(IntegrationConflictException.class)
    ProblemDetail conflict(IntegrationConflictException conflict) {
        return problem(HttpStatus.CONFLICT, "id_taken", conflict.getMessage());
    }

    @ExceptionHandler(WebhookSecretsUnavailableException.class)
    ProblemDetail unavailable(WebhookSecretsUnavailableException unavailable) {
        return problem(HttpStatus.SERVICE_UNAVAILABLE, "webhooks_unavailable", unavailable.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }
}
