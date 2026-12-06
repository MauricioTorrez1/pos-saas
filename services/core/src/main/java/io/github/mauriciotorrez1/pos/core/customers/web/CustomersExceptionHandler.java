package io.github.mauriciotorrez1.pos.core.customers.web;

import io.github.mauriciotorrez1.pos.core.customers.CustomerNotFoundException;
import io.github.mauriciotorrez1.pos.core.customers.ErasedCustomerException;
import io.github.mauriciotorrez1.pos.core.customers.InvalidCustomerException;
import io.github.mauriciotorrez1.pos.core.customers.StaleCustomerException;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Turns the errors of the customers module into {@code application/problem+json} answers, without personal data. */
@RestControllerAdvice(basePackageClasses = CustomersExceptionHandler.class)
class CustomersExceptionHandler {

    @ExceptionHandler(CustomerNotFoundException.class)
    ProblemDetail notFound(CustomerNotFoundException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, "The customer does not exist");
    }

    @ExceptionHandler(InvalidCustomerException.class)
    ProblemDetail invalid(InvalidCustomerException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, "The customer data breaks a rule");
        List<Map<String, String>> errors = e.errors().stream()
                .map(error -> Map.of("field", error.field(), "code", error.code())).toList();
        problem.setProperty("errors", errors);
        return problem;
    }

    @ExceptionHandler(StaleCustomerException.class)
    ProblemDetail stale(StaleCustomerException e) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, "The customer changed since it was read");
        problem.setProperty("currentRevision", e.current().revision());
        return problem;
    }

    @ExceptionHandler(ErasedCustomerException.class)
    ProblemDetail erased(ErasedCustomerException e) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.GONE, "The customer was erased");
    }
}
