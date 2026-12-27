package io.github.mauriciotorrez1.pos.core.tenancy;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Answers {@code 402 plan_limit_reached} wherever an admin action runs out of room, and {@code 402
 * plan_module_unavailable} when the owner turns on a module the plan does not include: the branches, registers, people and
 * catalog endpoints live in other modules, so this advice is global and goes first.
 */
@RestControllerAdvice
@Order(Ordered.HIGHEST_PRECEDENCE)
class PlanLimitExceptionHandler {

    @ExceptionHandler(PlanLimitReachedException.class)
    ProblemDetail limitReached(PlanLimitReachedException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.PAYMENT_REQUIRED,
                "The plan of the business does not allow more " + e.resource().key() + ". Nothing changed.");
        problem.setProperty("code", "plan_limit_reached");
        problem.setProperty("resource", e.resource().key());
        problem.setProperty("limit", e.limit());
        problem.setProperty("used", e.used());
        problem.setProperty("plan", e.plan().code());
        return problem;
    }

    @ExceptionHandler(PlanModuleUnavailableException.class)
    ProblemDetail moduleUnavailable(PlanModuleUnavailableException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.PAYMENT_REQUIRED,
                "The plan of the business does not include " + e.module().key() + ". Nothing changed.");
        problem.setProperty("code", "plan_module_unavailable");
        problem.setProperty("module", e.module().key());
        problem.setProperty("plan", e.plan().code());
        return problem;
    }
}
